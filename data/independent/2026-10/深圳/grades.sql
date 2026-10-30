-- 独立复算（合成数据）：评级与奖惩
-- 依据：scheme.txt 5.1~5.6（划线、评级、强排、奖金包、分配、扣款、补充规则）、4.15/4.16（调级项）、5.5(4) 目标线/安全线
-- 依赖 recompute.sql 的 totals / item_scores

DROP TABLE IF EXISTS grades;
CREATE TABLE grades (
  "站点编号" TEXT,
  "评级"     TEXT,
  "说明"     TEXT
);

DROP TABLE IF EXISTS payout;
CREATE TABLE payout (
  "站点编号" TEXT,
  "奖金"     REAL,
  "扣罚"     REAL,
  "说明"     TEXT
);

DROP VIEW IF EXISTS temp.lines;
CREATE TEMP VIEW lines AS
SELECT 'A' AS diff, 96.0 AS tg, 70.0 AS sf UNION ALL
SELECT 'B', 90.0, 63.0 UNION ALL
SELECT 'C', 90.0, 59.0 UNION ALL
SELECT 'D', 86.0, 58.0;

DROP VIEW IF EXISTS temp.g1;
CREATE TEMP VIEW g1 AS
SELECT
  t."站点编号" AS id,
  s."排名区域" AS area,
  s."站点难度" AS diff,
  s."新老城"   AS city,
  s."新开业天数" AS nd,
  s."配送完成单量" AS orders,
  s."配送刷单量"   AS brush,
  s."虚假补时单量" AS fake,
  t."总分" AS total,
  l.tg, l.sf,
  (SELECT i."得分" FROM item_scores i WHERE i."站点编号" = t."站点编号" AND i."考核项" = '配送准时率') AS sc_ontime,
  (SELECT i."得分" FROM item_scores i WHERE i."站点编号" = t."站点编号" AND i."考核项" = '复合严重超时率') AS sc_over,
  (SELECT i."得分" FROM item_scores i WHERE i."站点编号" = t."站点编号" AND i."考核项" = '配送主做功客诉率(进线口径)') AS sc_complaint
FROM totals t
JOIN stations s ON s."站点编号" = t."站点编号"
JOIN lines l ON l.diff = s."站点难度";

DROP VIEW IF EXISTS temp.g2;
CREATE TEMP VIEW g2 AS
SELECT g.*,
  sc_ontime + sc_over + sc_complaint AS three,
  CASE WHEN total >= tg THEN '优秀'
       WHEN total >= sf THEN '待排'
       ELSE '极差' END AS b0
FROM g1 g;

-- 目标线与安全线之间：按排名区域强排（配送完成单量为权重），强排位置<=40% 为良好
DROP VIEW IF EXISTS temp.band;
CREATE TEMP VIEW band AS
SELECT *,
  SUM(orders) OVER (PARTITION BY area ORDER BY total DESC, id
                    ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum,
  SUM(orders) OVER (PARTITION BY area) AS tot
FROM g2 WHERE b0 = '待排';

DROP VIEW IF EXISTS temp.band2;
CREATE TEMP VIEW band2 AS
SELECT b.*, (cum - orders / 2.0) / tot AS pos FROM band b;

DROP VIEW IF EXISTS temp.g3;
CREATE TEMP VIEW g3 AS
SELECT g.id, g.area, g.diff, g.city, g.nd, g.orders, g.brush, g.fake,
       g.total, g.tg, g.sf, g.three,
       CASE WHEN g.b0 = '待排'
            THEN (SELECT CASE WHEN bb.pos <= 0.4 THEN '良好' ELSE '合格' END
                  FROM band2 bb WHERE bb.id = g.id)
            ELSE g.b0 END AS base,
       (SELECT bb.pos FROM band2 bb WHERE bb.id = g.id) AS pos,
       SUM(CASE WHEN g.total < g.sf THEN 1 ELSE 0 END) OVER (PARTITION BY g.area) AS n_below,
       COUNT(*) OVER (PARTITION BY g.area) AS n_group
FROM g2 g;

-- 5.6(1)：极差站占比>20% 时，安全线以下站点按【配送准时率+复合严重超时率+配送客诉率】得分强排，
-- 后 20%（按分组总站数）为极差，其余豁免为合格
DROP VIEW IF EXISTS temp.below;
CREATE TEMP VIEW below AS
SELECT g.*,
  ROW_NUMBER() OVER (PARTITION BY area ORDER BY three DESC, total DESC, id) AS rn,
  CAST(ROUND(0.2 * n_group) AS INTEGER) AS n_worst
FROM g3 g WHERE base = '极差';

DROP VIEW IF EXISTS temp.g4;
CREATE TEMP VIEW g4 AS
SELECT g3.id, g3.area, g3.diff, g3.city, g3.nd, g3.orders, g3.brush, g3.fake,
       g3.total, g3.tg, g3.sf, g3.three, g3.base, g3.pos,
       g3.n_below, g3.n_group, b.rn, b.n_worst,
       CASE WHEN b.rn IS NULL THEN g3.base
            WHEN g3.n_below * 1.0 / g3.n_group > 0.2
             AND b.rn <= g3.n_below - b.n_worst THEN '合格'
            ELSE '极差' END AS g6
FROM g3 LEFT JOIN below b ON b.id = g3.id;

DROP VIEW IF EXISTS temp.g5;
CREATE TEMP VIEW g5 AS
SELECT g4.*,
  CASE WHEN brush >= 100 THEN '极差'
       WHEN brush >= 50 THEN
         CASE g6 WHEN '优秀' THEN '良好' WHEN '良好' THEN '合格' ELSE '极差' END
       ELSE g6 END AS g7
FROM g4;

DROP VIEW IF EXISTS temp.g6v;
CREATE TEMP VIEW g6v AS
SELECT g5.*,
  CASE WHEN fake >= 200 THEN '极差'
       WHEN fake >= 100 THEN
         CASE g7 WHEN '优秀' THEN '良好' WHEN '良好' THEN '合格' ELSE '极差' END
       ELSE g7 END AS grade
FROM g5;

INSERT INTO grades ("站点编号","评级","说明")
SELECT id, grade,
  printf('总分%.2f；目标线%g、安全线%g；', total, tg, sf)
  || CASE
       WHEN base = '优秀' THEN '达到目标线→优秀'
       WHEN base = '良好' THEN printf('安全线以上、目标线以下，区间强排位置%.1f%%（<=40%%）→良好', pos * 100)
       WHEN base = '合格' AND pos IS NOT NULL THEN printf('安全线以上、目标线以下，区间强排位置%.1f%%（>40%%）→合格', pos * 100)
       WHEN base = '极差' AND g6 = '合格'
         THEN printf('安全线以下，分组极差占比%.1f%%>20%%，三项得分强排第%g/%g（不在后20%%）→豁免为合格（5.6(1)）',
                     n_below * 100.0 / n_group, rn, n_below)
       WHEN g6 = '极差' AND n_below * 1.0 / n_group > 0.2
         THEN printf('安全线以下，分组极差占比%.1f%%>20%%，三项得分强排第%g/%g→极差（5.6(1)）',
                     n_below * 100.0 / n_group, rn, n_below)
       ELSE printf('安全线以下，分组极差占比%.1f%%<=20%%，直接极差（5.6(2)）', n_below * 100.0 / n_group)
     END
  || CASE WHEN brush >= 50 OR fake >= 100
          THEN printf('；调级项触发（刷单量%g→%s；虚假补时单量%g→%s）→最终评级%s',
                      brush, CASE WHEN brush >= 100 THEN '降至极差' WHEN brush >= 50 THEN '降1级' ELSE '未触发' END,
                      fake,  CASE WHEN fake  >= 200 THEN '降至极差' WHEN fake  >= 100 THEN '降1级' ELSE '未触发' END,
                      grade)
          ELSE '' END
  || CASE WHEN nd IS NOT NULL AND nd <= 15
          THEN printf('；新开站（新开业天数%g，15天内）%s', nd,
                      CASE WHEN total < sf AND grade = '极差' THEN '，按5.5注②不扣罚' ELSE '' END)
          ELSE '' END
FROM g6v;

-- ============ 奖惩 ============
-- 奖金包 = 0.3 元/单 × 深圳配送完成单量 + 极差站点扣罚 + 其他项(无数据，记0)
-- 扣罚：极差站点在城市内按总分强排，前 30% 单量覆盖 0.05 元/单，其余 0.1 元/单；
--       新开站 15 天内且总分低于安全线者不扣罚（5.5 注②），不参与扣罚强排
DROP VIEW IF EXISTS temp.pen;
CREATE TEMP VIEW pen AS
SELECT id, area, diff, grade, total, sf, nd, orders,
  SUM(orders) OVER (ORDER BY total DESC, id) AS cum,
  SUM(orders) OVER () AS tot
FROM g6v
WHERE grade = '极差'
  AND NOT (nd IS NOT NULL AND nd <= 15 AND total < sf);

DROP VIEW IF EXISTS temp.pen2;
CREATE TEMP VIEW pen2 AS
SELECT p.*,
  MIN(cum, 0.3 * tot) - (cum - orders) AS covered
FROM pen p;

DROP VIEW IF EXISTS temp.pen3;
CREATE TEMP VIEW pen3 AS
SELECT p.*,
  CASE WHEN covered >= orders THEN 0.05
       WHEN covered <= 0 THEN 0.1
       WHEN covered * 1.0 / orders >= 0.5 THEN 0.05
       ELSE 0.1 END AS rate
FROM pen2 p;

-- 奖金包与加权单量
DROP VIEW IF EXISTS temp.poolv;
CREATE TEMP VIEW poolv AS
SELECT
  0.3 * (SELECT SUM(orders) FROM g6v)
      + (SELECT COALESCE(SUM(rate * orders), 0) FROM pen3) AS pool,
  3.0 * (SELECT COALESCE(SUM(orders), 0) FROM g6v WHERE grade = '优秀')
+ 2.0 * (SELECT COALESCE(SUM(orders), 0) FROM g6v WHERE grade = '良好')
+ 1.0 * (SELECT COALESCE(SUM(orders), 0) FROM g6v WHERE grade = '合格') AS w;

INSERT INTO payout ("站点编号","奖金","扣罚","说明")
SELECT g.id,
  ROUND(COALESCE(CASE g.grade
           WHEN '优秀' THEN 3.0
           WHEN '良好' THEN 2.0
           WHEN '合格' THEN 1.0
           ELSE 0.0 END * pv.pool / pv.w * g.orders, 0), 2),
  ROUND(COALESCE(p.rate * g.orders, 0), 2),
  printf('评级%s；配送完成单量%g单；%s', g.grade, g.orders,
    CASE WHEN g.grade = '极差' AND p.rate IS NULL
           THEN '极差无分配资格；新开站15天内且总分低于安全线，不扣罚（5.5注②）'
         WHEN g.grade = '极差'
           THEN printf('极差无分配资格；城市强排按单扣罚%g元/单，扣罚%g元并计入奖金包（5.5(1)；奖金包%g元=0.3元/单×%g单+扣罚%g元）',
                       p.rate, ROUND(p.rate * g.orders, 2), ROUND(pv.pool, 2),
                       (SELECT SUM(orders) FROM g6v), ROUND(pv.pool - 0.3 * (SELECT SUM(orders) FROM g6v), 2))
         WHEN g.grade = '优秀'
           THEN printf('分配资格：奖励倍数3，每单奖励%g元（5.4(2)）', 3.0 * pv.pool / pv.w)
         WHEN g.grade = '良好'
           THEN printf('分配资格：奖励倍数2，每单奖励%g元（5.4(3)）', 2.0 * pv.pool / pv.w)
         ELSE printf('分配资格：奖励倍数1，每单奖励%g元（5.4(4)）', 1.0 * pv.pool / pv.w) END)
FROM g6v g
LEFT JOIN pen3 p ON p.id = g.id
CROSS JOIN poolv pv;