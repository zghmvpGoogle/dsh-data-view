-- ============================================================================
-- 合成数据 · 中山 · 2026-10 站点考核独立复算 · 第一步：考核项得分与总分
-- 依据：scheme.txt「七、考核内容」（考核指标表、3.x 计分规则、4.x 指标解释、
--       调分项、调级项）
-- 产出：calc_base（中间度量）、item_scores（每站每考核项）、totals（总分）
-- 说明逐条见 notes.md，SQL 按 notes.md 中的理解计算。
-- ============================================================================

DROP TABLE IF EXISTS calc_base;
DROP TABLE IF EXISTS item_scores;
DROP TABLE IF EXISTS totals;

-- ---------------------------------------------------------------------------
-- 中间度量表：达成值、分档门限（方案里的 X/Y/Z、a/b/c/d）
-- ---------------------------------------------------------------------------
CREATE TABLE calc_base AS
WITH "day_cancel" AS (
  -- 4.9(3)：按日维度考核，日配送原因取消订单占比 > 目标值时当天扣 2 分
  SELECT "站点编号",
         SUM(CASE WHEN "推配送订单" > 0
                   AND CAST("配送原因取消订单" AS REAL) / "推配送订单" > 0.001
                  THEN 1 ELSE 0 END) AS "取消超目标天数"
  FROM days
  GROUP BY "站点编号"
),
"s" AS (
  SELECT * FROM stations
)
SELECT
  s."站点编号"                                        AS "站点编号",
  s."站点名称"                                        AS "站点名称",
  s."站点难度"                                        AS "站点难度",
  s."新老城"                                          AS "新老城",
  s."站点类型"                                        AS "站点类型",
  s."排名区域"                                        AS "排名区域",
  s."配送完成单量" * 1.0                              AS "单量",
  s."推配送订单" * 1.0                                AS "推配送订单",
  s."预估单量" * 1.0                                  AS "预估单量",
  -- 4.10(3)②：订单达成率 = 实际推配订单 / 预测订单量
  s."推配送订单" * 1.0 / s."预估单量"                 AS "订单达成率",
  CASE WHEN s."推配送订单" * 1.0 / s."预估单量" <= 0.80
       THEN 1 ELSE 0 END                             AS "产能按达标标志",

  -- 4.3 2.1km 以内单均配送时长（负向）
  s."2.1km以内订单的单均配送时长" * 1.0              AS "v_21km",
  s."下发目标·2.1km以内单均配送时长·X" * 1.0         AS "t_21km",

  -- 4.2 复合严重超时率（负向）：(>=8分-30分*1 + >=30分-60分*3 + >=60分*10)/推配送订单
  (s."配送超时8至30分钟订单" * 1.0
   + s."配送超时30至60分钟订单" * 3.0
   + s."配送超时60分钟及以上订单" * 10.0) / s."推配送订单"   AS "v_serious",

  -- 4.1 配送准时率（正向）：(推配送订单 - 配送超时单量 - 未计入超时的虚假单量)/推配送订单
  (s."推配送订单" - s."配送超时单量" - s."未计入超时的虚假单量") * 1.0
    / s."推配送订单"                                 AS "v_on_time",

  -- 4.10 排班产能满足率（正向）：有效排班骑手数 / 需求人数
  -- 需求人数 = 需求单量 / 站点安全人效，需求单量 = min(推配送单量, 预估单量*1.05)
  MIN(s."推配送订单" * 1.0, s."预估单量" * 1.05)
    / s."站点安全人效"                               AS "需求人数",
  s."有效排班骑手数" * 1.0
    / (MIN(s."推配送订单" * 1.0, s."预估单量" * 1.05) / s."站点安全人效")  AS "v_capacity",

  -- 4.11 排班出勤准确率（正向）
  s."有排班且考勤正常骑手数" * 1.0 / s."有排班骑手数"  AS "v_attend",

  -- 4.6 A 类骑手完单占比（正向，只有目标值 A 一条线）
  s."整月A类骑手完成单量" * 1.0 / s."整月站点总完单"   AS "v_aratio",
  s."下发目标·A类骑手完单占比·A" * 1.0               AS "t_aratio",

  -- 4.7 A 类骑手人效（正向）：A 类骑手完成单量 / A 类骑手出勤人天
  s."整月A类骑手完成单量" * 1.0 / s."A类骑手出勤人天" AS "v_aeff",
  s."下发目标·A类骑手人效·X" * 1.0                   AS "t_aeff",

  -- 4.4 配送主做功客诉率（负向）：配送主做功工单量 / 推配单量
  s."配送主做功工单量" * 1.0 / s."推配送订单"        AS "v_complaint",
  s."下发目标·配送主做功客诉率(进线口径)·X" * 1.0    AS "t_comp_x",
  s."下发目标·配送主做功客诉率(进线口径)·Y" * 1.0    AS "t_comp_y",
  s."下发目标·配送主做功客诉率(进线口径)·Z" * 1.0    AS "t_comp_z",

  -- 4.5 虚假点送达（负向）：虚假点送达单量 / 配送完成单量
  s."虚假点送达单量" * 1.0 / s."配送完成单量"        AS "v_fake",

  -- 4.13 全距离段单均配送时长（调分项）
  s."全距离段订单的单均配送时长" * 1.0               AS "v_full",
  s."下发目标·全距离段单均配送时长·X" * 1.0          AS "t_full",

  -- 4.12 骑手行为异常率（调分项，负向）：行为类客诉单量 / 推配送订单量
  s."行为类客诉单量" * 1.0 / s."推配送订单"          AS "v_behavior",

  -- 4.9 配送原因取消订单占比（调分项）：日维度扣分
  COALESCE(dc."取消超目标天数", 0)                    AS "取消超目标天数",

  -- 4.8 安全管理四项：本月率 / 上月率 / 改善值
  s."闯红灯通过路口次数" * 1.0 / s."通过有灯路口次数"                       AS "r_red",
  s."上月·闯红灯通过路口次数" * 1.0 / s."上月·通过有灯路口次数"             AS "r_red_p",
  (s."上月·闯红灯通过路口次数" * 1.0 / s."上月·通过有灯路口次数"
   - s."闯红灯通过路口次数" * 1.0 / s."通过有灯路口次数")
    / (s."上月·闯红灯通过路口次数" * 1.0 / s."上月·通过有灯路口次数")        AS "impr_red",
  s."逆行距离" * 1.0 / s."行驶距离"                                         AS "r_rev",
  s."上月·逆行距离" * 1.0 / s."上月·行驶距离"                               AS "r_rev_p",
  (s."上月·逆行距离" * 1.0 / s."上月·行驶距离"
   - s."逆行距离" * 1.0 / s."行驶距离")
    / (s."上月·逆行距离" * 1.0 / s."上月·行驶距离")                         AS "impr_rev",
  s."路口超速次数" * 1.0 / s."通过路口次数"                                 AS "r_spd",
  s."上月·路口超速次数" * 1.0 / s."上月·通过路口次数"                       AS "r_spd_p",
  (s."上月·路口超速次数" * 1.0 / s."上月·通过路口次数"
   - s."路口超速次数" * 1.0 / s."通过路口次数")
    / (s."上月·路口超速次数" * 1.0 / s."上月·通过路口次数")                  AS "impr_spd",
  s."护航戴盔合格骑手数" * 1.0 / s."护航采集骑手数"                         AS "r_hel",
  s."上月·护航戴盔合格骑手数" * 1.0 / s."上月·护航采集骑手数"               AS "r_hel_p",
  (s."护航戴盔合格骑手数" * 1.0 / s."护航采集骑手数"
   - s."上月·护航戴盔合格骑手数" * 1.0 / s."上月·护航采集骑手数")
    / (s."上月·护航戴盔合格骑手数" * 1.0 / s."上月·护航采集骑手数")          AS "impr_hel",

  -- 4.14 筹建站员工地推试点 / 4.17 薪资工单无效关单次数
  s."路区拉新人数" * 1.0                              AS "v_newpeople",
  s."蓄客新客下单量" * 1.0                            AS "v_reserve",
  s."薪资工单无效关单次数"                            AS "v_pay_ticket",

  -- 4.15 / 4.16 调级项（不单独打分）
  s."配送刷单量"                                      AS "v_brush",
  s."虚假补时单量"                                    AS "v_fake_time"
FROM "s"
LEFT JOIN "day_cancel" dc ON dc."站点编号" = s."站点编号";

-- ---------------------------------------------------------------------------
-- 4.8 安全管理：四项各 ±1.25 分，合计 [-5, 5]
--   达成挑战值 +1.25；改善值达 10% +1.25；达门槛值/目标值 0；
--   改善值达 5% 0；未达门槛且改善 < 5% -1.25
-- ---------------------------------------------------------------------------
ALTER TABLE calc_base ADD COLUMN "safety_red" REAL;
ALTER TABLE calc_base ADD COLUMN "safety_rev" REAL;
ALTER TABLE calc_base ADD COLUMN "safety_spd" REAL;
ALTER TABLE calc_base ADD COLUMN "safety_hel" REAL;

UPDATE calc_base SET
  "safety_red" = CASE
    WHEN "r_red" <= 0.19 THEN 1.25
    WHEN "impr_red" >= 0.10 THEN 1.25
    WHEN "r_red" <= 0.29 THEN 0.0
    WHEN "impr_red" >= 0.05 THEN 0.0
    ELSE -1.25 END,
  "safety_rev" = CASE
    WHEN "r_rev" <= 0.032 THEN 1.25
    WHEN "impr_rev" >= 0.10 THEN 1.25
    WHEN "r_rev" <= 0.048 THEN 0.0
    WHEN "impr_rev" >= 0.05 THEN 0.0
    ELSE -1.25 END,
  "safety_spd" = CASE
    WHEN "r_spd" <= 0.032 THEN 1.25
    WHEN "impr_spd" >= 0.10 THEN 1.25
    WHEN "r_spd" <= 0.048 THEN 0.0
    WHEN "impr_spd" >= 0.05 THEN 0.0
    ELSE -1.25 END,
  "safety_hel" = CASE
    WHEN "r_hel" >= 0.90 THEN 1.25
    WHEN "impr_hel" >= 0.10 THEN 1.25
    WHEN "r_hel" >= 0.75 THEN 0.0
    WHEN "impr_hel" >= 0.05 THEN 0.0
    ELSE -1.25 END;

-- ---------------------------------------------------------------------------
-- 考核项得分：17 项（9 权重项 + 6 调分项 + 2 调级项）
-- 计分规则：正向 3.1 / 负向 3.2 分段线性，所有门限取方案原文数值
-- ---------------------------------------------------------------------------
CREATE TABLE item_scores AS
-- 1. 2.1km 以内单均配送时长（权重项 10）：负向，0分=目标*1.15，80分=目标*1.05，100分=目标
SELECT "站点编号", '2.1km 以内单均配送时长' AS "考核项", '权重项' AS "类别",
       "v_21km" AS "达成值",
       CASE WHEN "v_21km" >= "t_21km" * 1.15 THEN 0.0
            WHEN "v_21km" >= "t_21km" * 1.05
              THEN 80.0 * ("t_21km" * 1.15 - "v_21km") / ("t_21km" * 0.10)
            WHEN "v_21km" > "t_21km"
              THEN 80.0 + 20.0 * ("t_21km" * 1.05 - "v_21km") / ("t_21km" * 0.05)
            ELSE 100.0 END AS "得分",
       '负向线性插值：0分档=目标*1.15，80分档=目标*1.05，100分档=目标（4.3(3)）' AS "说明"
FROM calc_base

UNION ALL
-- 2. 复合严重超时率（权重项 10）：负向，0分=1.80%，100分=0.95%（方案未给80分档，单段线性）
SELECT "站点编号", '复合严重超时率', '权重项',
       "v_serious",
       CASE WHEN "v_serious" >= 0.018 THEN 0.0
            WHEN "v_serious" > 0.0095
              THEN 100.0 * (0.018 - "v_serious") / (0.018 - 0.0095)
            ELSE 100.0 END,
       '负向：0分档=1.80%，100分档=0.95%；方案未下发80分档目标值，按门槛-卓越单段线性（notes.md 第1条）'
FROM calc_base

UNION ALL
-- 3. 配送准时率（权重项 10）：正向，X=88.0%，Y=94.00%，Z=96.04%
SELECT "站点编号", '配送准时率', '权重项',
       "v_on_time",
       CASE WHEN "v_on_time" >= 0.9604 THEN 100.0
            WHEN "v_on_time" >= 0.94
              THEN 80.0 + 20.0 * ("v_on_time" - 0.94) / (0.9604 - 0.94)
            WHEN "v_on_time" > 0.88
              THEN 80.0 * ("v_on_time" - 0.88) / (0.94 - 0.88)
            ELSE 0.0 END,
       '正向分段线性：0分=88.0%，80分=94.00%，100分=96.04%；分子=(推配送订单-配送超时单量-未计入超时的虚假单量)'
FROM calc_base

UNION ALL
-- 4. 排班产能满足率（权重项 10）：正向，老城 90/100/105%，新城 95/105/110%
SELECT "站点编号", '排班产能满足率', '权重项',
       "v_capacity",
       CASE WHEN "产能按达标标志" = 1 THEN 80.0
            WHEN "v_capacity" <= CASE WHEN "新老城" = '新城' THEN 0.95 ELSE 0.90 END THEN 0.0
            WHEN "v_capacity" <= CASE WHEN "新老城" = '新城' THEN 1.05 ELSE 1.00 END
              THEN 80.0 * ("v_capacity" - CASE WHEN "新老城" = '新城' THEN 0.95 ELSE 0.90 END)
                        / (CASE WHEN "新老城" = '新城' THEN 1.05 ELSE 1.00 END
                           - CASE WHEN "新老城" = '新城' THEN 0.95 ELSE 0.90 END)
            WHEN "v_capacity" <= CASE WHEN "新老城" = '新城' THEN 1.10 ELSE 1.05 END
              THEN 80.0 + 20.0 * ("v_capacity" - CASE WHEN "新老城" = '新城' THEN 1.05 ELSE 1.00 END)
                               / (CASE WHEN "新老城" = '新城' THEN 1.10 ELSE 1.05 END
                                  - CASE WHEN "新老城" = '新城' THEN 1.05 ELSE 1.00 END)
            ELSE 100.0 END,
       '正向：达成值=有效排班骑手数/(min(推配送单量,预估单量*1.05)/站点安全人效)；老城 90/100/105%，新城 95/105/110%；订单达成率<=80%按达标(80分)计（notes.md 第7条）'
FROM calc_base

UNION ALL
-- 5. 排班出勤准确率（权重项 10）：正向，四档，最高 120 分
SELECT "站点编号", '排班出勤准确率', '权重项',
       "v_attend",
       CASE WHEN "v_attend" <= CASE WHEN "新老城" = '新城' THEN 0.85 ELSE 0.90 END THEN 0.0
            WHEN "v_attend" <= CASE WHEN "新老城" = '新城' THEN 0.88 ELSE 0.93 END
              THEN 80.0 * ("v_attend" - CASE WHEN "新老城" = '新城' THEN 0.85 ELSE 0.90 END)
                        / (CASE WHEN "新老城" = '新城' THEN 0.88 ELSE 0.93 END
                           - CASE WHEN "新老城" = '新城' THEN 0.85 ELSE 0.90 END)
            WHEN "v_attend" <= CASE WHEN "新老城" = '新城' THEN 0.90 ELSE 0.95 END
              THEN 80.0 + 20.0 * ("v_attend" - CASE WHEN "新老城" = '新城' THEN 0.88 ELSE 0.93 END)
                               / (CASE WHEN "新老城" = '新城' THEN 0.90 ELSE 0.95 END
                                  - CASE WHEN "新老城" = '新城' THEN 0.88 ELSE 0.93 END)
            WHEN "v_attend" <= CASE WHEN "新老城" = '新城' THEN 0.93 ELSE 0.97 END
              THEN 100.0 + 20.0 * ("v_attend" - CASE WHEN "新老城" = '新城' THEN 0.90 ELSE 0.95 END)
                                / (CASE WHEN "新老城" = '新城' THEN 0.93 ELSE 0.97 END
                                   - CASE WHEN "新老城" = '新城' THEN 0.90 ELSE 0.95 END)
            ELSE 120.0 END,
       '正向四档：老城 90/93/95/97%，新城 85/88/90/93%（0/80/100/120分档）；达成值=有排班且考勤正常骑手数/有排班骑手数'
FROM calc_base

UNION ALL
-- 6. A 类骑手完单占比（权重项 10）：达成率*100，达成值>=A 记 100
SELECT "站点编号", 'A 类骑手完单占比', '权重项',
       "v_aratio",
       CASE WHEN "v_aratio" >= "t_aratio" THEN 100.0
            WHEN "v_aratio" <= 0 THEN 0.0
            ELSE 100.0 * "v_aratio" / "t_aratio" END,
       '正向：达成值=整月A类骑手完成单量/整月站点总完单；下发目标 A，X>=A 得100，X<A 得达成率*100（4.6(2)）'
FROM calc_base

UNION ALL
-- 7. A 类骑手人效（权重项 10）：a=X*0.96，b=X*0.98，c=X
SELECT "站点编号", 'A 类骑手人效', '权重项',
       "v_aeff",
       CASE WHEN "v_aeff" <= "t_aeff" * 0.96 THEN 0.0
            WHEN "v_aeff" <= "t_aeff" * 0.98
              THEN 80.0 * ("v_aeff" - "t_aeff" * 0.96) / ("t_aeff" * 0.02)
            WHEN "v_aeff" <= "t_aeff"
              THEN 80.0 + 20.0 * ("v_aeff" - "t_aeff" * 0.98) / ("t_aeff" * 0.02)
            ELSE 100.0 END,
       '正向三档：0分=X*0.96，80分=X*0.98，100分=X（X=灯塔下发目标）；达成值=整月A类骑手完成单量/A类骑手出勤人天'
FROM calc_base

UNION ALL
-- 8. 配送主做功客诉率(进线口径)（权重项 20）：负向，X/Y/Z 由灯塔下发
SELECT "站点编号", '配送主做功客诉率(进线口径)', '权重项',
       "v_complaint",
       CASE WHEN "v_complaint" >= "t_comp_x" THEN 0.0
            WHEN "v_complaint" >= "t_comp_y"
              THEN 80.0 * ("t_comp_x" - "v_complaint") / ("t_comp_x" - "t_comp_y")
            WHEN "v_complaint" > "t_comp_z"
              THEN 80.0 + 20.0 * ("t_comp_y" - "v_complaint") / ("t_comp_y" - "t_comp_z")
            ELSE 100.0 END,
       '负向分段线性：0分=下发X（门槛），80分=下发Y（目标），100分=下发Z（卓越）；达成值=配送主做功工单量/推配送订单'
FROM calc_base

UNION ALL
-- 9. 虚假点送达（权重项 10）：负向，0.24% / 0.20% / 0.16%
SELECT "站点编号", '虚假点送达', '权重项',
       "v_fake",
       CASE WHEN "v_fake" >= 0.0024 THEN 0.0
            WHEN "v_fake" >= 0.0020
              THEN 80.0 * (0.0024 - "v_fake") / (0.0024 - 0.0020)
            WHEN "v_fake" > 0.0016
              THEN 80.0 + 20.0 * (0.0020 - "v_fake") / (0.0020 - 0.0016)
            ELSE 100.0 END,
       '负向分段线性：0分=0.24%，80分=0.20%，100分=0.16%；达成值=虚假点送达单量/配送完成单量'
FROM calc_base

UNION ALL
-- 10. 全距离段单均配送时长（调分项 [-5,5]）：a=目标*1.15，b=目标*1.05，c=目标
SELECT "站点编号", '全距离段单均配送时长', '调分项',
       "v_full",
       CASE WHEN "v_full" >= "t_full" * 1.15 THEN -5.0
            WHEN "v_full" > "t_full" * 1.05
              THEN ("v_full" - "t_full" * 1.05) / ("t_full" * 0.10) * (-5.0)
            WHEN "v_full" > "t_full"
              THEN (1.0 - ("v_full" - "t_full") / ("t_full" * 0.05)) * 5.0
            ELSE 5.0 END,
       '调分项：底线=a=目标*1.15(-5)，门槛=b=目标*1.05(0~5)，目标=c=目标(+5)，区间线性（4.13(3)）'
FROM calc_base

UNION ALL
-- 11. 骑手行为异常率（调分项 [-5,5]）：门槛0.032%，目标0.024%，卓越0.016%
SELECT "站点编号", '骑手行为异常率', '调分项',
       "v_behavior",
       CASE WHEN "v_behavior" > 0.00032 THEN -5.0
            WHEN "v_behavior" > 0.00024
              THEN -5.0 * ("v_behavior" - 0.00024) / (0.00032 - 0.00024)
            WHEN "v_behavior" > 0.00016
              THEN 5.0 * (0.00024 - "v_behavior") / (0.00024 - 0.00016)
            ELSE 5.0 END,
       '调分项：>门槛0.032% 得-5；(目标0.024%,门槛] 线性(-5,0]；[卓越0.016%,目标) 线性(0,5)；<=卓越 得5（4.12）'
FROM calc_base

UNION ALL
-- 12. 配送原因取消订单占比（调分项 [-10,0]）：日维度超目标每天 -2，封顶 -10
SELECT "站点编号", '配送原因取消订单占比', '调分项',
       (SELECT SUM(CAST(d."配送原因取消订单" AS REAL)) / SUM(d."推配送订单")
        FROM days d WHERE d."站点编号" = calc_base."站点编号"),
       -MIN(10.0, 2.0 * "取消超目标天数"),
       '调分项：按日考核，日占比>目标值0.100%（指标表100分值）当天扣2分，月度封顶-10；超目标天数='
         || CAST("取消超目标天数" AS INTEGER) || ' 天（4.9(3)）'
FROM calc_base

UNION ALL
-- 13. 安全管理（调分项 [-5,5]）：闯红灯/逆行/路口超速/戴盔 各 ±1.25
SELECT "站点编号", '安全管理', '调分项',
       "safety_red" + "safety_rev" + "safety_spd" + "safety_hel",
       "safety_red" + "safety_rev" + "safety_spd" + "safety_hel",
       '四项各±1.25：闯红灯' || ROUND("safety_red", 2) || '、逆行' || ROUND("safety_rev", 2)
         || '、路口超速' || ROUND("safety_spd", 2) || '、戴盔' || ROUND("safety_hel", 2)
         || '（挑战值+1.25；改善值>=10% +1.25；达门槛/目标 0；改善值>=5% 0；未达门槛且改善<5% -1.25）'
FROM calc_base

UNION ALL
-- 14. 薪资工单无效关单次数（调分项 [-10,0]）：每次 -1
SELECT "站点编号", '薪资工单无效关单次数', '调分项',
       "v_pay_ticket",
       -MIN(10.0, "v_pay_ticket"),
       '调分项：每个无效关单-1分/次，区间[-10,0]封顶（4.17）'
FROM calc_base

UNION ALL
-- 15. 筹建站员工地推试点（调分项 [0,2]）：蓄客新客每30单+0.1分，上限2
SELECT "站点编号", '筹建站员工地推试点', '调分项',
       "v_reserve",
       CASE WHEN "v_newpeople" >= 10
              THEN MIN(2.0, "v_reserve" / 30.0 * 0.1)
            ELSE 0.0 END,
       '调分项：路区拉新人数' || CAST("v_newpeople" AS INTEGER) || '人（门槛每路区>=10人），蓄客新客下单'
         || CAST("v_reserve" AS INTEGER) || '单，每30单+0.1分，上限2（4.14、notes.md 第10条）'
FROM calc_base

UNION ALL
-- 16. 配送刷单量（调级项，不打分）
SELECT "站点编号", '配送刷单量', '调级项',
       "v_brush",
       NULL,
       CASE WHEN "v_brush" >= 100
              THEN '配送刷单量=' || CAST("v_brush" AS INTEGER) || '，X>=100：站点排名降至极差（触发）'
            WHEN "v_brush" >= 50
              THEN '配送刷单量=' || CAST("v_brush" AS INTEGER) || '，50<=X<100：站点排名降1级（触发）'
            ELSE '配送刷单量=' || CAST("v_brush" AS INTEGER) || '，X<50：未触发（不打分）' END
FROM calc_base

UNION ALL
-- 17. 虚假补时单量（调级项，不打分）
SELECT "站点编号", '虚假补时单量', '调级项',
       "v_fake_time",
       NULL,
       CASE WHEN "v_fake_time" >= 200
              THEN '虚假补时单量=' || CAST("v_fake_time" AS INTEGER) || '，X>=200：站点排名降至极差（触发）'
            WHEN "v_fake_time" >= 100
              THEN '虚假补时单量=' || CAST("v_fake_time" AS INTEGER) || '，100<=X<200：站点排名降1级（触发）'
            ELSE '虚假补时单量=' || CAST("v_fake_time" AS INTEGER) || '，X<100：未触发（不打分）' END
FROM calc_base

ORDER BY "站点编号", "类别" DESC, "考核项";

-- ---------------------------------------------------------------------------
-- 权重项按考核指标表的分值折算：分值 10 的项得分×10/100，分值 20 的项（客诉率）×20/100；
-- 调分项的 [-5,5]/[-10,0]/[0,2] 本身就是分值区间，不再折算。
-- ---------------------------------------------------------------------------
UPDATE item_scores
   SET "得分" = "得分" * 0.10,
       "说明" = "说明" || '；分值10（得分=百分制得分×10/100）'
 WHERE "类别" = '权重项' AND "考核项" <> '配送主做功客诉率(进线口径)';

UPDATE item_scores
   SET "得分" = "得分" * 0.20,
       "说明" = "说明" || '；分值20（得分=百分制得分×20/100）'
 WHERE "考核项" = '配送主做功客诉率(进线口径)';

-- ---------------------------------------------------------------------------
-- totals：总得分 = 权重项得分 + 调分项合计（调级项不参与计分）
-- ---------------------------------------------------------------------------
CREATE TABLE totals AS
SELECT "站点编号",
       ROUND(SUM(CASE WHEN "类别" = '权重项' THEN "得分" ELSE 0 END), 6) AS "权重项得分",
       ROUND(SUM(CASE WHEN "类别" = '调分项' THEN "得分" ELSE 0 END), 6) AS "调分合计",
       ROUND(SUM(CASE WHEN "类别" IN ('权重项', '调分项') THEN "得分" ELSE 0 END), 6) AS "总分",
       '总分=权重项得分+调分项合计；权重项基准满分100（排班出勤准确率可达120分档），调级项不参与计分'
         AS "说明"
FROM item_scores
GROUP BY "站点编号"
ORDER BY "站点编号";