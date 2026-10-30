-- 独立复算（续）：站点评级（grades）与奖惩金额（payout）
-- 输入：recompute.sql 产出的 totals（总分）；站点分组/单量取 stations
-- 依据：scheme.txt 5.1 划线、5.2 评级、4.15/4.16 调级项、5.3~5.6 奖惩
-- 梯队：优秀 > 良好 > 合格 > 极差（“降1级”即沿此梯队下移一档）

DROP TABLE IF EXISTS grades;
DROP TABLE IF EXISTS payout;
CREATE TABLE grades (站点编号 TEXT, 评级 TEXT, 说明 TEXT);
CREATE TABLE payout (站点编号 TEXT, 奖金 REAL, 扣罚 REAL, 说明 TEXT);

--------------------------------------------------------------------------
-- 1) 基础评级：目标线/安全线 + 组内单量加权强排位置
--------------------------------------------------------------------------
DROP TABLE IF EXISTS temp.g1;
CREATE TEMP TABLE g1 AS
WITH t AS (
  SELECT tot.站点编号, tot.总分, s.站点难度, s.排名区域, s.配送完成单量, s.新开业天数,
         s.配送刷单量, s.虚假补时单量,
         CASE s.站点难度 WHEN 'A' THEN 95.0 WHEN 'B' THEN 92.0 WHEN 'C' THEN 91.0 ELSE 90.0 END AS 目标线,
         CASE s.站点难度 WHEN 'A' THEN 80.0 WHEN 'B' THEN 75.0 WHEN 'C' THEN 70.0 ELSE 67.0 END AS 安全线,
         COALESCE((SELECT SUM(i.得分) FROM item_scores i
                    WHERE i.站点编号 = tot.站点编号
                      AND i.考核项 IN ('配送准时率','复合严重超时率','配送主做功客诉率(进线口径)')), 0) AS 核心三项
  FROM totals tot JOIN stations s ON s.站点编号 = tot.站点编号
),
band AS (
  SELECT 站点编号,
         ROUND(((cum_incl - 配送完成单量) * 1.0 / 组单量 + cum_incl * 1.0 / 组单量) / 2, 6) AS 强排位置
  FROM (
    SELECT 站点编号, 配送完成单量,
           SUM(配送完成单量) OVER (PARTITION BY 排名区域 ORDER BY 总分 DESC, 站点编号
                                   ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum_incl,
           SUM(配送完成单量) OVER (PARTITION BY 排名区域) AS 组单量
    FROM t
    WHERE 总分 >= 安全线 AND 总分 < 目标线
  )
)
SELECT t.*, b.强排位置,
  CASE WHEN t.总分 >= t.目标线 THEN '优秀'
       WHEN t.总分 <  t.安全线 THEN '极差'
       WHEN b.强排位置 <= 0.40 THEN '良好'
       ELSE '合格' END AS 基础评级
FROM t LEFT JOIN band b ON b.站点编号 = t.站点编号;

--------------------------------------------------------------------------
-- 2) 补充规则 5.6：组内极差占比 >20% 时按【准时率+复合超时率+客诉率】强排豁免
--    允许的极差站数 = 组内总站数*20%（向下取整）；超出的部分按核心三项得分高低，
--    得分靠前的评级为“合格”，靠后的仍为“极差”。
--------------------------------------------------------------------------
DROP TABLE IF EXISTS temp.g2;
CREATE TEMP TABLE g2 AS
WITH grp AS (
  SELECT 排名区域, COUNT(*) AS 组总站数,
         SUM(CASE WHEN 基础评级 = '极差' THEN 1 ELSE 0 END) AS 组极差数
  FROM g1 GROUP BY 排名区域
),
j AS (
  SELECT g.*, grp.组总站数, grp.组极差数, CAST(grp.组总站数 * 0.2 AS INTEGER) AS 允许极差数,
         CASE WHEN grp.组极差数 * 1.0 / grp.组总站数 > 0.2 THEN 1 ELSE 0 END AS 触发5_6
  FROM g1 g JOIN grp ON grp.排名区域 = g.排名区域
),
r AS (
  SELECT 站点编号,
         ROW_NUMBER() OVER (PARTITION BY 排名区域 ORDER BY 核心三项 DESC, 总分 DESC, 站点编号) AS 极差内序号
  FROM j WHERE 基础评级 = '极差'
)
SELECT j.*, r.极差内序号,
  CASE
    WHEN j.基础评级 <> '极差' THEN j.基础评级
    WHEN j.触发5_6 = 1 AND j.组极差数 > j.允许极差数
         AND r.极差内序号 <= j.组极差数 - j.允许极差数 THEN '合格'
    ELSE '极差' END AS 评级5_6
FROM j LEFT JOIN r ON r.站点编号 = j.站点编号;

--------------------------------------------------------------------------
-- 3) 调级项 4.15 / 4.16：配送刷单量、虚假补时单量 → 降1级 / 降至极差（同时触发则连续降级）
--------------------------------------------------------------------------
DROP TABLE IF EXISTS temp.g3;
CREATE TEMP TABLE g3 AS
WITH st AS (
  SELECT *,
    MIN(3,
        CASE WHEN 配送刷单量 >= 100 THEN 3 WHEN 配送刷单量 >= 50 THEN 1 ELSE 0 END
      + CASE WHEN 虚假补时单量 >= 200 THEN 3 WHEN 虚假补时单量 >= 100 THEN 1 ELSE 0 END) AS 降级档数,
    CASE 评级5_6 WHEN '优秀' THEN 0 WHEN '良好' THEN 1 WHEN '合格' THEN 2 ELSE 3 END AS 档位
  FROM g2
)
SELECT st.*,
  CASE
    WHEN 降级档数 = 0 THEN 评级5_6
    WHEN MIN(3, 档位 + 降级档数) = 0 THEN '优秀'
    WHEN MIN(3, 档位 + 降级档数) = 1 THEN '良好'
    WHEN MIN(3, 档位 + 降级档数) = 2 THEN '合格'
    ELSE '极差' END AS 评级,
  CASE WHEN 降级档数 > 0 AND 评级5_6 = '极差' THEN 1 ELSE 0 END AS 违规且原为极差
FROM st;

--------------------------------------------------------------------------
-- 4) grades
--------------------------------------------------------------------------
INSERT INTO grades
SELECT 站点编号, 评级,
  '目标线' || 目标线 || '/安全线' || 安全线 || '（' || 站点难度 || '级），总分' || ROUND(总分, 2)
  || CASE WHEN 基础评级 = '优秀' THEN '，达到目标线→优秀'
          WHEN 基础评级 = '极差' THEN '，低于安全线→极差'
          ELSE '，处于安全线与目标线之间，组内单量加权强排位置'
               || ROUND(强排位置 * 100, 2) || '%（≤40%→良好，否则合格）'
     END
  || CASE WHEN 触发5_6 = 1 AND 基础评级 = '极差'
          THEN '；组内极差站占比' || ROUND(组极差数 * 100.0 / 组总站数, 2)
               || '%>20%，按准时率+复合超时率+客诉率强排（允许极差' || 允许极差数
               || '站，核心三项' || ROUND(核心三项, 2) || '，极差内第' || 极差内序号
               || '名）→' || 评级5_6
          ELSE '' END
  || CASE WHEN 降级档数 > 0
          THEN '；调级项触发（配送刷单量' || 配送刷单量 || '、虚假补时单量' || 虚假补时单量
               || '）降' || 降级档数 || '级：' || 评级5_6 || '→' || 评级
          ELSE '' END
FROM g3;

--------------------------------------------------------------------------
-- 5) 扣罚：极差站强排，前30%单量覆盖的站 0.05 元/单，后70% 0.1 元/单
--    分界线落在某站单量中间时：该站≥50%单量在前30%则全按0.05，否则全按0.1（5.5(2)）
--    新开业≤15天且低于合格线的站不扣罚（5.5 注②）；违规且原为极差的站按违规责任
--    奖励清零且 -0.1 元/单（4.15/4.16）
--------------------------------------------------------------------------
DROP TABLE IF EXISTS temp.pen;
CREATE TEMP TABLE pen AS
WITH ji AS (
  SELECT 站点编号, 总分, 配送完成单量 AS vol, 新开业天数, 违规且原为极差,
         SUM(配送完成单量) OVER (PARTITION BY 1 ORDER BY 总分 DESC, 站点编号
                                 ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum_incl,
         COALESCE(SUM(配送完成单量) OVER (PARTITION BY 1 ORDER BY 总分 DESC, 站点编号
                                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS cum_before,
         SUM(配送完成单量) OVER (PARTITION BY 1) AS 极差组单量
  FROM g3 WHERE 评级 = '极差'
)
SELECT 站点编号, vol,
  CASE
    WHEN 新开业天数 IS NOT NULL AND 新开业天数 <= 15 THEN 0.0
    WHEN 违规且原为极差 = 1 THEN 0.1
    WHEN cum_incl <= 0.3 * 极差组单量 THEN 0.05
    WHEN cum_before >= 0.3 * 极差组单量 THEN 0.1
    WHEN (0.3 * 极差组单量 - cum_before) * 2 >= vol THEN 0.05
    ELSE 0.1 END AS rate,
  ROUND(vol * (CASE
    WHEN 新开业天数 IS NOT NULL AND 新开业天数 <= 15 THEN 0.0
    WHEN 违规且原为极差 = 1 THEN 0.1
    WHEN cum_incl <= 0.3 * 极差组单量 THEN 0.05
    WHEN cum_before >= 0.3 * 极差组单量 THEN 0.1
    WHEN (0.3 * 极差组单量 - cum_before) * 2 >= vol THEN 0.05
    ELSE 0.1 END), 4) AS 扣罚额,
  新开业天数, 违规且原为极差,
  ROUND(cum_before * 100.0 / 极差组单量, 2) || '%~' || ROUND(cum_incl * 100.0 / 极差组单量, 2) || '%' AS 单量位置
FROM ji;

--------------------------------------------------------------------------
-- 6) payout：奖金包 = 0.3元/单×城市配送完成单量 + 极差站扣罚；
--    优秀/良好/合格 各按 3/2/1 倍权重分配奖金包（5.3、5.4）
--------------------------------------------------------------------------
DROP TABLE IF EXISTS temp.pool;
CREATE TEMP TABLE pool AS
SELECT 0.3 * (SELECT SUM(配送完成单量) FROM stations)
     + COALESCE((SELECT SUM(扣罚额) FROM pen), 0) AS 奖金包,
       (SELECT SUM(配送完成单量) FROM stations) AS 城市单量,
       (SELECT SUM(CASE 评级 WHEN '优秀' THEN 配送完成单量 * 3.0
                            WHEN '良好' THEN 配送完成单量 * 2.0
                            WHEN '合格' THEN 配送完成单量 * 1.0 ELSE 0 END) FROM g3) AS 加权单量;

INSERT INTO payout
SELECT g.站点编号,
  ROUND(CASE g.评级
          WHEN '优秀' THEN 3.0 * p.奖金包 / p.加权单量 * g.配送完成单量
          WHEN '良好' THEN 2.0 * p.奖金包 / p.加权单量 * g.配送完成单量
          WHEN '合格' THEN 1.0 * p.奖金包 / p.加权单量 * g.配送完成单量
          ELSE 0 END, 2) AS 奖金,
  ROUND(COALESCE(pen.扣罚额, 0), 2) AS 扣罚,
  '评级' || g.评级
  || CASE g.评级
       WHEN '优秀' THEN '；奖励倍数3，奖金=3×奖金包' || ROUND(p.奖金包, 2) || '/加权单量'
                         || ROUND(p.加权单量, 1) || '×站点单量' || g.配送完成单量
       WHEN '良好' THEN '；奖励倍数2，奖金=2×奖金包' || ROUND(p.奖金包, 2) || '/加权单量'
                         || ROUND(p.加权单量, 1) || '×站点单量' || g.配送完成单量
       WHEN '合格' THEN '；奖励倍数1，奖金=1×奖金包' || ROUND(p.奖金包, 2) || '/加权单量'
                         || ROUND(p.加权单量, 1) || '×站点单量' || g.配送完成单量
       ELSE '；极差站无分配资格，按单扣罚' END
  || CASE WHEN g.评级 = '极差'
          THEN '：' || ROUND(pen.rate, 2) || '元/单×' || g.配送完成单量 || '单（极差站按总分强排，单量位置'
               || pen.单量位置 || '）'
               || CASE WHEN pen.新开业天数 IS NOT NULL AND pen.新开业天数 <= 15
                       THEN '；新开业≤15天且低于合格线，不扣罚（5.5注②）' ELSE '' END
               || CASE WHEN pen.违规且原为极差 = 1
                       THEN '；违规调级且原为极差，奖励清零且-0.1元/单（4.15/4.16）' ELSE '' END
          ELSE '' END
FROM g3 g CROSS JOIN pool p LEFT JOIN pen ON pen.站点编号 = g.站点编号;