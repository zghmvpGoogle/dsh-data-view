-- ============================================================================
-- 独立复算（合成数据）：按 scheme.txt 5、激励规则 计算评级与奖金/扣罚
-- 依赖 recompute.sql 的结果（base_metrics、item_scores、totals）
-- 结果表：grades(站点编号, 评级, 说明)、payout(站点编号, 奖金, 扣罚, 说明)
-- 金额单位：元；单量口径：配送完成单量。
-- ============================================================================

DROP TABLE IF EXISTS grades;
DROP TABLE IF EXISTS payout;
DROP TABLE IF EXISTS 评级线;
DROP TABLE IF EXISTS gw1;
DROP TABLE IF EXISTS gw2;
DROP TABLE IF EXISTS gw3;
DROP TABLE IF EXISTS gw4;
DROP TABLE IF EXISTS gw6;
DROP TABLE IF EXISTS gw7;
DROP TABLE IF EXISTS gw8;
DROP TABLE IF EXISTS gw5;

-- 5.5(4) 目标线与安全线；注① 新开业站点首月按 B 级站点
CREATE TABLE 评级线 (难度 TEXT, 目标线 REAL, 安全线 REAL);
INSERT INTO 评级线 VALUES ('A', 95, 80), ('B', 90, 70), ('C', 85, 68), ('D', 80, 62);

-- ---------------------------------------------------------------------------
-- gw1：站点事实 + 总分 + 目标/安全线 + 三线得分 + 调级项降级数
-- ---------------------------------------------------------------------------
CREATE TABLE gw1 AS
SELECT
  b.站点编号, b.分组, b.难度, b.站点类型, b.单量, b.新开业天数, b.刷单量, b.补时量, t.总分,
  CASE WHEN b.新开业天数 IS NOT NULL THEN 'B' ELSE b.难度 END AS 适用难度,
  L.目标线, L.安全线,
  (SELECT ROUND(SUM(得分), 4) FROM item_scores i
    WHERE i.站点编号 = b.站点编号
      AND i.考核项 IN ('配送准时率', '复合严重超时率', '配送主做功客诉率(进线口径)')) AS 三线得分,
  -- 4.15 配送刷单量、4.16 虚假补时单量：降级数（3 = 直接降至极差，1 = 降 1 级，可叠加即连续降级）
  CASE WHEN b.刷单量 >= 100 THEN 3 WHEN b.刷单量 >= 50 THEN 1 ELSE 0 END
  + CASE WHEN b.补时量 >= 200 THEN 3 WHEN b.补时量 >= 100 THEN 1 ELSE 0 END AS 降级数
FROM base_metrics b
JOIN totals t ON t.站点编号 = b.站点编号
JOIN 评级线 L ON L.难度 = CASE WHEN b.新开业天数 IS NOT NULL THEN 'B' ELSE b.难度 END
WHERE b.站点类型 <> '测试站点';

-- ---------------------------------------------------------------------------
-- gw2：初判（目标线/安全线）
-- ---------------------------------------------------------------------------
CREATE TABLE gw2 AS
SELECT *,
  CASE WHEN 总分 >= 目标线 THEN '优秀'
       WHEN 总分 >= 安全线 THEN '待强排'
       ELSE '待定极差' END AS 初判
FROM gw1;

-- ---------------------------------------------------------------------------
-- gw3：组内统计 + 目标线与安全线之间的强排位置（5.2(3)）+ 安全线以下三线强排名次（5.6）
-- ---------------------------------------------------------------------------
CREATE TABLE gw3 AS
SELECT *,
  CAST(0.2*组站数 AS INTEGER)
  + CASE WHEN 0.2*组站数 > CAST(0.2*组站数 AS INTEGER) THEN 1 ELSE 0 END AS 保留极差数
FROM (
  SELECT *,
    COUNT(*) OVER (PARTITION BY 分组) AS 组站数,
    SUM(CASE WHEN 初判 = '待定极差' THEN 1 ELSE 0 END) OVER (PARTITION BY 分组) AS 组极差数,
    -- 5.2(3) 强排位置 = (排在前面站点的单量之和 + 含本站的单量之和) / 2 / 组内区间总单量
    CASE WHEN 初判 = '待强排' THEN
      (COALESCE(SUM(CASE WHEN 初判 = '待强排' THEN 单量 END) OVER w_before, 0)
       + SUM(CASE WHEN 初判 = '待强排' THEN 单量 END) OVER w_incl) / 2.0
      / SUM(CASE WHEN 初判 = '待强排' THEN 单量 END) OVER (PARTITION BY 分组) END AS 强排位置,
    -- 5.6(1) 安全线以下站点按【配送准时率+复合严重超时率+配送客诉率】得分强排
    CASE WHEN 初判 = '待定极差' THEN
      ROW_NUMBER() OVER (PARTITION BY 分组, 初判 ORDER BY 三线得分 DESC, 站点编号) END AS 三线名次
  FROM gw2
  WINDOW w_before AS (PARTITION BY 分组 ORDER BY 总分 DESC, 站点编号
                      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),
         w_incl   AS (PARTITION BY 分组 ORDER BY 总分 DESC, 站点编号
                      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
) t;

-- ---------------------------------------------------------------------------
-- gw4：初评级（5.2 + 5.6 豁免 + 5.6(2) 违规降级不豁免）
-- ---------------------------------------------------------------------------
CREATE TABLE gw4 AS
SELECT *,
  CASE WHEN 初判 = '优秀' THEN '优秀'
       WHEN 初判 = '待强排' THEN CASE WHEN 强排位置 <= 0.40 THEN '良好' ELSE '合格' END
       WHEN 豁免 = 1 THEN '合格'
       ELSE '极差' END AS 初评级
FROM (
  SELECT *,
    -- 极差占比 > 20% 才做三线强排豁免；违规降级落入极差的站点不做任何豁免
    CASE WHEN 初判 = '待定极差' AND 组极差数*1.0/组站数 > 0.20 AND 降级数 = 0
          AND 三线名次 <= 组极差数 - 保留极差数 THEN 1 ELSE 0 END AS 豁免
  FROM gw3
) t;

-- ---------------------------------------------------------------------------
-- gw5：调级项降级后的最终评级
-- ---------------------------------------------------------------------------
CREATE TABLE gw5 AS
SELECT *,
  CASE 最终等级 WHEN 4 THEN '优秀' WHEN 3 THEN '良好' WHEN 2 THEN '合格' ELSE '极差' END AS 评级
FROM (
  SELECT *,
    CASE WHEN 降级数 >= 3 THEN 1
         ELSE MAX(1, (CASE 初评级 WHEN '优秀' THEN 4 WHEN '良好' THEN 3
                                  WHEN '合格' THEN 2 ELSE 1 END) - 降级数) END AS 最终等级
  FROM gw4
) t;

-- ---------------------------------------------------------------------------
-- grades：评级结果
-- ---------------------------------------------------------------------------
CREATE TABLE grades (
  站点编号 TEXT,
  评级 TEXT,
  说明 TEXT
);

INSERT INTO grades
SELECT 站点编号, 评级,
  CASE 初判
    WHEN '优秀' THEN
      printf('总分 %.2f ≥ 目标线 %.0f（%s 级），评级为优秀', 总分, 目标线, 适用难度)
    WHEN '待强排' THEN
      printf('总分 %.2f 在 安全线 %.0f ~ 目标线 %.0f 之间（%s 级），组内（%s）按单量强排位置 %.2f%% %s 40%%，初评%s',
             总分, 安全线, 目标线, 适用难度, 分组, 强排位置*100,
             CASE WHEN 强排位置 <= 0.40 THEN '≤' ELSE '>' END, 初评级)
    ELSE
      printf('总分 %.2f < 安全线 %.0f（%s 级）；组内安全线以下 %d 站/总 %d 站（%.1f%%），%s；按[配送准时率+复合严重超时率+客诉率]得分 %.2f 强排第 %d 位，保留极差 %d 站，本站%s',
             总分, 安全线, 适用难度, 组极差数, 组站数, 100.0*组极差数/组站数,
             CASE WHEN 组极差数*1.0/组站数 > 0.20
                  THEN '极差占比>20%，执行 5.6(1) 三线强排豁免'
                  ELSE '极差占比≤20%，按 5.6(2) 直接评极差' END,
             三线得分, 三线名次, 保留极差数,
             CASE WHEN 初评级 = '合格' THEN '豁免，初评合格' ELSE '评极差' END)
  END
  || CASE WHEN 降级数 > 0 THEN
       printf('；调级项：配送刷单量 %d 单（%s）、虚假补时单量 %d 单（%s），%s，评级 %s',
              刷单量,
              CASE WHEN 刷单量 >= 100 THEN '降至极差' WHEN 刷单量 >= 50 THEN '降1级' ELSE '不触发' END,
              补时量,
              CASE WHEN 补时量 >= 200 THEN '降至极差' WHEN 补时量 >= 100 THEN '降1级' ELSE '不触发' END,
              CASE WHEN 降级数 >= 3 THEN '按 4.15/4.16“降至极差”处理'
                   ELSE printf('降 %d 级%s', 降级数,
                               CASE WHEN 降级数 = 2 THEN '（两项违规连续降级）' ELSE '' END) END,
              CASE WHEN 初评级 = 评级 THEN printf('维持%s', 评级)
                   ELSE printf('由%s降为%s', 初评级, 评级) END)
     ELSE '' END
  || CASE WHEN 新开业天数 IS NOT NULL AND 新开业天数 <= 15 AND 评级 = '极差'
          THEN printf('；新开站首月按 B 级站点划线，开业 %d 天（≤15 天），按 5.5④注② 得分低于合格线本月不扣罚', 新开业天数)
          ELSE '' END
FROM gw5;

-- 测试站点：本方案不适用
INSERT INTO grades
SELECT 站点编号, NULL,
  '测试站点：方案（三、适用区域）明确“不包含测试站点，测试站点考核方案单独制定”，本方案不适用，不参与评级与奖惩'
FROM base_metrics WHERE 站点类型 = '测试站点';

-- ---------------------------------------------------------------------------
-- payout：奖金包、奖励与扣罚
-- ---------------------------------------------------------------------------

-- gw6：评级 + 奖励倍数 + 单量
CREATE TABLE gw6 AS
SELECT 站点编号, 分组, 评级, 初判, 总分, 单量, 新开业天数, 降级数, 刷单量, 补时量,
       CASE 评级 WHEN '优秀' THEN 3 WHEN '良好' THEN 2 WHEN '合格' THEN 1 ELSE 0 END AS 奖励倍数
FROM gw5;

-- gw7：5.5 扣款规则——极差站点按总分由高到低强排，前 30% 单量覆盖 0.05 元/单，其余 0.1 元/单
CREATE TABLE gw7 AS
SELECT *,
  CASE WHEN 评级 <> '极差' THEN 0
       WHEN 新开业天数 IS NOT NULL AND 新开业天数 <= 15 THEN 0
       WHEN 初判 = '待定极差' AND 降级数 > 0 THEN 0.10
       WHEN 前序单量 + 单量/2.0 <= 0.3*极差总单量 THEN 0.05
       ELSE 0.10 END AS 扣罚率
FROM (
  SELECT *,
    COALESCE(SUM(CASE WHEN 评级 = '极差' THEN 单量 END) OVER w_before, 0) AS 前序单量,
    SUM(CASE WHEN 评级 = '极差' THEN 单量 END) OVER () AS 极差总单量
  FROM gw6
  WINDOW w_before AS (ORDER BY 总分 DESC, 站点编号 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
) t;

-- gw8：奖金包与奖金/扣罚金额
CREATE TABLE gw8 AS
SELECT *,
  ROUND(单量*扣罚率, 2) AS 扣罚,
  (SELECT SUM(单量) FROM gw6) AS 总单量,
  (SELECT ROUND(0.3*SUM(单量), 2) FROM gw6) AS 基础奖励池,
  (SELECT ROUND(SUM(ROUND(单量*扣罚率, 2)), 2) FROM gw7) AS 扣罚合计,
  (SELECT SUM(奖励倍数*单量) FROM gw6) AS 加权单量合计
FROM gw7;

CREATE TABLE payout (
  站点编号 TEXT,
  奖金 REAL,
  扣罚 REAL,
  说明 TEXT
);

INSERT INTO payout
SELECT 站点编号,
  CASE WHEN 奖励倍数 > 0
       THEN ROUND(奖金包 * 奖励倍数*单量 / 加权单量合计, 2) ELSE 0 END AS 奖金,
  扣罚,
  printf('评级 %s；本月该城市考核奖金包 %.2f 元 = 基础奖励标准 0.3 元/单 × 上海配送完成单量 %d 单 + 极差站点扣罚合计 %.2f 元 + 其他项 0 元',
         评级, 奖金包, 总单量, 扣罚合计)
  || CASE WHEN 奖励倍数 > 0
          THEN printf('；有奖金包分配资格，奖励倍数 %d：奖金 = 奖金包 × （%d×本站单量 %d）/ ∑（倍数×单量）%.0f = %.2f 元',
                      奖励倍数, 奖励倍数, 单量, 加权单量合计,
                      ROUND(奖金包 * 奖励倍数*单量 / 加权单量合计, 2))
          WHEN 新开业天数 IS NOT NULL AND 新开业天数 <= 15 AND 扣罚率 = 0
          THEN '；极差站点无奖金包分配资格；新开站 15 天内得分低于合格线，按 5.5④注② 本月不扣罚'
          ELSE printf('；极差站点无奖金包分配资格，按单扣罚：极差站点内按总分由高到低强排，前 30%% 单量覆盖 0.05 元/单、其余 0.10 元/单；本站扣罚率 %.2f 元/单 × 单量 %d 单 = %.2f 元；所扣金额计入奖金包',
                      扣罚率, 单量, 扣罚)
          END
FROM (
  SELECT g.*, 基础奖励池 + 扣罚合计 AS 奖金包
  FROM gw8 g
) t
ORDER BY 站点编号;

-- 测试站点：不参与本方案奖惩
INSERT INTO payout
SELECT 站点编号, 0, 0,
  '测试站点：方案（三、适用区域）明确“不包含测试站点，测试站点考核方案单独制定”，本方案不适用，不计奖金、不计扣罚，其单量不计入奖金包'
FROM base_metrics WHERE 站点类型 = '测试站点';
