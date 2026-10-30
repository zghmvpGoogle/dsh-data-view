-- =====================================================================
-- grades.sql —— 独立复算（合成数据）：评级 + 奖金/扣罚
-- 接 recompute.sql 的结果表 totals（总分），依据 scheme.txt 5.1~5.6
-- 输出：grades（评级）、payout（奖金/扣罚，金额为正数，单位元）
-- 口径歧义与取舍见 notes.md
-- =====================================================================

DROP TABLE IF EXISTS grades;
CREATE TABLE grades (
  站点编号 TEXT PRIMARY KEY,
  评级     TEXT NOT NULL,     -- 优秀 / 良好 / 合格 / 极差
  说明     TEXT
);

DROP TABLE IF EXISTS payout;
CREATE TABLE payout (
  站点编号 TEXT PRIMARY KEY,
  奖金     REAL NOT NULL,     -- 元（无则 0）
  扣罚     REAL NOT NULL,     -- 元（正数，无则 0）
  说明     TEXT
);

-- ---------------------------------------------------------------------
-- 0. 基础表：总分 + 站点分组 + 单量 + 调级项原始值
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS _tot;
CREATE TABLE _tot AS
SELECT s.站点编号 AS id, s.站点难度 AS diff, s.排名区域 AS area, s.新老城 AS city,
       s.配送完成单量 AS w, t.总分 AS total,
       s.配送刷单量 AS brush, s.虚假补时单量 AS btime
FROM stations s JOIN totals t ON t.站点编号 = s.站点编号;

-- ---------------------------------------------------------------------
-- 1. 目标线 90 / 安全线 75（方案 5.5(4)：表内仅 B 级站点有数值，A/C/D 空缺，
--    本次所有站点沿用表内唯一给定的一组线；见 notes.md）
-- 2. 安全线~目标线之间的站内强排（按站点单量加权，5.2(3)）
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS _band;
CREATE TABLE _band AS
SELECT id, area, total, w, cum_prev, band_w,
       (2.0 * cum_prev + w) / (2.0 * band_w) AS pos
FROM (
  SELECT t.id, t.area, t.total, t.w,
         COALESCE(SUM(t.w) OVER (PARTITION BY t.area ORDER BY t.total DESC, t.id
                                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS cum_prev,
         SUM(t.w) OVER (PARTITION BY t.area) AS band_w
  FROM _tot t
  WHERE t.total >= 75 AND t.total < 90
);

DROP TABLE IF EXISTS _base;
CREATE TABLE _base AS
SELECT t.id, t.area, t.total, t.w,
       CASE WHEN t.total >= 90 THEN 3                                   -- 优秀
            WHEN t.total >= 75 THEN CASE WHEN b.pos <= 0.40 THEN 2      -- 良好（强排位置<=40%）
                                        ELSE 1 END                      -- 合格
            ELSE 0 END AS lvl,                                          -- 极差
       b.pos
FROM _tot t LEFT JOIN _band b ON b.id = t.id;

-- ---------------------------------------------------------------------
-- 3. 调级项（4.15 配送刷单量 / 4.16 虚假补时单量）
--    50<=刷单<100 或 100<=补时<200：降 1 级；刷单>=100 或 补时>=200：降至极差
--    两者同时存在时连续降级（方案原文“连续降级”）
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS _viol;
CREATE TABLE _viol AS
SELECT id, brush, btime,
       CASE WHEN brush >= 100 OR btime >= 200 THEN 1 ELSE 0 END AS forced,
       (CASE WHEN brush >= 50  AND brush < 100 THEN 1 ELSE 0 END)
     + (CASE WHEN btime >= 100 AND btime < 200 THEN 1 ELSE 0 END) AS steps
FROM _tot;

DROP TABLE IF EXISTS _lvl;
CREATE TABLE _lvl AS
SELECT b.id, b.area, b.total, b.w, b.lvl, b.pos,
       v.brush, v.btime, v.steps, v.forced,
       CASE WHEN v.forced = 1 THEN 0 ELSE MAX(0, b.lvl - v.steps) END AS lvl2,
       CASE WHEN v.forced = 1 OR v.steps > 0 THEN 1 ELSE 0 END AS isviol
FROM _base b JOIN _viol v ON v.id = b.id;

-- ---------------------------------------------------------------------
-- 4. 补充规则 5.6：分组内极差占比 >20% 时，
--    安全线以下（非违规降级）站点按【配送准时率+复合严重超时率+配送客诉率】
--    原始得分强排，前 (极差数 - 分组总站数20%) 名豁免为“合格”
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS _tri;
CREATE TABLE _tri AS
SELECT 站点编号 AS id,
       SUM(CASE WHEN 考核项 = '配送准时率' THEN 得分 * 10.0
                WHEN 考核项 = '复合严重超时率' THEN 得分 * 10.0
                WHEN 考核项 = '配送主做功客诉率(进线口径)' THEN 得分 * 5.0
                ELSE 0 END) AS tri
FROM item_scores
GROUP BY 站点编号;

DROP TABLE IF EXISTS _grp;
CREATE TABLE _grp AS
SELECT area, COUNT(*) AS n, SUM(CASE WHEN lvl2 = 0 THEN 1 ELSE 0 END) AS bad
FROM _lvl GROUP BY area;

DROP TABLE IF EXISTS _cand;
CREATE TABLE _cand AS
SELECT l.id, l.area, t.tri,
       ROW_NUMBER() OVER (PARTITION BY l.area ORDER BY t.tri DESC, l.id) AS rn,
       COUNT(*)     OVER (PARTITION BY l.area) AS cn
FROM _lvl l JOIN _tri t ON t.id = l.id
WHERE l.lvl2 = 0 AND l.isviol = 0;

DROP TABLE IF EXISTS _ex;
CREATE TABLE _ex AS
SELECT c.id, c.area, c.rn, c.cn, g.n, g.bad,
       g.bad * 1.0 / g.n AS ratio,
       CAST(g.n * 0.2 AS INTEGER)
         + CASE WHEN g.n * 0.2 > CAST(g.n * 0.2 AS INTEGER) THEN 1 ELSE 0 END AS keep,
       CASE WHEN g.bad * 1.0 / g.n > 0.20
                 AND c.rn <= c.cn - (CAST(g.n * 0.2 AS INTEGER)
                         + CASE WHEN g.n * 0.2 > CAST(g.n * 0.2 AS INTEGER) THEN 1 ELSE 0 END)
            THEN 1 ELSE 0 END AS exempt
FROM _cand c JOIN _grp g ON g.area = c.area;

DROP TABLE IF EXISTS _final;
CREATE TABLE _final AS
SELECT l.id, l.area, l.total, l.w, l.lvl, l.pos, l.brush, l.btime, l.steps, l.forced,
       l.lvl2, l.isviol,
       COALESCE(e.exempt, 0) AS exempt,
       CASE WHEN COALESCE(e.exempt, 0) = 1 THEN 1 ELSE l.lvl2 END AS lvl3,
       e.rn, e.cn, e.ratio
FROM _lvl l LEFT JOIN _ex e ON e.id = l.id;

-- ---------------------------------------------------------------------
-- 5. grades：评级 + 说明
-- ---------------------------------------------------------------------
INSERT INTO grades (站点编号, 评级, 说明)
SELECT f.id,
       CASE f.lvl3 WHEN 3 THEN '优秀' WHEN 2 THEN '良好' WHEN 1 THEN '合格' ELSE '极差' END,
       printf('总分 %.2f（目标线90/安全线75）', f.total)
       || CASE f.lvl WHEN 3 THEN '，达到目标线'
                     WHEN 2 THEN printf('，处于安全线与目标线之间，%s 强排位置 %.2f%%<=40%%', f.area, f.pos * 100)
                     WHEN 1 THEN printf('，处于安全线与目标线之间，%s 强排位置 %.2f%%>40%%', f.area, f.pos * 100)
                     ELSE '，低于安全线' END
       || CASE WHEN f.forced = 1 AND f.steps = 0
                    THEN printf('；调级项触发：配送刷单量%d、虚假补时单量%d >= 降至极差门槛，评级直降至极差', f.brush, f.btime)
               WHEN f.forced = 1
                    THEN printf('；调级项触发：配送刷单量%d、虚假补时单量%d（含降至极差项），评级直降至极差', f.brush, f.btime)
               WHEN f.steps > 0
                    THEN printf('；调级项触发：配送刷单量%d、虚假补时单量%d 连续降 %d 级 → %s',
                                f.brush, f.btime, f.steps,
                                CASE f.lvl2 WHEN 3 THEN '优秀' WHEN 2 THEN '良好' WHEN 1 THEN '合格' ELSE '极差' END)
               ELSE '' END
       || CASE WHEN f.exempt = 1
                    THEN printf('；补充规则5.6(1)：%s 极差占比 %.1f%%>20%%，三项得分强排第%d/%d，豁免评级为合格',
                                f.area, f.ratio * 100, f.rn, f.cn)
               WHEN f.lvl2 = 0 AND f.isviol = 1
                    THEN '；补充规则5.6(2)特殊说明：因违规虚假降级落入极差，不作任何豁免'
               WHEN f.lvl2 = 0 AND f.ratio IS NOT NULL AND f.ratio > 0.20
                    THEN printf('；补充规则5.6(1)：%s 极差占比 %.1f%%>20%%，三项得分强排 %d/%d，未进入豁免名额，评级为极差',
                                f.area, f.ratio * 100, f.rn, f.cn)
               WHEN f.lvl2 = 0
                    THEN printf('；补充规则5.6(2)：%s 极差占比 %.1f%%<=20%%，评级为极差', f.area, COALESCE(f.ratio, 0) * 100)
               ELSE '' END
FROM _final f;

-- ---------------------------------------------------------------------
-- 6. 扣罚（5.5）：极差站点强排，前30%单量覆盖的站点 0.05 元/单，后70% 0.10 元/单；
--    单量跨越 30% 分界线的站点：一半及以上落在前30% → 全额 0.05，否则 0.10
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS _pen;
CREATE TABLE _pen AS
WITH bad AS (
  SELECT f.id, f.w, f.total,
         COALESCE(SUM(f.w) OVER (ORDER BY f.total DESC, f.id
                                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS cum_prev
  FROM _final f
  WHERE f.lvl3 = 0
), wt AS (
  SELECT SUM(w) AS wb FROM bad
)
SELECT b.id, b.w, b.total, b.cum_prev, t.wb,
       MAX(0.0, MIN(b.cum_prev + b.w, 0.3 * t.wb) - b.cum_prev) AS part_before,
       CASE WHEN 2 * MAX(0.0, MIN(b.cum_prev + b.w, 0.3 * t.wb) - b.cum_prev) >= b.w
            THEN 0.05 ELSE 0.10 END AS rate
FROM bad b CROSS JOIN wt t;

-- ---------------------------------------------------------------------
-- 7. 奖金包（5.3）：0.3 元/单 × 太原配送完成单量 + 极差站点扣罚 + 其他项(无数据=0)
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS _pack;
CREATE TABLE _pack AS
SELECT ROUND(0.3 * (SELECT SUM(配送完成单量) FROM stations)
             + (SELECT COALESCE(SUM(ROUND(rate * w, 2)), 0) FROM _pen), 2) AS pack,
       (SELECT SUM(配送完成单量) FROM stations) AS total_w,
       (SELECT COALESCE(SUM(ROUND(rate * w, 2)), 0) FROM _pen) AS pen_total;

-- ---------------------------------------------------------------------
-- 8. 奖金包分配（5.4）：优秀/良好/合格 = 倍数 3/2/1，按各档单量加权
--    优秀奖励标准 = (S优*3/(S优*3+S良*2+S合*1)) * 奖金包 / S优
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS _rate;
CREATE TABLE _rate AS
WITH s AS (
  SELECT SUM(CASE WHEN lvl3 = 3 THEN w ELSE 0 END) AS sx,
         SUM(CASE WHEN lvl3 = 2 THEN w ELSE 0 END) AS sl,
         SUM(CASE WHEN lvl3 = 1 THEN w ELSE 0 END) AS sh
  FROM _final
)
SELECT s.sx, s.sl, s.sh, (3 * s.sx + 2 * s.sl + s.sh) AS denom, p.pack, p.total_w, p.pen_total
FROM s CROSS JOIN _pack p;

INSERT INTO payout (站点编号, 奖金, 扣罚, 说明)
SELECT f.id,
       CASE f.lvl3
         WHEN 3 THEN ROUND(3.0 * r.pack / r.denom * f.w, 2)
         WHEN 2 THEN ROUND(2.0 * r.pack / r.denom * f.w, 2)
         WHEN 1 THEN ROUND(1.0 * r.pack / r.denom * f.w, 2)
         ELSE 0 END AS 奖金,
       CASE WHEN f.lvl3 = 0 THEN COALESCE(ROUND(pn.rate * pn.w, 2), 0) ELSE 0 END AS 扣罚,
       CASE WHEN f.lvl3 = 3 THEN
              printf('优秀（倍数3）：奖金包 %.2f 元 = 0.3×总完成单量%d + 极差扣罚%.2f；优秀/良好/合格单量 %d/%d/%d，加权分母 %d；本站单量%d → 奖金 %.2f 元',
                     r.pack, r.total_w, r.pen_total, r.sx, r.sl, r.sh, r.denom, f.w, 3.0 * r.pack / r.denom * f.w)
            WHEN f.lvl3 = 2 THEN
              printf('良好（倍数2）：奖金包 %.2f 元；优秀/良好/合格单量 %d/%d/%d，加权分母 %d；本站单量%d → 奖金 %.2f 元',
                     r.pack, r.sx, r.sl, r.sh, r.denom, f.w, 2.0 * r.pack / r.denom * f.w)
            WHEN f.lvl3 = 1 THEN
              printf('合格（倍数1）：奖金包 %.2f 元；优秀/良好/合格单量 %d/%d/%d，加权分母 %d；本站单量%d → 奖金 %.2f 元',
                     r.pack, r.sx, r.sl, r.sh, r.denom, f.w, 1.0 * r.pack / r.denom * f.w)
            ELSE
              printf('极差：无奖金分配资格，按单扣罚；极差站单量合计 %d，30%%分界线 %.1f 单，本站位于强排累计 %d~%d 单、落在前30%%部分 %d 单，单价 %.2f 元/单 × %d 单 = %.2f 元',
                     pn.wb, 0.3 * pn.wb, pn.cum_prev, pn.cum_prev + pn.w, pn.part_before, pn.rate, pn.w, pn.rate * pn.w)
       END
FROM _final f
CROSS JOIN _rate r
LEFT JOIN _pen pn ON pn.id = f.id;
