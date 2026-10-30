-- =============================================================================
-- 东莞 2026-10 站点评级与奖惩（承接 recompute.sql 的 item_scores / totals）
-- 依据 scheme.txt：5.1 划线、5.2 评级、5.3 奖惩、5.4 奖金包分配、5.5 扣款、5.6 补充规则
--             + 4.15 配送刷单量 / 4.16 虚假补时单量 的调级（降级）
-- 产出：grades（站点编号, 评级, 说明）、payout（站点编号, 奖金, 扣罚, 说明）
-- 金额单位：元（奖金、扣罚均为正数，没有记 0）
-- =============================================================================

DROP TABLE IF EXISTS grades;
DROP TABLE IF EXISTS payout;
DROP TABLE IF EXISTS g_tw;
DROP TABLE IF EXISTS g_base;
DROP TABLE IF EXISTS g_rank;
DROP TABLE IF EXISTS g_vio;
DROP TABLE IF EXISTS g_res;
DROP TABLE IF EXISTS g_cand;
DROP TABLE IF EXISTS g_all;
DROP TABLE IF EXISTS p_poor;
DROP TABLE IF EXISTS p_fine;
DROP TABLE IF EXISTS p_pack;

-- 5.6 豁免强排用的【配送准时率+复合严重超时率+配送主做功客诉率】原始计分之和
--   item_scores.得分 为加权得分（原始分×分值/100），这里还原成原始分（10 分权重→×10，20 分权重→×5）
CREATE TABLE g_tw AS
SELECT 站点编号,
       SUM(得分 * CASE 考核项 WHEN '配送主做功客诉率(进线口径)' THEN 5.0 ELSE 10.0 END) AS 三项得分
FROM item_scores
WHERE 考核项 IN ('配送准时率', '复合严重超时率', '配送主做功客诉率(进线口径)')
GROUP BY 站点编号;

-- 5.1/5.5(4) 划线：按站点难度等级取目标线/安全线；5.5 注① 新开业站点首月按 B 级站点
CREATE TABLE g_base AS
SELECT t.站点编号,
       t.总分,
       s."排名区域"                                  AS 排名区域,
       s."站点难度"                                  AS 难度,
       CASE WHEN s."新开业天数" IS NOT NULL THEN 'B' ELSE s."站点难度" END AS 评级难度,
       CASE WHEN s."新开业天数" IS NOT NULL THEN 84
            ELSE CASE s."站点难度" WHEN 'A' THEN 85 WHEN 'B' THEN 84 WHEN 'C' THEN 65 ELSE 64 END
       END                                           AS 目标线,
       CASE WHEN s."新开业天数" IS NOT NULL THEN 74
            ELSE CASE s."站点难度" WHEN 'A' THEN 75 WHEN 'B' THEN 74 WHEN 'C' THEN 35 ELSE 33 END
       END                                           AS 安全线,
       s."配送完成单量"                              AS 完成单量,
       s."配送刷单量"                                AS 刷单量,
       s."虚假补时单量"                              AS 补时量,
       s."新开业天数"                                AS 新开业天数
FROM totals t
JOIN stations s ON s."站点编号" = t.站点编号;

-- 5.2(1)(2)(3)(4)：目标线→优秀；安全线~目标线之间在所属排名区域强排，强排位置[0,40%]→良好，其余合格；
--                   低于安全线→极差
CREATE TABLE g_rank AS
WITH b AS (
  SELECT g.*,
         CASE WHEN 总分 >= 目标线 THEN 1 WHEN 总分 >= 安全线 THEN 2 ELSE 0 END AS 档
  FROM g_base g
),
mid AS (
  -- 强排只在「目标线与安全线之间」的站点内部进行，分母也是这些站点的单量之和
  SELECT 站点编号,
         (累计单量 - 完成单量 + 0.0 + 累计单量) / 2.0 / 组单量 AS 强排位置
  FROM (
    SELECT 站点编号, 完成单量,
           SUM(完成单量) OVER (PARTITION BY 排名区域 ORDER BY 总分 DESC, 站点编号
                               ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS 累计单量,
           SUM(完成单量) OVER (PARTITION BY 排名区域)                            AS 组单量
    FROM b WHERE 档 = 2
  ) y
)
SELECT b.*, ROUND(m.强排位置, 4) AS 强排位置,
       CASE WHEN 档 = 1 THEN '优秀'
            WHEN 档 = 0 THEN '极差'
            WHEN m.强排位置 <= 0.40 THEN '良好'
            ELSE '合格' END AS 初评
FROM b LEFT JOIN mid m ON m.站点编号 = b.站点编号;

-- 4.15/4.16 调级项：50≤刷单<100 降1级、≥100 降至极差；100≤补时<200 降1级、≥200 降至极差；
--                两项同时触发连续降级
CREATE TABLE g_vio AS
SELECT v.*,
       CASE WHEN 直接极差 > 0 THEN '极差'
            WHEN 降级数 = 0 THEN 初评
            WHEN 降级数 = 1 THEN CASE 初评 WHEN '优秀' THEN '良好'
                                             WHEN '良好' THEN '合格'
                                             ELSE '极差' END
            ELSE CASE 初评 WHEN '优秀' THEN '合格' ELSE '极差' END END AS 违规后评级
FROM (
  SELECT r.*,
         (CASE WHEN 刷单量 >= 100 THEN 1 ELSE 0 END)
       + (CASE WHEN 补时量 >= 200 THEN 1 ELSE 0 END) AS 直接极差,
         (CASE WHEN 刷单量 >= 50  AND 刷单量 < 100 THEN 1 ELSE 0 END)
       + (CASE WHEN 补时量 >= 100 AND 补时量 < 200 THEN 1 ELSE 0 END) AS 降级数,
         CASE WHEN 刷单量 >= 50 OR 补时量 >= 100 THEN 1 ELSE 0 END AS 违规触发
  FROM g_rank r
) v;

-- 5.6 补充规则：分组内极差站占比 >20% 时，安全线以下站点按【三项得分】强排，
--      豁免数 = 极差站数 - round(20%×分组总站数)，排名靠前者评"合格"，其余仍"极差"；
--      因违规降级落入极差的站点不做任何豁免。
CREATE TABLE g_res AS
WITH j AS (
  SELECT v.*,
         tw.三项得分,
         (SELECT COUNT(*) FROM g_vio y
           WHERE y.排名区域 = v.排名区域 AND y.违规后评级 = '极差') AS 组极差数,
         (SELECT COUNT(*) FROM g_vio y WHERE y.排名区域 = v.排名区域)  AS 组站数
  FROM g_vio v
  LEFT JOIN g_tw tw ON tw.站点编号 = v.站点编号
)
SELECT j.*,
       CAST(ROUND(0.2 * 组站数) AS INTEGER) AS 极差保留数,
       CASE WHEN 组极差数 > 0.2 * 组站数
            THEN MAX(0, 组极差数 - CAST(ROUND(0.2 * 组站数) AS INTEGER))
            ELSE 0 END AS 豁免数
FROM j;

-- 参与豁免强排的仅限「极差且非违规降级」的站点，故先单独排序，再把序号回贴
CREATE TABLE g_cand AS
SELECT 站点编号, 排名区域,
       ROW_NUMBER() OVER (PARTITION BY 排名区域 ORDER BY 三项得分 DESC, 站点编号) AS 豁免序号
FROM g_res
WHERE 违规后评级 = '极差' AND 违规触发 = 0;

CREATE TABLE g_all AS
SELECT r.站点编号, r.总分, r.排名区域, r.难度, r.评级难度, r.目标线, r.安全线, r.完成单量,
       r.刷单量, r.补时量, r.新开业天数, r.初评, r.违规后评级, r.强排位置, r.三项得分,
       r.组极差数, r.组站数, r.极差保留数, r.豁免数, c.豁免序号, r.违规触发, r.直接极差, r.降级数,
       CASE WHEN c.豁免序号 IS NOT NULL AND r.豁免数 > 0 AND c.豁免序号 <= r.豁免数
            THEN '合格' ELSE r.违规后评级 END AS 评级
FROM g_res r
LEFT JOIN g_cand c ON c.站点编号 = r.站点编号;

-- -----------------------------------------------------------------------------
-- 评级结果
-- -----------------------------------------------------------------------------
CREATE TABLE grades (
  站点编号 TEXT,
  评级     TEXT,   -- '优秀' | '良好' | '合格' | '极差'
  说明     TEXT
);

INSERT INTO grades (站点编号, 评级, 说明)
SELECT 站点编号, 评级,
  '总分' || ROUND(总分, 2) || '；按' || 评级难度 || '级划线：目标线' || 目标线
  || '、安全线' || 安全线 || '；'
  || CASE 初评
       WHEN '优秀' THEN '总分>=目标线'
       WHEN '极差'   THEN '总分<安全线'
       ELSE '安全线~目标线之间，在' || 排名区域 || '内按单量强排位置'
            || ROUND(强排位置 * 100, 2) || '%（[0,40%]为良好）' END
  || CASE WHEN 初评 <> '极差' THEN ''
          WHEN 组极差数 > 0.2 * 组站数 AND 豁免数 = 0 THEN
            '；分组极差站'
            || ROUND(组极差数 * 100.0 / 组站数, 1) || '%>20%，但违规降级站点不豁免'
          WHEN 组极差数 > 0.2 * 组站数 AND 违规触发 = 1 THEN
            '；分组极差站' || ROUND(组极差数 * 100.0 / 组站数, 1)
            || '%>20%，因调级项触发降级，不做任何豁免（5.6(2)）'
          WHEN 组极差数 > 0.2 * 组站数 THEN
            '；分组极差站' || ROUND(组极差数 * 100.0 / 组站数, 1) || '%>20%，按三项得分强排：'
            || ROUND(三项得分, 2) || '分，豁免序号' || 豁免序号 || '/' || 组站数
            || '（豁免' || 豁免数 || '个，保留极差' || 极差保留数 || '个）'
          ELSE '；分组极差站' || ROUND(组极差数 * 100.0 / 组站数, 1)
            || '%<=20%，不做豁免（5.6(2)）' END
  || CASE WHEN 违规触发 = 1 THEN
       '；调级项：配送刷单量' || 刷单量 || '（' ||
       CASE WHEN 刷单量 >= 100 THEN '≥100降至极差' WHEN 刷单量 >= 50 THEN '50~99降1级' ELSE '未触发' END
       || '）、虚假补时单量' || 补时量 || '（' ||
       CASE WHEN 补时量 >= 200 THEN '≥200降至极差' WHEN 补时量 >= 100 THEN '100~199降1级' ELSE '未触发' END
       || '），' || CASE WHEN 直接极差 > 0 THEN '按表格降至极差：' ELSE '共降' || 降级数 || '级：' END
       || 初评 || '→' || 违规后评级
       ELSE '；调级项（配送刷单量' || 刷单量 || '、虚假补时单量' || 补时量 || '）未触发'
     END
FROM g_all;

-- -----------------------------------------------------------------------------
-- 奖惩 / 奖金包分配
-- -----------------------------------------------------------------------------
-- 5.5(1)(2)：低于安全线的极差站按总分降序强排，前 30% 单量覆盖的站点 0.05 元/单，后 70% 0.1 元/单；
--            边界站按"其落在前 30% 的单量是否达到一半"决定
CREATE TABLE p_poor AS
WITH x AS (
  SELECT 站点编号, 完成单量, 总分, 违规触发, 初评,
         SUM(完成单量) OVER (ORDER BY 总分 DESC, 站点编号
                             ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS 累计单量,
         SUM(完成单量) OVER ()                                                 AS 极差总单量
  FROM g_all WHERE 评级 = '极差'
)
SELECT x.*,
       ROUND(0.3 * 极差总单量, 2) AS 三成分界,
       -- 4.15/4.16：仅「已为极差站点」违规时才直接 -0.1 元/单；其余按 5.5(1) 的 30%/70% 单量划线
       CASE WHEN 初评 = '极差' AND 违规触发 = 1 THEN 0.1
            WHEN 累计单量 <= 0.3 * 极差总单量 THEN 0.05
            WHEN 累计单量 - 完成单量 >= 0.3 * 极差总单量 THEN 0.1
            WHEN 0.3 * 极差总单量 - (累计单量 - 完成单量) >= 0.5 * 完成单量 THEN 0.05
            ELSE 0.1 END AS 单价
FROM x;

-- 5.5 注②：新开业站点 15 天内（含 15 天）得分低于合格线不扣罚
CREATE TABLE p_fine AS
SELECT p.站点编号, p.完成单量, p.单价, p.违规触发, p.初评, p.三成分界, p.累计单量, p.极差总单量,
       g.新开业天数,
       CASE WHEN g.新开业天数 IS NOT NULL AND g.新开业天数 <= 15 THEN 0
            ELSE ROUND(p.完成单量 * p.单价, 2) END AS 扣罚
FROM p_poor p JOIN g_all g ON g.站点编号 = p.站点编号;

-- 5.3(2)：城市考核奖金包 = 基础奖励标准 0.3 元/单 × 东莞配送完成单量 + 极差站点扣罚 + 其他项(0)
-- 5.4：优秀/良好/合格 奖励倍数 3/2/1，奖金包按加权单量占比分配
CREATE TABLE p_pack AS
SELECT (SELECT ROUND(0.3 * SUM(完成单量), 2) FROM g_all)
       + (SELECT COALESCE(SUM(扣罚), 0) FROM p_fine)                        AS 奖金包,
       3 * (SELECT COALESCE(SUM(完成单量), 0) FROM g_all WHERE 评级 = '优秀')
     + 2 * (SELECT COALESCE(SUM(完成单量), 0) FROM g_all WHERE 评级 = '良好')
     + 1 * (SELECT COALESCE(SUM(完成单量), 0) FROM g_all WHERE 评级 = '合格') AS 加权单量;

CREATE TABLE payout (
  站点编号 TEXT,
  奖金     REAL,   -- 正数，元；没有 0
  扣罚     REAL,   -- 正数，元；没有 0
  说明     TEXT
);

INSERT INTO payout (站点编号, 奖金, 扣罚, 说明)
SELECT g.站点编号,
       CASE WHEN g.评级 = '极差' THEN 0
            ELSE ROUND(g.完成单量 * (CASE g.评级 WHEN '优秀' THEN 3 WHEN '良好' THEN 2 ELSE 1 END)
                       * pk.奖金包 / NULLIF(pk.加权单量, 0), 2) END,
       COALESCE(f.扣罚, 0),
       NULL
FROM g_all g
LEFT JOIN p_fine f ON f.站点编号 = g.站点编号
CROSS JOIN p_pack pk;

-- 说明文字
UPDATE payout SET 说明 = (
  SELECT CASE WHEN g.评级 = '极差' THEN
              '评级=极差，无奖金分配资格，按单扣款：'
              || CASE WHEN f.初评 = '极差' AND f.违规触发 = 1
                      THEN '已为极差站点且调级项触发→0.1元/单'
                      WHEN f.单价 = 0.05 THEN '极差强排前30%单量覆盖→0.05元/单'
                      ELSE '极差强排后70%单量覆盖→0.1元/单' END
              || '；完成单量' || g.完成单量 || '×单价' || f.单价
              || CASE WHEN f.新开业天数 IS NOT NULL AND f.新开业天数 <= 15
                      THEN '；新开站' || f.新开业天数 || '天(<=15天)，低于合格线不扣罚（5.5注②）'
                      ELSE '' END
         ELSE
              '评级=' || g.评级 || '，奖励倍数'
              || (CASE g.评级 WHEN '优秀' THEN 3 WHEN '良好' THEN 2 ELSE 1 END)
              || '；城市奖金包=' || ROUND(pk.奖金包, 2) || '元（基础0.3元/单×完成单量'
              || (SELECT SUM(完成单量) FROM g_all) || '＋极差扣罚'
              || ROUND((SELECT COALESCE(SUM(扣罚), 0) FROM p_fine), 2)
              || '）；加权单量分母=' || pk.加权单量
              || '，单价=' || ROUND((CASE g.评级 WHEN '优秀' THEN 3 WHEN '良好' THEN 2 ELSE 1 END)
                                   * pk.奖金包 / NULLIF(pk.加权单量, 0), 6) || '元/单'
              || '；完成单量' || g.完成单量 || '×' || ROUND((CASE g.评级 WHEN '优秀' THEN 3
                     WHEN '良好' THEN 2 ELSE 1 END) * pk.奖金包 / NULLIF(pk.加权单量, 0), 6)
              || '=奖金' || payout.奖金 || '元'
         END
  FROM g_all g
  LEFT JOIN p_fine f ON f.站点编号 = g.站点编号
  CROSS JOIN p_pack pk
  WHERE g.站点编号 = payout.站点编号
);

DROP TABLE IF EXISTS g_tw;
DROP TABLE IF EXISTS g_base;
DROP TABLE IF EXISTS g_rank;
DROP TABLE IF EXISTS g_vio;
DROP TABLE IF EXISTS g_res;
DROP TABLE IF EXISTS g_cand;
DROP TABLE IF EXISTS g_all;
DROP TABLE IF EXISTS p_poor;
DROP TABLE IF EXISTS p_fine;
DROP TABLE IF EXISTS p_pack;