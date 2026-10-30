-- =============================================================
-- grades.sql：按 scheme.txt 原文，在 recompute.sql 的 totals 基础上算评级与奖惩
-- 输出：grades（逐站评级）、payout（逐站奖金/扣罚，金额为正数元）
-- 依据：七、5、1 划线规则 / 5.2 评级 / 5.3~5.5 奖惩与分配 / 5.6 补充规则 / 4.15、4.16 调级
-- 歧义（目标线安全线只给了 B 级、极差豁免 20% 取整、新站扣罚豁免等）见 notes.md
-- =============================================================
DROP TABLE IF EXISTS grades;
DROP TABLE IF EXISTS payout;

CREATE TABLE grades (
  站点编号 TEXT,
  评级     TEXT,   -- 优秀 | 良好 | 合格 | 极差（方案 5.2 的等级名）
  说明     TEXT
);

CREATE TABLE payout (
  站点编号 TEXT,
  奖金     REAL,   -- 正数（元），无资格为 0
  扣罚     REAL,   -- 正数（元），无扣罚为 0
  说明     TEXT
);

-- -------------------------------------------------------------
-- 1、评级
-- -------------------------------------------------------------
INSERT INTO grades (站点编号, 评级, 说明)
WITH b AS (
  SELECT
    t.站点编号,
    t.总分,
    st."排名区域" 排名区域,
    st."站点难度" 难度,
    st."上月评级" 上月评级,
    COALESCE(st."配送完成单量", 0) * 1.0 单量,
    -- 5.6(1) 用于极差豁免的【配送准时率+复合严重超时率+配送客诉率】得分
    IFNULL((SELECT 得分 FROM item_scores WHERE 站点编号 = t.站点编号 AND 考核项 = '配送准时率'), 0)
  + IFNULL((SELECT 得分 FROM item_scores WHERE 站点编号 = t.站点编号 AND 考核项 = '复合严重超时率'), 0)
  + IFNULL((SELECT 得分 FROM item_scores WHERE 站点编号 = t.站点编号 AND 考核项 = '配送主做功客诉率(进线口径)'), 0) 三指标得分,
    COALESCE(st."配送刷单量", 0)   刷单量,
    COALESCE(st."虚假补时单量", 0) 虚假补时
  FROM totals t
  JOIN stations st ON st."站点编号" = t.站点编号
),
-- 5.2(1)(4)：目标线 95、安全线 75（方案只给 B 级，见 notes.md）
c1 AS (
  SELECT b.*,
    CASE WHEN b.总分 >= 95 THEN '优秀'
         WHEN b.总分 >= 75 THEN '待强排'
         ELSE '极差' END 初评
  FROM b
),
-- 5.2(2)(3)：安全线与目标线之间，在排名区域内按单量强排
band AS (
  SELECT c1.*,
    IFNULL(SUM(c1.单量) OVER (PARTITION BY c1.排名区域
                              ORDER BY c1.总分 DESC, c1.站点编号
                              ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) 前置单量,
    SUM(c1.单量) OVER (PARTITION BY c1.排名区域) 组内单量
  FROM c1
  WHERE c1.初评 = '待强排'
),
band2 AS (
  SELECT band.*,
    (前置单量 + 前置单量 + 单量) / (2.0 * 组内单量) 强排位置,
    CASE WHEN (前置单量 + 前置单量 + 单量) / (2.0 * 组内单量) <= 0.40 THEN '良好' ELSE '合格' END 强排评级
  FROM band
),
c2 AS (
  SELECT 站点编号, 总分, 排名区域, 难度, 上月评级, 单量, 三指标得分, 刷单量, 虚假补时,
         初评 AS 评级, NULL AS 强排位置
  FROM c1 WHERE 初评 <> '待强排'
  UNION ALL
  SELECT 站点编号, 总分, 排名区域, 难度, 上月评级, 单量, 三指标得分, 刷单量, 虚假补时,
         强排评级, 强排位置
  FROM band2
),
-- 5.6(1)：分组极差占比 >20% 时，安全线以下站点按三指标得分强排，前 20% 站数豁免为合格
grp AS (
  SELECT 排名区域, COUNT(*) 组站数,
         SUM(CASE WHEN 评级 = '极差' THEN 1 ELSE 0 END) 极差数
  FROM c2 GROUP BY 排名区域
),
ex AS (
  SELECT c2.站点编号,
    ROW_NUMBER() OVER (PARTITION BY c2.排名区域 ORDER BY c2.三指标得分 DESC, c2.站点编号) 极差名次
  FROM c2 WHERE c2.评级 = '极差'
),
c3 AS (
  SELECT c2.*, g.组站数, g.极差数, IFNULL(ex.极差名次, 0) 极差名次,
         CAST(ROUND(g.组站数 * 0.2) AS INTEGER) 豁免名额
  FROM c2
  JOIN grp g ON g.排名区域 = c2.排名区域
  LEFT JOIN ex ON ex.站点编号 = c2.站点编号
),
c4 AS (
  SELECT c3.*,
    CASE WHEN c3.评级 = '极差'
              AND c3.极差数 * 1.0 / c3.组站数 > 0.20
              AND c3.极差名次 <= c3.豁免名额
         THEN '合格' ELSE c3.评级 END 评级2
  FROM c3
),
-- 4.15、4.16 调级项：50≤刷单<100 或 100≤虚假补时<200 降 1 级；刷单≥100 或 虚假补时≥200 降至极差；同时存在则连续降级
c5 AS (
  SELECT c4.*,
    CASE c4.评级2 WHEN '优秀' THEN 3 WHEN '良好' THEN 2 WHEN '合格' THEN 1 ELSE 0 END 级数,
    CASE WHEN c4.刷单量 >= 100 OR c4.虚假补时 >= 200 THEN 1 ELSE 0 END 直落极差,
    (CASE WHEN c4.刷单量 >= 50   AND c4.刷单量 < 100   THEN 1 ELSE 0 END)
  + (CASE WHEN c4.虚假补时 >= 100 AND c4.虚假补时 < 200 THEN 1 ELSE 0 END) 降级步数
  FROM c4
),
c6 AS (
  SELECT c5.*,
    CASE WHEN c5.直落极差 = 1 THEN 0
         ELSE MAX(0, c5.级数 - c5.降级步数) END 最终级数
  FROM c5
)
SELECT
  站点编号,
  CASE 最终级数 WHEN 3 THEN '优秀' WHEN 2 THEN '良好' WHEN 1 THEN '合格' ELSE '极差' END AS 评级,
  '总分 ' || ROUND(总分, 2) || '（目标线 95、安全线 75）；'
  || CASE 评级2
       WHEN '优秀' THEN '达目标线 → 优秀'
       WHEN '良好' THEN '安全线与目标线之间，' || 排名区域 || ' 强排位置 '
                     || ROUND(强排位置 * 100, 1) || '% ≤40% → 良好'
       WHEN '合格' THEN CASE
                          WHEN 评级 = '极差'
                          THEN '分组("' || 排名区域 || '")极差占比 '
                               || ROUND(极差数 * 100.0 / 组站数, 1) || '% >20%，按三指标得分强排小组前 '
                               || 豁免名额 || ' 名 → 豁免为合格'
                          ELSE '安全线与目标线之间，' || 排名区域 || ' 强排位置 '
                               || ROUND(强排位置 * 100, 1) || '% >40% → 合格'
                        END
       ELSE '低于安全线 → 极差'
     END
  || CASE WHEN 降级步数 + 直落极差 > 0
          THEN '；调级：'
               || CASE WHEN 直落极差 = 1
                       THEN '配送刷单量 ≥100 或 虚假补时单量 ≥200 → 排名降至极差'
                       ELSE '降 ' || 降级步数 || ' 级（刷单 50~99 或 虚假补时 100~199）' END
          ELSE '' END
  || CASE WHEN 级数 = 0 AND 降级步数 + 直落极差 > 0
          THEN '；该站原评已是极差：奖励清零且额外 -0.1 元/单'
          ELSE '' END
FROM c6
ORDER BY 站点编号;

-- -------------------------------------------------------------
-- 2、奖惩：奖金包 = 0.3 × 配送完成单量 + 极差站扣罚（5.3(2)、5.5(3)）
--    分配：优秀/良好/合格倍数 3/2/1；极差无资格且按单扣罚（5.4、5.5）
-- -------------------------------------------------------------
INSERT INTO payout (站点编号, 奖金, 扣罚, 说明)
WITH f AS (
  SELECT
    g.站点编号, g.评级, g.说明 评级说明,
    (SELECT 总分 FROM totals WHERE 站点编号 = g.站点编号) 总分,
    COALESCE(st."配送完成单量", 0) * 1.0 单量,
    st."上月评级" 上月评级,
    CASE g.评级 WHEN '优秀' THEN 3 WHEN '良好' THEN 2 WHEN '合格' THEN 1 ELSE 0 END 倍数,
    CASE WHEN INSTR(g.说明, '额外 -0.1 元/单') > 0 THEN 1 ELSE 0 END 额外扣罚
  FROM grades g
  JOIN stations st ON st."站点编号" = g.站点编号
),
-- 5.5(1)(2)：极差站按总分强排，前 30% 单量覆盖 0.05 元/单，其余 0.1 元/单（用单量中点判断分界线）
bad AS (
  SELECT f.站点编号, f.单量, f.总分, f.上月评级, f.额外扣罚,
    IFNULL(SUM(f.单量) OVER (ORDER BY f.总分 DESC, f.站点编号
                             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) 前置单量,
    SUM(f.单量) OVER () 极差总单量
  FROM f WHERE f.评级 = '极差'
),
bad2 AS (
  SELECT bad.*, (前置单量 + 前置单量 + 单量) / (2.0 * 极差总单量) 强排位置
  FROM bad
),
bad3 AS (
  SELECT bad2.*,
    CASE WHEN 上月评级 IS NULL THEN 0.0        -- 5.5 注②：新开业站点合格线以下不扣罚
         WHEN 强排位置 <= 0.30 THEN 0.05
         ELSE 0.1 END 扣罚单价
  FROM bad2
),
f2 AS (
  SELECT f.站点编号, f.评级, f.单量, f.倍数, f.上月评级, f.额外扣罚,
    IFNULL(bad3.扣罚单价, 0) 扣罚单价,
    bad3.强排位置,
    ROUND(IFNULL(bad3.扣罚单价, 0) * f.单量 + f.额外扣罚 * 0.1 * f.单量, 2) 扣罚
  FROM f
  LEFT JOIN bad3 ON bad3.站点编号 = f.站点编号
),
tot AS (
  SELECT SUM(单量) 总单量, IFNULL(SUM(扣罚), 0) 总扣罚, IFNULL(SUM(单量 * 倍数), 0) 倍分总
  FROM f2
)
SELECT
  f2.站点编号,
  ROUND(CASE WHEN f2.倍数 = 0 OR tot.倍分总 = 0 THEN 0.0
             ELSE (0.3 * tot.总单量 + tot.总扣罚) * f2.倍数 * f2.单量 / tot.倍分总 END, 2) AS 奖金,
  ROUND(f2.扣罚, 2) AS 扣罚,
  CASE WHEN f2.倍数 = 0
       THEN '评级极差，无奖金包分配资格；'
            || CASE WHEN f2.扣罚单价 = 0
                    THEN '新开业站点（上月无评级）合格线以下不扣罚'
                    ELSE '按单扣罚 ' || f2.扣罚单价 || ' 元/单（极差站强排位置 '
                         || ROUND(f2.强排位置 * 100, 1) || '%）' END
            || CASE WHEN f2.额外扣罚 = 1 THEN '，另加 -0.1 元/单' ELSE '' END
       ELSE '评级 ' || f2.评级 || '，奖励倍数 ' || f2.倍数
            || '；奖金包 = 0.3×' || ROUND(tot.总单量, 0) || ' + 极差扣罚 ' || ROUND(tot.总扣罚, 2)
            || ' = ' || ROUND(0.3 * tot.总单量 + tot.总扣罚, 2)
            || '；奖金 = 单量×倍数/倍分总(' || ROUND(tot.倍分总, 0) || ')×奖金包'
       END AS 说明
FROM f2, tot
ORDER BY f2.站点编号;