-- =====================================================================
-- 独立复算 2/2：评级（grades）与奖金/扣罚（payout）
-- 承接 recompute.sql 的 totals（权重项得分 + 调分合计 = 总分）
-- 依据 scheme.txt 5.1~5.5（划线、评级、强排、奖金包、分配、扣款）；口径见 notes.md
-- =====================================================================
DROP TABLE IF EXISTS grades;
DROP TABLE IF EXISTS payout;

CREATE TABLE grades (
  站点编号 TEXT,
  评级     TEXT,     -- 优秀 / 良好 / 合格 / 极差（方案等级名）
  说明     TEXT
);

CREATE TABLE payout (
  站点编号 TEXT,
  奖金     REAL,     -- 元，正数
  扣罚     REAL,     -- 元，正数
  说明     TEXT
);

-- ---------------------------------------------------------------------
-- 评级：目标线/安全线 → 优秀 / 极差 / 待强排 → 强排 40% 线 → 良好 / 合格
--       最后叠加调级项（配送刷单量、虚假补时单量，连续降级）
-- ---------------------------------------------------------------------
WITH t AS (
  SELECT tt."站点编号", tt."总分",
         st."站点难度", st."排名区域",
         st."配送完成单量" AS done,
         st."新开业天数"   AS new_days,
         st."配送刷单量"   AS brush,
         st."虚假补时单量" AS fake_add,
         CASE st."站点难度" WHEN 'A' THEN 85 WHEN 'B' THEN 85 WHEN 'C' THEN 80 ELSE 80 END AS goal,
         CASE st."站点难度" WHEN 'A' THEN 65 WHEN 'B' THEN 60 WHEN 'C' THEN 55 ELSE 50 END AS safety
  FROM totals tt
  JOIN stations st ON st."站点编号" = tt."站点编号"
),
b AS (
  SELECT t.*,
         CASE WHEN t."总分" >= t.goal THEN '优秀'
              WHEN t."总分" <  t.safety THEN '极差'
              ELSE '待排' END AS base
  FROM t
),
-- 强排只在“总分介于安全线与目标线之间”的站点内做，区域=站点难度（排名区域）
rk AS (
  SELECT b."站点编号",
         SUM(b.done) OVER (PARTITION BY b."排名区域"
                           ORDER BY b."总分" DESC, b."站点编号"
                           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum_incl,
         SUM(b.done) OVER (PARTITION BY b."排名区域") AS region_done
  FROM b
  WHERE b.base = '待排'
),
pos AS (
  SELECT b."站点编号", b."总分", b.goal, b.safety, b.base, b.brush, b.fake_add, b.new_days,
         CASE WHEN rk.region_done > 0
              THEN (((rk.cum_incl - b.done) * 1.0 / rk.region_done)
                  + (rk.cum_incl * 1.0 / rk.region_done)) / 2.0 END AS position
  FROM b
  LEFT JOIN rk ON rk."站点编号" = b."站点编号"
),
base2 AS (
  SELECT pos.*,
         CASE WHEN pos.base = '待排'
              THEN (CASE WHEN pos.position <= 0.40 THEN '良好' ELSE '合格' END)
              ELSE pos.base END AS base_rating
  FROM pos
),
fin AS (
  SELECT base2.*,
         (CASE WHEN base2.brush    >= 100 THEN 3 WHEN base2.brush    >= 50  THEN 1 ELSE 0 END)
       + (CASE WHEN base2.fake_add >= 200 THEN 3 WHEN base2.fake_add >= 100 THEN 1 ELSE 0 END) AS drops,
         CASE base2.base_rating WHEN '优秀' THEN 3 WHEN '良好' THEN 2 WHEN '合格' THEN 1 ELSE 0 END AS lv
  FROM base2
)
INSERT INTO grades
SELECT fin."站点编号",
       CASE WHEN fin.lv - fin.drops <= 0 THEN '极差'
            WHEN fin.lv - fin.drops =  1 THEN '合格'
            WHEN fin.lv - fin.drops =  2 THEN '良好'
            ELSE '优秀' END,
       (CASE WHEN fin.base = '优秀'
               THEN printf('总分%.2f>=目标线%d，评级优秀', fin."总分", fin.goal)
             WHEN fin.base = '极差'
               THEN printf('总分%.2f<安全线%d，评级极差', fin."总分", fin.safety)
             ELSE printf('总分%.2f介于安全线%d与目标线%d之间，在%s内强排位置%.1f%%（<=40%%为良好），评级%s',
                         fin."总分", fin.safety, fin.goal, '所属难度等级',
                         fin.position * 100, fin.base_rating) END)
     || (CASE WHEN fin.drops > 0 AND fin.base = '极差'
               THEN printf('；调级项触发（配送刷单%d、虚假补时%d），已为极差：奖励清零并按0.1元/单扣罚',
                           fin.brush, fin.fake_add)
              WHEN fin.drops > 0
               THEN printf('；调级项触发（配送刷单%d、虚假补时%d），连续降%d级：%s→%s',
                           fin.brush, fin.fake_add, fin.drops, fin.base_rating,
                           CASE WHEN fin.lv - fin.drops <= 0 THEN '极差'
                                WHEN fin.lv - fin.drops =  1 THEN '合格'
                                WHEN fin.lv - fin.drops =  2 THEN '良好'
                                ELSE '优秀' END)
              ELSE '' END)
FROM fin
ORDER BY fin."站点编号";

-- ---------------------------------------------------------------------
-- 奖金/扣罚
--   奖金包 = 0.3元/单 × 配送完成单量合计 + 极差站点扣罚 + 其他项（无数据，记 0）
--   优秀/良好/合格 按 3/2/1 倍权重分配；极差站无分配资格并按 5.5 按单扣款
-- ---------------------------------------------------------------------
WITH g0 AS (
  SELECT g."站点编号", g."评级", tt."总分", st."排名区域",
         st."配送完成单量" AS done,
         st."新开业天数"   AS new_days,
         st."配送刷单量"   AS brush,
         st."虚假补时单量" AS fake_add,
         CASE st."站点难度" WHEN 'A' THEN 65 WHEN 'B' THEN 60 WHEN 'C' THEN 55 ELSE 50 END AS safety
  FROM grades g
  JOIN totals tt   ON tt."站点编号" = g."站点编号"
  JOIN stations st ON st."站点编号" = g."站点编号"
),
-- 极差站点在所属难度等级内按总分强排，前 30% 单量覆盖的站点 0.05 元/单，后 70% 0.1 元/单
f AS (
  SELECT g0.*,
         SUM(g0.done) OVER (PARTITION BY g0."排名区域"
                            ORDER BY g0."总分" DESC, g0."站点编号"
                            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum_incl,
         SUM(g0.done) OVER (PARTITION BY g0."排名区域") AS region_done
  FROM g0
  WHERE g0."评级" = '极差'
),
f2 AS (
  SELECT f.*, (f.cum_incl - f.done) AS cum_before
  FROM f
),
f3 AS (
  SELECT f2.*,
         CASE WHEN f2.region_done > 0
              THEN MAX(0.0, MIN(1.0, (0.3 * f2.region_done - f2.cum_before) * 1.0 / f2.done))
              ELSE 0.0 END AS front_share
  FROM f2
),
fine AS (
  SELECT f3."站点编号",
         CASE WHEN f3.new_days IS NOT NULL AND f3."总分" < f3.safety THEN 0.0
              ELSE f3.done * (CASE WHEN f3.front_share >= 0.5 THEN 0.05 ELSE 0.1 END)
                   + (CASE WHEN f3."总分" < f3.safety
                            AND (f3.brush >= 50 OR f3.fake_add >= 100)
                           THEN f3.done * 0.1 ELSE 0.0 END) END AS fine,
         CASE WHEN f3.new_days IS NOT NULL AND f3."总分" < f3.safety
                THEN printf('评级极差（总分%.2f<安全线%d），但新开业15天内且低于合格线，按5.5注②不扣罚', f3."总分", f3.safety)
              ELSE printf('评级极差，无奖金包分配资格；在极差站强排中本站位于前30%%的单量占比%.1f%%，按%.2f元/单×%d单扣罚%s',
                          f3.front_share * 100,
                          CASE WHEN f3.front_share >= 0.5 THEN 0.05 ELSE 0.1 END, f3.done,
                          CASE WHEN f3."总分" < f3.safety AND (f3.brush >= 50 OR f3.fake_add >= 100)
                               THEN '；本项调级前已为极差（配送刷单' || CAST(f3.brush AS INTEGER) || '、虚假补时' || CAST(f3.fake_add AS INTEGER)
                                    || '），按4.15/4.16另加0.1元/单×' || CAST(f3.done AS INTEGER) || '单扣罚'
                               ELSE '' END) END AS fine_note
  FROM f3
),
pool AS (
  SELECT 0.3 * (SELECT SUM(done) FROM g0)
       + (SELECT COALESCE(SUM(fine), 0) FROM fine) AS bp,
         (SELECT SUM(done) FROM g0) AS total_done,
         (SELECT COALESCE(SUM(fine), 0) FROM fine) AS total_fine
),
grp AS (
  SELECT "评级", SUM(done) AS so
  FROM g0
  WHERE "评级" IN ('优秀', '良好', '合格')
  GROUP BY "评级"
),
w AS (
  SELECT 3.0 * COALESCE((SELECT so FROM grp WHERE "评级" = '优秀'), 0)
       + 2.0 * COALESCE((SELECT so FROM grp WHERE "评级" = '良好'), 0)
       + 1.0 * COALESCE((SELECT so FROM grp WHERE "评级" = '合格'), 0) AS denom
)
INSERT INTO payout
SELECT g0."站点编号",
       ROUND(CASE g0."评级"
               WHEN '优秀' THEN g0.done * 3.0 * pool.bp / w.denom
               WHEN '良好' THEN g0.done * 2.0 * pool.bp / w.denom
               WHEN '合格' THEN g0.done * 1.0 * pool.bp / w.denom
               ELSE 0.0 END, 2),
       ROUND(COALESCE((SELECT fine FROM fine WHERE fine."站点编号" = g0."站点编号"), 0), 2),
       (CASE g0."评级"
          WHEN '优秀' THEN printf('评级优秀，奖励倍数3；本站单量%d×单价%.4f元/单（=3×奖金包%.2f/加权单量%.0f）；', g0.done, 3.0 * pool.bp / w.denom, pool.bp, w.denom)
          WHEN '良好' THEN printf('评级良好，奖励倍数2；本站单量%d×单价%.4f元/单（=2×奖金包%.2f/加权单量%.0f）；', g0.done, 2.0 * pool.bp / w.denom, pool.bp, w.denom)
          WHEN '合格' THEN printf('评级合格，奖励倍数1；本站单量%d×单价%.4f元/单（=1×奖金包%.2f/加权单量%.0f）；', g0.done, 1.0 * pool.bp / w.denom, pool.bp, w.denom)
          ELSE printf('%s；', COALESCE((SELECT fine_note FROM fine WHERE fine."站点编号" = g0."站点编号"), '评级极差，无奖金包分配资格'))
        END)
     || printf('奖金包=0.3×配送完成单量%d+极差扣罚%.2f+其他项0=%.2f',
               pool.total_done, pool.total_fine, pool.bp)
FROM g0, pool, w
ORDER BY g0."站点编号";
