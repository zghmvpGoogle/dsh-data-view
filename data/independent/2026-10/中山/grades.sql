-- ============================================================================
-- 合成数据 · 中山 · 2026-10 站点考核独立复算 · 第二步：评级与奖惩
-- 依据：scheme.txt「5、激励规则」（5.1 划线、5.2 评级、5.3 奖惩、5.4 分配、
--       5.5 扣款、5.6 补充规则）与「4.15/4.16 调级项」
-- 前置：recompute.sql（item_scores、totals）
-- 产出：grades（评级）、payout（奖金/扣罚）；中间表 grade_* / p_* 便于核对
-- ============================================================================

DROP TABLE IF EXISTS grade_base;
DROP TABLE IF EXISTS grade_step1;
DROP TABLE IF EXISTS grade_rank;
DROP TABLE IF EXISTS grade_group;
DROP TABLE IF EXISTS grade_exempt;
DROP TABLE IF EXISTS grade_stage;
DROP TABLE IF EXISTS grades;
DROP TABLE IF EXISTS p_fine;
DROP TABLE IF EXISTS p_pool;
DROP TABLE IF EXISTS payout;

-- ---------------------------------------------------------------------------
-- 1. 站点总分 + 难度对应目标线/安全线（5.5(4)）+ 补分规则用的三项得分
-- ---------------------------------------------------------------------------
CREATE TABLE grade_base AS
SELECT
  t."站点编号"                                        AS "站点编号",
  s."站点难度"                                        AS "站点难度",
  s."排名区域"                                        AS "排名区域",
  s."新老城"                                          AS "新老城",
  s."配送完成单量" * 1.0                              AS "单量",
  t."权重项得分"                                      AS "权重项得分",
  t."调分合计"                                        AS "调分合计",
  t."总分"                                            AS "总分",
  CASE s."站点难度" WHEN 'A' THEN 102.0 WHEN 'B' THEN 100.0
                    WHEN 'C' THEN 95.0  WHEN 'D' THEN 88.0 END AS "目标线",
  CASE s."站点难度" WHEN 'A' THEN 88.0  WHEN 'B' THEN 85.0
                    WHEN 'C' THEN 82.0  WHEN 'D' THEN 80.0 END AS "安全线",
  -- 5.6(1) 强排用的三项得分：配送准时率 + 复合严重超时率 + 配送主做功客诉率
  COALESCE((SELECT SUM(i."得分") FROM item_scores i
             WHERE i."站点编号" = t."站点编号"
               AND i."考核项" IN ('配送准时率', '复合严重超时率', '配送主做功客诉率(进线口径)')), 0)
                                                     AS "三项得分",
  s."配送刷单量"                                      AS "配送刷单量",
  s."虚假补时单量"                                    AS "虚假补时单量"
FROM totals t
JOIN stations s ON s."站点编号" = t."站点编号";

-- ---------------------------------------------------------------------------
-- 2. 按目标线/安全线初判（5.2）
-- ---------------------------------------------------------------------------
CREATE TABLE grade_step1 AS
SELECT b.*,
       CASE WHEN b."总分" >= b."目标线" THEN '优秀'
            WHEN b."总分" >= b."安全线" THEN '候选'
            ELSE '极差' END                            AS "初判"
FROM grade_base b;

-- ---------------------------------------------------------------------------
-- 3. 候选站点在所属排名区域（城市-难度分组）内强排（5.2(3)）
--    强排位置 = (排在前面的单量 + 含本站的单量)/2 / 区域内候选站点单量之和
--    位置 <= 40% 为良好，其余合格
-- ---------------------------------------------------------------------------
CREATE TABLE grade_rank AS
WITH r AS (
  SELECT "站点编号", "排名区域", "单量", "总分", "初判",
         SUM("单量") OVER (PARTITION BY "排名区域", "初判"
                           ORDER BY "总分" DESC, "单量" DESC, "站点编号"
                           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS "累计单量",
         SUM("单量") OVER (PARTITION BY "排名区域", "初判")                   AS "区域单量"
  FROM grade_step1
  WHERE "初判" = '候选'
)
SELECT "站点编号", "排名区域", "单量", "总分", "累计单量", "区域单量",
       ("累计单量" * 2.0 - "单量") / 2.0 / "区域单量" AS "强排位置"
FROM r;

-- ---------------------------------------------------------------------------
-- 4. 5.6(1)：区域内极差站占比 > 20% 时，低于安全线的站点用三项得分强排，
--    按区域内总站数 20% 划线，多出的极差站（前 N 名）豁免为合格
-- ---------------------------------------------------------------------------
CREATE TABLE grade_group AS
SELECT "排名区域",
       COUNT(*)                                   AS "区域总站数",
       SUM(CASE WHEN "初判" = '极差' THEN 1 ELSE 0 END) AS "极差站数",
       MAX(0, SUM(CASE WHEN "初判" = '极差' THEN 1 ELSE 0 END)
              - CAST(COUNT(*) * 0.2 AS INTEGER))   AS "豁免站数",
       ROUND(1.0 * SUM(CASE WHEN "初判" = '极差' THEN 1 ELSE 0 END) / COUNT(*), 4) AS "极差占比"
FROM grade_step1
GROUP BY "排名区域";

CREATE TABLE grade_exempt AS
WITH w AS (
  SELECT g."站点编号", g."排名区域", g."单量", g."总分", g."三项得分",
         ROW_NUMBER() OVER (PARTITION BY g."排名区域"
                            ORDER BY g."三项得分" DESC, g."单量" DESC, g."站点编号") AS "名次",
         gg."极差站数", gg."豁免站数", gg."极差占比", gg."区域总站数"
  FROM grade_step1 g
  JOIN grade_group gg ON gg."排名区域" = g."排名区域"
  WHERE g."初判" = '极差'
    -- 5.6(2) 特殊说明：因违规虚假降级的站点不做任何豁免，因此不进入豁免强排名次
    AND NOT (g."配送刷单量" >= 50 OR g."虚假补时单量" >= 100)
)
SELECT "站点编号", "排名区域", "单量", "总分", "三项得分", "名次",
       "极差站数", "豁免站数", "极差占比", "区域总站数",
       CASE WHEN "名次" <= "豁免站数" THEN 1 ELSE 0 END AS "豁免标志"
FROM w;

-- ---------------------------------------------------------------------------
-- 5. 合并初判 + 强排 + 豁免，并叠加调级项降级（4.15 / 4.16）
--    等级序列：优秀(3) > 良好(2) > 合格(1) > 极差(0)，降 1 级即右移一位；
--    50<=配送刷单量<100 / 100<=虚假补时单量<200 → 降 1 级；
--    配送刷单量>=100 / 虚假补时单量>=200 → 降至极差（连续触发时累计降级）
-- ---------------------------------------------------------------------------
CREATE TABLE grade_stage AS
SELECT
  s."站点编号",
  s."总分",
  s."难度线描述"                                          AS "划线",
  s."评级初",
  s."评级由来",
  s."配送刷单量",
  s."虚假补时单量",
  CASE
    WHEN s."配送刷单量" >= 100 OR s."虚假补时单量" >= 200 THEN 0
    ELSE MAX(0,
         CASE s."评级初" WHEN '优秀' THEN 3 WHEN '良好' THEN 2 WHEN '合格' THEN 1 ELSE 0 END
         - (CASE WHEN s."配送刷单量" >= 50 THEN 1 ELSE 0 END)
         - (CASE WHEN s."虚假补时单量" >= 100 THEN 1 ELSE 0 END))
  END                                                     AS "等级序",
  (CASE WHEN s."配送刷单量" >= 50 THEN 1 ELSE 0 END)
  + (CASE WHEN s."虚假补时单量" >= 100 THEN 1 ELSE 0 END)  AS "调级降级步数"
FROM (
  SELECT b."站点编号", b."总分", b."初判", b."配送刷单量", b."虚假补时单量",
         '难度' || b."站点难度" || '（目标线' || CAST(b."目标线" AS INTEGER)
           || '/安全线' || CAST(b."安全线" AS INTEGER) || '）' AS "难度线描述",
         CASE WHEN b."初判" = '优秀' THEN '优秀'
              WHEN b."初判" = '极差' AND COALESCE(e."豁免标志", 0) = 1 THEN '合格'
              WHEN b."初判" = '极差' THEN '极差'
              WHEN r."强排位置" <= 0.40 THEN '良好'
              ELSE '合格' END                             AS "评级初",
         CASE WHEN b."初判" = '优秀' THEN '总分达到目标线，评级优秀'
              WHEN b."初判" = '候选' AND r."强排位置" <= 0.40
                THEN '总分达安全线未达目标线，区域强排位置' || ROUND(r."强排位置", 4)
                     || '<=40%，评级良好'
              WHEN b."初判" = '候选'
                THEN '总分达安全线未达目标线，区域强排位置' || ROUND(r."强排位置", 4)
                     || '>40%，评级合格'
              WHEN b."初判" = '极差' AND COALESCE(e."豁免标志", 0) = 1
                THEN '低于安全线；区域内极差占比' || ROUND(e."极差占比" * 100, 2)
                     || '%>20%，三项得分强排第' || e."名次" || '名（豁免' || e."豁免站数"
                     || '站内），豁免评级合格'
              WHEN b."初判" = '极差' AND (b."配送刷单量" >= 50 OR b."虚假补时单量" >= 100)
                THEN '低于安全线；触发调级项违规降级，按5.6(2)特殊说明不做任何豁免'
              WHEN b."初判" = '极差'
                THEN '低于安全线；区域内极差占比'
                     || ROUND(COALESCE(e."极差占比", 0) * 100, 2) || '%，'
                     || CASE WHEN COALESCE(e."极差占比", 0) > 0.2
                             THEN '三项得分强排第' || COALESCE(e."名次", 0) || '名，未获豁免'
                             ELSE '未触发5.6(1)强排' END
              ELSE '' END                                 AS "评级由来"
  FROM grade_step1 b
  LEFT JOIN grade_rank   r ON r."站点编号" = b."站点编号"
  LEFT JOIN grade_exempt e ON e."站点编号" = b."站点编号"
) s;

-- ---------------------------------------------------------------------------
-- 6. grades：最终评级（等级名用方案名称）
-- ---------------------------------------------------------------------------
CREATE TABLE grades AS
SELECT "站点编号",
       CASE "等级序" WHEN 3 THEN '优秀' WHEN 2 THEN '良好' WHEN 1 THEN '合格' ELSE '极差' END AS "评级",
       '总分' || ROUND("总分", 2) || '，' || "划线" || '；' || "评级由来"
         || CASE WHEN "配送刷单量" >= 50 OR "虚假补时单量" >= 100
                 THEN '；调级项触发：配送刷单量=' || CAST("配送刷单量" AS INTEGER)
                      || '、虚假补时单量=' || CAST("虚假补时单量" AS INTEGER)
                      || '，累计降级' || CAST("调级降级步数" AS INTEGER) || '级'
                      || CASE WHEN "配送刷单量" >= 100 OR "虚假补时单量" >= 200
                              THEN '（含降至极差）' ELSE '' END
                 ELSE '；调级项未触发' END
         || '；最终评级' || CASE "等级序" WHEN 3 THEN '优秀' WHEN 2 THEN '良好'
                                         WHEN 1 THEN '合格' ELSE '极差' END AS "说明"
FROM grade_stage
ORDER BY "站点编号";

-- ---------------------------------------------------------------------------
-- 7. 极差站扣罚（5.5(1)(2)）：城市内低于安全线的站点强排，前 30% 单量 0.05 元/单，
--    后 70% 单量 0.1 元/单；站点单量一半及以上落在前 30% 时全部按 0.05 元/单
--    （即强排位置 <= 30% 取 0.05 元/单，否则 0.1 元/单）
-- ---------------------------------------------------------------------------
CREATE TABLE p_fine AS
WITH f AS (
  SELECT b."站点编号", g."评级", b."总分", b."单量",
         SUM(b."单量") OVER (ORDER BY b."总分" DESC, b."单量" DESC, b."站点编号"
                             ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS "累计单量",
         SUM(b."单量") OVER ()                                              AS "极差单量合计"
  FROM grade_base b
  JOIN grades g ON g."站点编号" = b."站点编号"
  WHERE g."评级" = '极差'
)
SELECT "站点编号", "评级", "总分", "单量",
       COALESCE(("累计单量" * 2.0 - "单量") / 2.0 / NULLIF("极差单量合计", 0), 0) AS "强排位置",
       CASE WHEN COALESCE(("累计单量" * 2.0 - "单量") / 2.0 / NULLIF("极差单量合计", 0), 0) 
                 <= 0.30 THEN 0.05 ELSE 0.10 END        AS "扣罚单价",
       CASE WHEN COALESCE(("累计单量" * 2.0 - "单量") / 2.0 / NULLIF("极差单量合计", 0), 0)
                 <= 0.30
            THEN "单量" * 0.05 ELSE "单量" * 0.10 END    AS "扣罚"
FROM f;

-- ---------------------------------------------------------------------------
-- 8. 当月奖金包（5.3(2)）：0.3 元/单 × 城市配送完成单量 + 极差站扣罚 + 其他项(0)
--    （数据只有配送完成单量一列，视为已剔除异常订单、大网订单的净单量）
-- ---------------------------------------------------------------------------
CREATE TABLE p_pool AS
SELECT (SELECT SUM("单量") FROM grade_base)                 AS "城市单量",
       ROUND(0.3 * (SELECT SUM("单量") FROM grade_base)
             + COALESCE((SELECT SUM("扣罚") FROM p_fine), 0), 4) AS "奖金包",
       ROUND(0.3 * (SELECT SUM("单量") FROM grade_base), 4)       AS "基础奖励部分",
       ROUND(COALESCE((SELECT SUM("扣罚") FROM p_fine), 0), 4)    AS "极差扣罚部分",
       0.0                                                  AS "其他项";

-- ---------------------------------------------------------------------------
-- 9. payout（5.4）：奖金包在优秀/良好/合格站点按 单量×倍数(3/2/1) 分配；
--    站点奖金 = 倍数 × 奖金包 × 站点单量 / (3×优秀单量 + 2×良好单量 + 1×合格单量)
--    奖励标准 = 倍数 × 奖金包 / 加权单量之和
-- ---------------------------------------------------------------------------
CREATE TABLE payout AS
WITH w AS (
  SELECT SUM(CASE g."评级" WHEN '优秀' THEN 3.0 * b."单量"
                           WHEN '良好' THEN 2.0 * b."单量"
                           WHEN '合格' THEN 1.0 * b."单量" ELSE 0.0 END) AS "加权单量",
         SUM(CASE g."评级" WHEN '优秀' THEN b."单量" ELSE 0.0 END)  AS "优秀单量",
         SUM(CASE g."评级" WHEN '良好' THEN b."单量" ELSE 0.0 END)  AS "良好单量",
         SUM(CASE g."评级" WHEN '合格' THEN b."单量" ELSE 0.0 END)  AS "合格单量"
  FROM grade_base b
  JOIN grades g ON g."站点编号" = b."站点编号"
)
SELECT
  b."站点编号",
  ROUND(CASE g."评级"
          WHEN '优秀' THEN 3.0 * p."奖金包" * b."单量" / NULLIF(w."加权单量", 0)
          WHEN '良好' THEN 2.0 * p."奖金包" * b."单量" / NULLIF(w."加权单量", 0)
          WHEN '合格' THEN 1.0 * p."奖金包" * b."单量" / NULLIF(w."加权单量", 0)
          ELSE 0.0 END, 2)                                        AS "奖金",
  ROUND(COALESCE(f."扣罚", 0), 2)                                 AS "扣罚",
  '评级' || g."评级" || '，单量' || CAST(b."单量" AS INTEGER)
    || CASE WHEN g."评级" = '极差'
            THEN '；无奖金包分配资格；极差站强排位置' || ROUND(f."强排位置", 4)
                 || '，按' || ROUND(f."扣罚单价", 2) || '元/单扣罚'
            ELSE '；奖励倍数' || CASE g."评级" WHEN '优秀' THEN '3' WHEN '良好' THEN '2' ELSE '1' END
                 || '，城市奖金包' || ROUND(p."奖金包", 2) || '元，加权单量'
                 || ROUND(w."加权单量", 0) || '，奖励标准'
                 || ROUND(CASE g."评级" WHEN '优秀' THEN 3.0 WHEN '良好' THEN 2.0 ELSE 1.0 END
                          * p."奖金包" / NULLIF(w."加权单量", 0), 2) || '元/单'
       END                                                        AS "说明"
FROM grade_base b
JOIN grades g ON g."站点编号" = b."站点编号"
CROSS JOIN p_pool p
CROSS JOIN w
LEFT JOIN p_fine f ON f."站点编号" = b."站点编号"
ORDER BY b."站点编号";