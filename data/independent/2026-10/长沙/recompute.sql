-- 独立复算：考核项得分（item_scores）与总分（totals）
-- 依据：本目录 scheme.txt（长沙，2026-10-01~2026-10-31）
-- 口径约定：
--   1) item_scores.得分 = 方案原始分 × 该项分值/100（即加权后计入总分的那部分分数），
--      因此 totals.权重项得分 = Σ(类别='权重项') 的 item_scores.得分；
--   2) 达成值单位：时长=分钟；比率类=百分数（如 1.42 表示 1.42%）；计数类=次/单量；
--   3) 调级项不单独打分：得分 NULL，说明里写触发与否；
--   4) 方案规定不考核的项（新开站 14 天内）得分 NULL、说明写原因。
-- 详见 notes.md。

DROP TABLE IF EXISTS item_scores;
DROP TABLE IF EXISTS totals;
CREATE TABLE item_scores (站点编号 TEXT, 考核项 TEXT, 类别 TEXT, 达成值 REAL, 得分 REAL, 说明 TEXT);
CREATE TABLE totals (站点编号 TEXT, 权重项得分 REAL, 调分合计 REAL, 总分 REAL, 说明 TEXT);

DROP TABLE IF EXISTS temp.base;
CREATE TEMP TABLE base AS
SELECT
  s.站点编号, s.站点名称, s.站点难度, s.新老城, s.站点类型, s.排名区域,
  s.推配送订单, s.配送完成单量, s.预估单量,
  s.新开业天数,
  CASE WHEN s.首日订单量超过门槛的日期 IS NOT NULL
        THEN CAST(julianday('2026-10-31') - julianday(s.首日订单量超过门槛的日期) + 1 AS INTEGER)
       END AS 开业至月末天数,
  -- 2.1km 以内单均配送时长
  s."2.1km以内订单的单均配送时长" AS v21,
  s."下发目标·2.1km以内单均配送时长·X" AS t21,
  -- 复合严重超时率
  (s.配送超时8至30分钟订单 * 1.0 + s.配送超时30至60分钟订单 * 3.0
     + s.配送超时60分钟及以上订单 * 10.0) / s.推配送订单 AS vsev,
  -- 配送准时率（分子剔除虚假补时/虚假点送达/配送刷单，见 4.1(3)）
  (s.推配送订单 - s.配送超时单量 - s.虚假补时单量 - s.虚假点送达单量 - s.配送刷单量) * 1.0
     / s.推配送订单 AS vontime,
  -- 排班产能满足率：需求人数 = min(推配送单量, 预估单量*1.05) / 站点安全人效
  s.有效排班骑手数 * 1.0
     / (MIN(s.推配送订单, s.预估单量 * 1.05) / s.站点安全人效) AS vcap,
  s.推配送订单 * 1.0 / s.预估单量 AS order_ach,
  -- 排班出勤准确率
  s.有排班且考勤正常骑手数 * 1.0 / s.有排班骑手数 AS vatt,
  -- A 类骑手完单占比 / 人效
  s.整月A类骑手完成单量 * 1.0 / s.整月站点总完单 AS vacomp,
  s."下发目标·A类骑手完单占比·A" AS tacomp,
  s.整月A类骑手完成单量 * 1.0 / s.A类骑手出勤人天 AS vaeff,
  s."下发目标·A类骑手人效·X" AS taeff,
  -- 配送主做功客诉率(进线口径)
  s.配送主做功工单量 * 1.0 / s.推配送订单 AS vcomp,
  s."下发目标·配送主做功客诉率(进线口径)·X" AS cx,
  s."下发目标·配送主做功客诉率(进线口径)·Y" AS cy,
  s."下发目标·配送主做功客诉率(进线口径)·Z" AS cz,
  -- 虚假点送达率
  s.虚假点送达单量 * 1.0 / s.配送完成单量 AS vfake,
  -- 全距离段单均配送时长
  s."全距离段订单的单均配送时长" AS vfd,
  s."下发目标·全距离段单均配送时长·X" AS tfd,
  -- 骑手行为异常率
  s.行为类客诉单量 * 1.0 / s.推配送订单 AS vbeh,
  -- 配送原因取消订单占比（日维度考核，需逐日数据）
  (SELECT COUNT(*) FROM days d
    WHERE d.站点编号 = s.站点编号
      AND d.配送原因取消订单 * 1.0 / d.推配送订单 > 0.001) AS cancel_days,
  s.配送原因取消订单 * 1.0 / s.推配送订单 AS vcancel,
  -- 安全管理：闯红灯率 / 逆行率 / 路口超速率 / 戴盔率 及上月对比
  s.闯红灯通过路口次数 * 1.0 / s.通过有灯路口次数 AS v_red,
  s."上月·闯红灯通过路口次数" * 1.0 / s."上月·通过有灯路口次数" AS v0_red,
  s.逆行距离 * 1.0 / s.行驶距离 AS v_rev,
  s."上月·逆行距离" * 1.0 / s."上月·行驶距离" AS v0_rev,
  s.路口超速次数 * 1.0 / s.通过路口次数 AS v_spd,
  s."上月·路口超速次数" * 1.0 / s."上月·通过路口次数" AS v0_spd,
  s.护航戴盔合格骑手数 * 1.0 / s.护航采集骑手数 AS v_helm,
  s."上月·护航戴盔合格骑手数" * 1.0 / s."上月·护航采集骑手数" AS v0_helm,
  -- 薪资工单无效关单次数 / 筹建站员工地推试点
  s.薪资工单无效关单次数 AS tickets,
  s.路区拉新人数 AS recruit,
  s.蓄客新客下单量 AS ground_orders,
  -- 调级项
  s.配送刷单量 AS fake_orders,
  s.虚假补时单量 AS fake_delay
FROM stations s;

--------------------------------------------------------------------------
-- 权重项（分值合计 100）
--------------------------------------------------------------------------

-- 1) 2.1km 以内单均配送时长（正向/越低越好；0 分档=1.15X，80 分档=1.05X，100 分档=X，区间线性）
INSERT INTO item_scores
SELECT 站点编号, '2.1km以内单均配送时长', '权重项', ROUND(v21, 4),
  ROUND(10 * (CASE
    WHEN v21 >= t21 * 1.15 THEN 0
    WHEN v21 <= t21       THEN 100
    WHEN v21 >= t21 * 1.05 THEN 80 * (t21 * 1.15 - v21) / (t21 * 0.10)
    ELSE 80 + 20 * (t21 * 1.05 - v21) / (t21 * 0.05) END) / 100.0, 4),
  '分钟；目标X=' || t21 || '，0分档1.15X=' || ROUND(t21 * 1.15, 2)
    || '，80分档1.05X=' || ROUND(t21 * 1.05, 2) || '，100分档X，区间线性（4.3）'
FROM base;

-- 2) 复合严重超时率（负向；0 分档=1.80%，100 分档=0.95%；方案未给 80 分档 → 两点线性）
INSERT INTO item_scores
SELECT 站点编号, '复合严重超时率', '权重项', ROUND(vsev * 100, 4),
  ROUND(10 * (CASE
    WHEN vsev >= 0.018  THEN 0
    WHEN vsev <= 0.0095 THEN 100
    ELSE 100 * (0.018 - vsev) / (0.018 - 0.0095) END) / 100.0, 4),
  '加权严重超时单/推配送订单；0分档1.80%，100分档0.95%，80分档未下发→两点线性（3.2 表）'
FROM base;

-- 3) 配送准时率（正向；0 分档=88.0%，80 分档=94.00%，100 分档=96.04%）
INSERT INTO item_scores
SELECT 站点编号, '配送准时率', '权重项', ROUND(vontime * 100, 4),
  ROUND(10 * (CASE
    WHEN vontime <= 0.88   THEN 0
    WHEN vontime >= 0.9604 THEN 100
    WHEN vontime < 0.94    THEN 80 * (vontime - 0.88) / 0.06
    ELSE 80 + 20 * (vontime - 0.94) / 0.0204 END) / 100.0, 4),
  '（推配送订单-超时单-虚假补时-虚假点送达-配送刷单）/推配送订单；0分档88.0%，80分档94.00%，100分档96.04%（4.1、3.1）'
FROM base;

-- 4) 排班产能满足率（有效排班骑手数/需求人数；新老城分档；新开站 14 天内不考核）
INSERT INTO item_scores
SELECT 站点编号, '排班产能满足率', '权重项', ROUND(vcap * 100, 4),
  CASE
    WHEN 开业至月末天数 IS NOT NULL AND 开业至月末天数 <= 14 THEN NULL
    WHEN order_ach <= 0.80 THEN ROUND(10 * 80 / 100.0, 4)
    ELSE ROUND(10 * (CASE
      WHEN vcap <= (CASE 新老城 WHEN '老城' THEN 0.90 ELSE 0.95 END) THEN 0
      WHEN vcap <= (CASE 新老城 WHEN '老城' THEN 1.00 ELSE 1.05 END) THEN
           80 * (vcap - (CASE 新老城 WHEN '老城' THEN 0.90 ELSE 0.95 END))
              / ((CASE 新老城 WHEN '老城' THEN 1.00 ELSE 1.05 END) - (CASE 新老城 WHEN '老城' THEN 0.90 ELSE 0.95 END))
      WHEN vcap <= (CASE 新老城 WHEN '老城' THEN 1.05 ELSE 1.10 END) THEN
           80 + 20 * (vcap - (CASE 新老城 WHEN '老城' THEN 1.00 ELSE 1.05 END))
              / ((CASE 新老城 WHEN '老城' THEN 1.05 ELSE 1.10 END) - (CASE 新老城 WHEN '老城' THEN 1.00 ELSE 1.05 END))
      ELSE 100 END) / 100.0, 4)
  END,
  CASE
    WHEN 开业至月末天数 IS NOT NULL AND 开业至月末天数 <= 14
      THEN '不考核：新开站自首日订单量>50单起14天内不考核（4.10(3)①），开业至月末'
        || 开业至月末天数 || '天，该项10分未计入'
    WHEN order_ach <= 0.80
      THEN '有效排班骑手数/需求人数；订单达成率=' || ROUND(order_ach * 100, 2)
        || '%≤80%，按达标（80分）计算（4.10(3)②）；' || CASE 新老城 WHEN '老城' THEN '老城 0/80/100 分档 90%/100%/105%' ELSE '新城 0/80/100 分档 95%/105%/110%' END
    ELSE '有效排班骑手数/需求人数[min(推配送单量,预估单量*1.05)/安全人效]；'
      || CASE 新老城 WHEN '老城' THEN '老城 0/80/100 分档 90%/100%/105%' ELSE '新城 0/80/100 分档 95%/105%/110%' END
  END
FROM base;

-- 5) 排班出勤准确率（0/80/100/120 分档；新开站 14 天内不考核）
INSERT INTO item_scores
SELECT 站点编号, '排班出勤准确率', '权重项', ROUND(vatt * 100, 4),
  CASE
    WHEN 开业至月末天数 IS NOT NULL AND 开业至月末天数 <= 14 THEN NULL
    ELSE ROUND(10 * (CASE
      WHEN vatt <= (CASE 新老城 WHEN '老城' THEN 0.90 ELSE 0.85 END) THEN 0
      WHEN vatt <= (CASE 新老城 WHEN '老城' THEN 0.93 ELSE 0.88 END) THEN
           80 * (vatt - (CASE 新老城 WHEN '老城' THEN 0.90 ELSE 0.85 END))
              / ((CASE 新老城 WHEN '老城' THEN 0.93 ELSE 0.88 END) - (CASE 新老城 WHEN '老城' THEN 0.90 ELSE 0.85 END))
      WHEN vatt <= (CASE 新老城 WHEN '老城' THEN 0.95 ELSE 0.90 END) THEN
           80 + 20 * (vatt - (CASE 新老城 WHEN '老城' THEN 0.93 ELSE 0.88 END))
              / ((CASE 新老城 WHEN '老城' THEN 0.95 ELSE 0.90 END) - (CASE 新老城 WHEN '老城' THEN 0.93 ELSE 0.88 END))
      WHEN vatt <= (CASE 新老城 WHEN '老城' THEN 0.97 ELSE 0.93 END) THEN
           100 + 20 * (vatt - (CASE 新老城 WHEN '老城' THEN 0.95 ELSE 0.90 END))
              / ((CASE 新老城 WHEN '老城' THEN 0.97 ELSE 0.93 END) - (CASE 新老城 WHEN '老城' THEN 0.95 ELSE 0.90 END))
      ELSE 120 END) / 100.0, 4)
  END,
  CASE
    WHEN 开业至月末天数 IS NOT NULL AND 开业至月末天数 <= 14
      THEN '不考核：新开站自首日订单量>50单起14天内不考核（4.11(2)⑤），开业至月末'
        || 开业至月末天数 || '天，该项10分未计入'
    ELSE '有排班且考勤正常骑手数/有排班骑手数；'
      || CASE 新老城 WHEN '老城' THEN '老城 0/80/100/120 分档 90%/93%/95%/97%' ELSE '新城 0/80/100/120 分档 85%/88%/90%/93%' END
  END
FROM base;

-- 6) A 类骑手完单占比（X≥A 得 100，否则 X/A*100）
INSERT INTO item_scores
SELECT 站点编号, 'A类骑手完单占比', '权重项', ROUND(vacomp * 100, 4),
  ROUND(10 * (CASE WHEN vacomp >= tacomp THEN 100 ELSE vacomp / tacomp * 100 END) / 100.0, 4),
  '整月A类骑手完成单量/整月站点总完单；目标A=' || ROUND(tacomp * 100, 2) || '%，达成率线性计分（4.6(2)）'
FROM base;

-- 7) A 类骑手人效（0 分档=0.96X，80 分档=0.98X，100 分档=X）
INSERT INTO item_scores
SELECT 站点编号, 'A类骑手人效', '权重项', ROUND(vaeff, 4),
  ROUND(10 * (CASE
    WHEN vaeff <= taeff * 0.96 THEN 0
    WHEN vaeff <= taeff * 0.98 THEN (vaeff - taeff * 0.96) / (taeff * 0.02) * 80
    WHEN vaeff <= taeff       THEN 80 + (vaeff - taeff * 0.98) / (taeff * 0.02) * 20
    ELSE 100 END) / 100.0, 4),
  '整月A类骑手完成单量/A类骑手出勤人天；目标X=' || taeff || '，0/80/100 分档 0.96X='
    || ROUND(taeff * 0.96, 2) || '/' || ROUND(taeff * 0.98, 2) || '/' || taeff || '（4.7(2)(3)）'
FROM base;

-- 8) 配送主做功客诉率(进线口径)（负向；0/80/100 分档 = 灯塔下发 X/Y/Z）
INSERT INTO item_scores
SELECT 站点编号, '配送主做功客诉率(进线口径)', '权重项', ROUND(vcomp * 100, 4),
  ROUND(20 * (CASE
    WHEN vcomp >= cx THEN 0
    WHEN vcomp <= cz THEN 100
    WHEN vcomp >  cy THEN 80 * (cx - vcomp) / (cx - cy)
    ELSE 80 + 20 * (cy - vcomp) / (cy - cz) END) / 100.0, 4),
  '配送主做功工单量/推配送单量；0分档X=' || ROUND(cx * 100, 4) || '%，80分档Y='
    || ROUND(cy * 100, 4) || '%，100分档Z=' || ROUND(cz * 100, 4) || '%（4.4、3.2）'
FROM base;

-- 9) 虚假点送达（负向；0/80/100 分档 = 0.24%/0.20%/0.16%）
INSERT INTO item_scores
SELECT 站点编号, '虚假点送达', '权重项', ROUND(vfake * 100, 4),
  ROUND(10 * (CASE
    WHEN vfake >= 0.0024 THEN 0
    WHEN vfake <= 0.0016 THEN 100
    WHEN vfake >  0.0020 THEN 80 * (0.0024 - vfake) / 0.0004
    ELSE 80 + 20 * (0.0020 - vfake) / 0.0004 END) / 100.0, 4),
  '虚假点送达单量/配送完成单量；0分档0.24%，80分档0.20%，100分档0.16%（4.5、3.2）'
FROM base;

--------------------------------------------------------------------------
-- 调分项（区间见考核指标表）
--------------------------------------------------------------------------

-- 10) 全距离段单均配送时长 [-5,5]（底线值=1.15X，门槛值=1.05X，目标值=X）
INSERT INTO item_scores
SELECT 站点编号, '全距离段单均配送时长', '调分项', ROUND(vfd, 4),
  ROUND(CASE
    WHEN vfd >= tfd * 1.15 THEN -5
    WHEN vfd >= tfd * 1.05 THEN (vfd - tfd * 1.05) / (tfd * 0.10) * (-5)
    WHEN vfd >= tfd        THEN (1 - (vfd - tfd) / (tfd * 0.05)) * 5
    ELSE 5 END, 4),
  '分钟；目标X=' || tfd || '，底线值1.15X=' || ROUND(tfd * 1.15, 2) || '，门槛值1.05X='
    || ROUND(tfd * 1.05, 2) || '，区间线性，区间[-5,5]（4.13）'
FROM base;

-- 11) 骑手行为异常率 [-5,5]（门槛0.032%、目标0.024%、卓越0.016%）
INSERT INTO item_scores
SELECT 站点编号, '骑手行为异常率', '调分项', ROUND(vbeh * 100, 4),
  ROUND(CASE
    WHEN vbeh >  0.00032 THEN -5
    WHEN vbeh >  0.00024 THEN (0.00032 - vbeh) / 0.00008 * (-5)
    WHEN vbeh >  0.00016 THEN (0.00024 - vbeh) / 0.00008 * 5
    ELSE 5 END, 4),
  '行为类客诉单量/推配送订单量；门槛0.032%→-5分，目标0.024%→0分，卓越0.016%→+5分，线性（4.12）'
FROM base;

-- 12) 配送原因取消订单占比 [-10,0]（日维度：占比>0.100% 每天扣 2 分，当月封顶 -10）
INSERT INTO item_scores
SELECT 站点编号, '配送原因取消订单占比', '调分项', ROUND(vcancel * 100, 4),
  ROUND(-2.0 * MIN(cancel_days, 5), 4),
  '月累计 ' || ROUND(vcancel * 100, 4) || '%；按日考核，日占比>目标值0.100%的有 '
    || cancel_days || ' 天，每天扣2分，当月最多扣10分（4.9(3)）'
FROM base;

-- 13) 安全管理 [-5,5]：闯红灯率/逆行率/路口超速率/戴盔率各 ±1.25
INSERT INTO item_scores
SELECT 站点编号, '安全管理', '调分项', NULL,
  ROUND(
    -- 闯红灯率（挑战19% / 目标24% / 门槛29%；改善值降幅 10%/5%）
    (CASE
      WHEN v_red <= 0.19 THEN 1.25
      WHEN v0_red IS NOT NULL AND (v0_red - v_red) / v0_red >= 0.10 THEN 1.25
      WHEN v_red <= 0.29 THEN 0
      WHEN v0_red IS NOT NULL AND (v0_red - v_red) / v0_red >= 0.05 THEN 0
      ELSE -1.25 END)
  + -- 逆行率（挑战3.2% / 目标4% / 门槛4.8%）
    (CASE
      WHEN v_rev <= 0.032 THEN 1.25
      WHEN v0_rev IS NOT NULL AND (v0_rev - v_rev) / v0_rev >= 0.10 THEN 1.25
      WHEN v_rev <= 0.048 THEN 0
      WHEN v0_rev IS NOT NULL AND (v0_rev - v_rev) / v0_rev >= 0.05 THEN 0
      ELSE -1.25 END)
  + -- 路口超速率（挑战3.2% / 目标4% / 门槛4.8%）
    (CASE
      WHEN v_spd <= 0.032 THEN 1.25
      WHEN v0_spd IS NOT NULL AND (v0_spd - v_spd) / v0_spd >= 0.10 THEN 1.25
      WHEN v_spd <= 0.048 THEN 0
      WHEN v0_spd IS NOT NULL AND (v0_spd - v_spd) / v0_spd >= 0.05 THEN 0
      ELSE -1.25 END)
  + -- 戴盔率（挑战90% / 目标85% / 门槛75%；改善值涨幅 10%/5%，越高越好）
    (CASE
      WHEN v_helm >= 0.90 THEN 1.25
      WHEN v0_helm IS NOT NULL AND (v_helm - v0_helm) / v0_helm >= 0.10 THEN 1.25
      WHEN v_helm >= 0.75 THEN 0
      WHEN v0_helm IS NOT NULL AND (v_helm - v0_helm) / v0_helm >= 0.05 THEN 0
      ELSE -1.25 END)
  , 4),
  '四项各±1.25：闯红灯' || ROUND(v_red * 100, 2) || '%(上月'
    || COALESCE(ROUND(v0_red * 100, 2) || '%', '无') || ')、逆行' || ROUND(v_rev * 100, 2)
    || '%(上月' || COALESCE(ROUND(v0_rev * 100, 2) || '%', '无') || ')、路口超速'
    || ROUND(v_spd * 100, 2) || '%(上月' || COALESCE(ROUND(v0_spd * 100, 2) || '%', '无')
    || ')、戴盔' || ROUND(v_helm * 100, 2) || '%(上月'
    || COALESCE(ROUND(v0_helm * 100, 2) || '%', '无') || '；达成挑战值或改善值→+1.25，达门槛值或改善值→0，未达门槛且改善不足→-1.25（4.8）'
FROM base;

-- 14) 薪资工单无效关单次数 [-10,0]（每个 -1 分）
INSERT INTO item_scores
SELECT 站点编号, '薪资工单无效关单次数', '调分项', tickets,
  ROUND(-1.0 * MIN(tickets, 10), 4),
  '无效关单 ' || tickets || ' 次，每次-1分，区间[-10,0]（4.17）'
FROM base;

-- 15) 筹建站员工地推试点 [0,2]（路区拉新≥10人门槛；蓄客新客每30单+0.1分，上限2分）
INSERT INTO item_scores
SELECT 站点编号, '筹建站员工地推试点', '调分项', ground_orders,
  CASE WHEN recruit < 10 THEN 0
       ELSE ROUND(MIN(0.1 * CAST(ground_orders / 30 AS INTEGER), 2.0), 4) END,
  '蓄客新客下单 ' || ground_orders || ' 单（每30单+0.1分，上限2分）；路区拉新 '
    || recruit || ' 人' || CASE WHEN recruit < 10 THEN '，未达每路区≥10人门槛→0分' ELSE '（达门槛）' END
    || '（4.14）'
FROM base;

--------------------------------------------------------------------------
-- 调级项（不打分，触发即在 grades.sql 中降级）
--------------------------------------------------------------------------

INSERT INTO item_scores
SELECT 站点编号, '配送刷单量', '调级项', fake_orders, NULL,
  CASE WHEN fake_orders >= 100 THEN '触发：X=' || fake_orders || '≥100，评级降至极差（4.15）'
       WHEN fake_orders >= 50  THEN '触发：50≤X=' || fake_orders || '<100，评级降1级（4.15）'
       ELSE '未触发：X=' || fake_orders || '<50' END
FROM base;

INSERT INTO item_scores
SELECT 站点编号, '虚假补时单量', '调级项', fake_delay, NULL,
  CASE WHEN fake_delay >= 200 THEN '触发：X=' || fake_delay || '≥200，评级降至极差（4.16）'
       WHEN fake_delay >= 100 THEN '触发：100≤X=' || fake_delay || '<200，评级降1级（4.16）'
       ELSE '未触发：X=' || fake_delay || '<100' END
FROM base;

--------------------------------------------------------------------------
-- 总分 = 权重项得分 + 调分合计
--------------------------------------------------------------------------
INSERT INTO totals
SELECT b.站点编号,
  ROUND(COALESCE((SELECT SUM(i.得分) FROM item_scores i
     WHERE i.站点编号 = b.站点编号 AND i.类别 = '权重项'), 0), 4),
  ROUND(COALESCE((SELECT SUM(i.得分) FROM item_scores i
     WHERE i.站点编号 = b.站点编号 AND i.类别 = '调分项'), 0), 4),
  ROUND(COALESCE((SELECT SUM(i.得分) FROM item_scores i
     WHERE i.站点编号 = b.站点编号 AND i.类别 IN ('权重项','调分项')), 0), 4),
  '权重项=Σ各权重项原始分×分值/100，共9项满分100'
  || COALESCE((SELECT '；不考核项：' || GROUP_CONCAT(i.考核项, '、')
                FROM item_scores i
                WHERE i.站点编号 = b.站点编号 AND i.类别 = '权重项' AND i.得分 IS NULL), '')
  || COALESCE((SELECT '（其中新开站14天内不考核，分值' || (10 * COUNT(*))
               || '未计入，权重项满分降至' || (100 - 10 * COUNT(*)) || '）'
        FROM item_scores i
        WHERE i.站点编号 = b.站点编号 AND i.类别 = '权重项' AND i.得分 IS NULL
          AND i.考核项 IN ('排班产能满足率','排班出勤准确率')
        HAVING COUNT(*) > 0), '')
FROM base b;
