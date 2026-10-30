-- recompute.sql —— 独立复算：按 scheme.txt《七、考核内容》原文，算出 data.db 中各站点 2026 年 10 月各考核项得分与总分。
-- 全部为合成数据复算结果。口径与歧义处理见 notes.md。
-- 只依赖 stations / days 两张表，不引用任何既有实现。

DROP TABLE IF EXISTS item_scores;
DROP TABLE IF EXISTS totals;

CREATE TABLE item_scores (
  站点编号 TEXT,
  考核项   TEXT,
  类别     TEXT,   -- '权重项' | '调分项' | '调级项'
  达成值   REAL,
  得分     REAL,   -- 调级项不赋分，记 NULL
  说明     TEXT
);

CREATE TABLE totals (
  站点编号    TEXT,
  权重项得分  REAL,
  调分合计    REAL,
  总分        REAL,
  说明        TEXT
);

WITH
-- 权重项基础权重（方案“考核指标”表“分值”列，合计 100）
base(考核项, 权重, 类别) AS (
  VALUES
    ('2.1km以内单均配送时长', 10.0, '权重项'),
    ('复合严重超时率',        10.0, '权重项'),
    ('配送准时率',            10.0, '权重项'),
    ('排班产能满足率',        10.0, '权重项'),
    ('排班出勤准确率',        10.0, '权重项'),
    ('A类骑手完单占比',       10.0, '权重项'),
    ('A类骑手人效',           10.0, '权重项'),
    ('配送主做功客诉率(进线口径)', 20.0, '权重项'),
    ('虚假点送达',            10.0, '权重项')
),
-- 每站权重：4.6/4.7 备注，新开站 60 天以内无核心运力目标时，A 类两项各 5 分迁移到排班产能满足率/排班出勤准确率
pw AS (
  SELECT s."站点编号" AS 站点编号,
         b.考核项,
         CASE
           WHEN s."新开业天数" IS NOT NULL AND s."新开业天数" <= 60 THEN
             CASE b.考核项
               WHEN 'A类骑手完单占比' THEN 0.0
               WHEN 'A类骑手人效'     THEN 0.0
               WHEN '排班产能满足率'  THEN b.权重 + 10.0
               WHEN '排班出勤准确率'  THEN b.权重 + 10.0
               ELSE b.权重
             END
           ELSE b.权重
         END AS 权重
  FROM stations s
  JOIN base b ON b.类别 = '权重项'
),
-- 每站原始度量与派生达成值
v AS (
  SELECT
    s."站点编号" AS 站点编号,
    s."站点名称" AS 站点名称,
    s."新老城"   AS 新老城,
    s."站点难度" AS 站点难度,
    s."新开业天数" AS 新开业天数,
    s."推配送订单" * 1.0   AS pdo,
    s."配送完成单量" * 1.0 AS done,
    s."预估单量" * 1.0     AS fc,
    s."站点安全人效" * 1.0 AS eff,

    -- 2.1km 以内单均配送时长（正向，越低越好）
    s."2.1km以内订单的单均配送时长" * 1.0 AS d21,
    s."下发目标·2.1km以内单均配送时长·X" * 1.0 AS t21,

    -- 复合严重超时率（负向）
    (s."配送超时8至30分钟订单" * 1.0 + s."配送超时30至60分钟订单" * 3.0
     + s."配送超时60分钟及以上订单" * 10.0) / (s."推配送订单" * 1.0) AS csh,

    -- 配送准时率（正向）；4.1(3)③ 分子剔除虚假补时/虚假点送达/配送刷单
    (s."推配送订单" - s."配送超时单量" - s."虚假补时单量"
     - s."虚假点送达单量" - s."配送刷单量") * 1.0 / (s."推配送订单" * 1.0) AS ontime,

    -- 排班产能满足率（正向）：有效排班骑手数 / 需求人数；
    -- 需求单量=min(推配单量, 预估*1.05)，需求人数=需求单量/站点安全人效
    MIN(s."推配送订单", s."预估单量" * 1.05) * 1.0 / (s."站点安全人效" * 1.0) AS demand,
    s."有效排班骑手数" * 1.0
      / (MIN(s."推配送订单", s."预估单量" * 1.05) * 1.0 / (s."站点安全人效" * 1.0)) AS cap,
    s."推配送订单" * 1.0 / (s."预估单量" * 1.0) AS order_rate,

    -- 排班出勤准确率（正向）
    s."有排班且考勤正常骑手数" * 1.0 / (s."有排班骑手数" * 1.0) AS attend,

    -- A 类骑手完单占比 / A 类骑手人效（正向）
    s."整月A类骑手完成单量" * 1.0 / (s."整月站点总完单" * 1.0) AS a_order,
    s."整月A类骑手完成单量" * 1.0 / (s."A类骑手出勤人天" * 1.0)   AS a_eff,
    s."下发目标·A类骑手完单占比·A" * 1.0 AS a_target,
    s."下发目标·A类骑手人效·X" * 1.0     AS ae_target,

    -- 配送主做功客诉率（负向）
    s."配送主做功工单量" * 1.0 / (s."推配送订单" * 1.0) AS ksr,
    s."下发目标·配送主做功客诉率(进线口径)·X" * 1.0 AS kx,
    s."下发目标·配送主做功客诉率(进线口径)·Y" * 1.0 AS ky,
    s."下发目标·配送主做功客诉率(进线口径)·Z" * 1.0 AS kz,

    -- 虚假点送达率（负向）
    s."虚假点送达单量" * 1.0 / (s."配送完成单量" * 1.0) AS fake_rate,

    -- 全距离段单均配送时长（调分）
    s."全距离段订单的单均配送时长" * 1.0 AS dfull,
    s."下发目标·全距离段单均配送时长·X" * 1.0 AS tfull,

    -- 骑手行为异常率（调分）
    s."行为类客诉单量" * 1.0 / (s."推配送订单" * 1.0) AS behav,

    -- 薪资工单无效关单 / 地推
    s."薪资工单无效关单次数" * 1.0 AS salary_n,
    s."蓄客新客下单量" * 1.0       AS promo_n,
    s."路区拉新人数" * 1.0         AS lq_n,

    -- 调级项原始值
    s."配送刷单量" * 1.0   AS brush_n,
    s."虚假补时单量" * 1.0 AS fakeadd_n,

    -- 新开站 14 天内不考核：首日订单量>50 单之日后 14 天覆盖到 10-31 及以后 → 全月不考核
    CASE WHEN s."首日订单量超过门槛的日期" IS NOT NULL
           AND date(s."首日订单量超过门槛的日期", '+14 day') > '2026-10-31'
         THEN 1 ELSE 0 END AS new_excl
  FROM stations s
),
-- 配送原因取消订单占比：按日考核，占比>0.100% 的天数
cancel_days AS (
  SELECT "站点编号" AS 站点编号,
         SUM(CASE WHEN "推配送订单" > 0
                   AND "配送原因取消订单" * 1.0 / ("推配送订单" * 1.0) > 0.001
                  THEN 1 ELSE 0 END) AS bad_days,
         SUM("配送原因取消订单") * 1.0 / SUM("推配送订单") AS month_rate
  FROM days
  GROUP BY "站点编号"
),
-- 安全管理四项（挑战/目标/门槛 + 上月改善）
safety AS (
  SELECT 站点编号, '闯红灯率' AS 指标, '降' AS 方向, actual, last, 0.19 AS 挑战, 0.24 AS 目标, 0.29 AS 门槛
  FROM (
    SELECT s."站点编号" AS 站点编号,
           s."闯红灯通过路口次数" * 1.0 / (s."通过有灯路口次数" * 1.0) AS actual,
           s."上月·闯红灯通过路口次数" * 1.0 / (s."上月·通过有灯路口次数" * 1.0) AS last
    FROM stations s
  )
  UNION ALL
  SELECT 站点编号, '逆行率', '降', actual, last, 0.032, 0.04, 0.048
  FROM (
    SELECT s."站点编号" AS 站点编号,
           s."逆行距离" * 1.0 / (s."行驶距离" * 1.0) AS actual,
           s."上月·逆行距离" * 1.0 / (s."上月·行驶距离" * 1.0) AS last
    FROM stations s
  )
  UNION ALL
  SELECT 站点编号, '路口超速率', '降', actual, last, 0.032, 0.04, 0.048
  FROM (
    SELECT s."站点编号" AS 站点编号,
           s."路口超速次数" * 1.0 / (s."通过路口次数" * 1.0) AS actual,
           s."上月·路口超速次数" * 1.0 / (s."上月·通过路口次数" * 1.0) AS last
    FROM stations s
  )
  UNION ALL
  SELECT 站点编号, '戴盔率', '升', actual, last, 0.90, 0.85, 0.75
  FROM (
    SELECT s."站点编号" AS 站点编号,
           s."护航戴盔合格骑手数" * 1.0 / (s."护航采集骑手数" * 1.0) AS actual,
           s."上月·护航戴盔合格骑手数" * 1.0 / (s."上月·护航采集骑手数" * 1.0) AS last
    FROM stations s
  )
),
safety_scored AS (
  SELECT 站点编号, 指标, actual, last,
    CASE 方向
      WHEN '降' THEN
        CASE
          WHEN actual <= 挑战 THEN 1.25
          WHEN actual <= 目标 THEN 0.0
          WHEN actual <= 门槛 THEN 0.0
          WHEN last IS NULL OR last = 0 THEN NULL
          WHEN (last - actual) / last >= 0.10 THEN 1.25
          WHEN (last - actual) / last >= 0.05 THEN 0.0
          ELSE -1.25
        END
      ELSE  -- '升'（戴盔率）
        CASE
          WHEN actual >= 挑战 THEN 1.25
          WHEN actual >= 目标 THEN 0.0
          WHEN actual >= 门槛 THEN 0.0
          WHEN last IS NULL OR last = 0 THEN NULL
          WHEN (actual - last) / last >= 0.10 THEN 1.25
          WHEN (actual - last) / last >= 0.05 THEN 0.0
          ELSE -1.25
        END
    END AS 指标得分
  FROM safety
),
safety_agg AS (
  SELECT 站点编号,
         CASE WHEN COUNT(*) = COUNT(指标得分) THEN SUM(指标得分) ELSE NULL END AS 得分,
         group_concat(指标 || '=' || printf('%.4f', actual)
                      || '(' || COALESCE(printf('%.2f', 指标得分), '上月缺失无法判定') || ')', '；') AS 明细
  FROM safety_scored
  GROUP BY 站点编号
),
-- 各考核项得分
scored AS (
  -- 1. 2.1km 以内单均配送时长（正向；0 分档=目标*1.15，80 分档=目标*1.05，100 分档=目标）
  SELECT 站点编号, '2.1km以内单均配送时长' AS 考核项, '权重项' AS 类别, d21 AS 达成值,
    CASE
      WHEN d21 IS NULL OR t21 IS NULL THEN NULL
      WHEN d21 <= t21        THEN 100.0
      WHEN d21 <= t21 * 1.05 THEN 100.0 - (d21 - t21) / (t21 * 1.05 - t21) * 20
      WHEN d21 <= t21 * 1.15 THEN 80.0 - (d21 - t21 * 1.05) / (t21 * 1.15 - t21 * 1.05) * 80
      ELSE 0.0
    END AS 得分,
    '单均配送时长（越低越好）；0分档=目标*1.15=' || COALESCE(printf('%.4f', t21 * 1.15), 'NULL')
      || '，80分档=目标*1.05=' || COALESCE(printf('%.4f', t21 * 1.05), 'NULL')
      || '，100分档=目标=' || COALESCE(printf('%.4f', t21), 'NULL') || '，区间内线性' AS 说明
  FROM v

  UNION ALL
  -- 2. 复合严重超时率（负向）；80 分档原文为“-”，且无下发目标列 → 在 0 分档 1.80% 与 100 分档 0.95% 之间线性（见 notes.md）
  SELECT 站点编号, '复合严重超时率', '权重项', csh,
    CASE
      WHEN csh IS NULL     THEN NULL
      WHEN csh >= 0.018    THEN 0.0
      WHEN csh >  0.0095   THEN (0.018 - csh) / (0.018 - 0.0095) * 100
      ELSE 100.0
    END,
    '复合严重超时率=(8-30分钟单*1+30-60分钟单*3+60分钟以上单*10)/推配送订单；0分档1.80%，100分档0.95%，80分档原文缺失→两点间线性'
  FROM v

  UNION ALL
  -- 3. 配送准时率（正向）
  SELECT 站点编号, '配送准时率', '权重项', ontime,
    CASE
      WHEN ontime IS NULL   THEN NULL
      WHEN ontime <= 0.88   THEN 0.0
      WHEN ontime <= 0.94   THEN (ontime - 0.88) / (0.94 - 0.88) * 80
      WHEN ontime <  0.9604 THEN 80.0 + (ontime - 0.94) / (0.9604 - 0.94) * 20
      ELSE 100.0
    END,
    '配送准时率=(推配送订单-配送超时单量-虚假补时单量-虚假点送达单量-配送刷单量)/推配送订单；0/80/100 分档=88%/94%/96.04%'
  FROM v

  UNION ALL
  -- 4. 排班产能满足率（正向，新老城差异化；新开站 14 天内不考核 / 订单达成率<=80% 按达标计算 → 记 80 分）
  SELECT 站点编号, '排班产能满足率', '权重项', cap,
    CASE
      WHEN new_excl = 1          THEN 80.0
      WHEN order_rate <= 0.80    THEN 80.0
      WHEN cap IS NULL           THEN NULL
      WHEN 新老城 = '新城' THEN
        CASE WHEN cap <= 0.95 THEN 0.0
             WHEN cap <= 1.05 THEN (cap - 0.95) / (1.05 - 0.95) * 80
             WHEN cap <  1.10 THEN 80.0 + (cap - 1.05) / (1.10 - 1.05) * 20
             ELSE 100.0 END
      ELSE
        CASE WHEN cap <= 0.90 THEN 0.0
             WHEN cap <= 1.00 THEN (cap - 0.90) / (1.00 - 0.90) * 80
             WHEN cap <  1.05 THEN 80.0 + (cap - 1.00) / (1.05 - 1.00) * 20
             ELSE 100.0 END
    END,
    '有效排班骑手数/需求人数；需求人数=min(推配送订单,预估单量*1.05)/站点安全人效；' || 新老城
      || (CASE 新老城 WHEN '新城' THEN ' 0/80/100 分档=95%/105%/110%' ELSE ' 0/80/100 分档=90%/100%/105%' END)
      || CASE WHEN new_excl = 1 THEN '；新开站自首日订单量>50起14天内不考核，全月不考核→按达标计80分'
              WHEN order_rate <= 0.80 THEN printf('；订单达成率=%.2f%%<=80%%→当日按达标计80分', order_rate * 100)
              ELSE '' END
  FROM v

  UNION ALL
  -- 5. 排班出勤准确率（正向，四档 a/b/c/d；新开站 14 天内不考核 → 80 分）
  SELECT 站点编号, '排班出勤准确率', '权重项', attend,
    CASE
      WHEN new_excl = 1 THEN 80.0
      WHEN attend IS NULL THEN NULL
      WHEN 新老城 = '新城' THEN
        CASE WHEN attend <= 0.85 THEN 0.0
             WHEN attend <= 0.88 THEN (attend - 0.85) / (0.88 - 0.85) * 80
             WHEN attend <= 0.90 THEN 80.0 + (attend - 0.88) / (0.90 - 0.88) * 20
             WHEN attend <= 0.93 THEN 100.0 + (attend - 0.90) / (0.93 - 0.90) * 20
             ELSE 120.0 END
      ELSE
        CASE WHEN attend <= 0.90 THEN 0.0
             WHEN attend <= 0.93 THEN (attend - 0.90) / (0.93 - 0.90) * 80
             WHEN attend <= 0.95 THEN 80.0 + (attend - 0.93) / (0.95 - 0.93) * 20
             WHEN attend <= 0.97 THEN 100.0 + (attend - 0.95) / (0.97 - 0.95) * 20
             ELSE 120.0 END
    END,
    '有排班且考勤正常骑手数/有排班骑手数；' || 新老城
      || (CASE 新老城 WHEN '新城' THEN ' 0/80/100/120 分档=85%/88%/90%/93%' ELSE ' 0/80/100/120 分档=90%/93%/95%/97%' END)
      || CASE WHEN new_excl = 1 THEN '；新开站14天内不考核，全月不考核→按达标计80分' ELSE '' END
  FROM v

  UNION ALL
  -- 6. A 类骑手完单占比（正向；X>=A 得 100，X<A 按 X/A*100）；新开站 60 天内权重迁移，本项不计分
  SELECT 站点编号, 'A类骑手完单占比', '权重项', a_order,
    CASE
      WHEN 新开业天数 IS NOT NULL AND 新开业天数 <= 60 THEN NULL
      WHEN a_order IS NULL OR a_target IS NULL OR a_target = 0 THEN NULL
      WHEN a_order >= a_target THEN 100.0
      ELSE a_order / a_target * 100
    END,
    CASE WHEN 新开业天数 IS NOT NULL AND 新开业天数 <= 60
      THEN printf('新开站（新开业天数=%s，60天以内），按4.6备注权重迁移至排班产能满足率/排班出勤准确率，本项不计分', 新开业天数)
      ELSE '整月A类骑手完成单量/整月站点总完单；A=' || COALESCE(printf('%.4f', a_target), 'NULL')
           || '；X>=A 得100，X<A 按 X/A*100' END
  FROM v

  UNION ALL
  -- 7. A 类骑手人效（正向；0/80/100 分档=X*0.96/X*0.98/X）；新开站 60 天内权重迁移，本项不计分
  SELECT 站点编号, 'A类骑手人效', '权重项', a_eff,
    CASE
      WHEN 新开业天数 IS NOT NULL AND 新开业天数 <= 60 THEN NULL
      WHEN a_eff IS NULL OR ae_target IS NULL THEN NULL
      WHEN a_eff <= ae_target * 0.96 THEN 0.0
      WHEN a_eff <= ae_target * 0.98 THEN (a_eff - ae_target * 0.96) / (ae_target * 0.98 - ae_target * 0.96) * 80
      WHEN a_eff <  ae_target        THEN 80.0 + (a_eff - ae_target * 0.98) / (ae_target - ae_target * 0.98) * 20
      ELSE 100.0
    END,
    CASE WHEN 新开业天数 IS NOT NULL AND 新开业天数 <= 60
      THEN printf('新开站（新开业天数=%s，60天以内），按4.7备注权重迁移至排班产能满足率/排班出勤准确率，本项不计分', 新开业天数)
      ELSE '整月A类骑手完成单量/A类骑手出勤人天；X=' || COALESCE(printf('%.2f', ae_target), 'NULL')
           || '，0/80/100 分档=X*0.96/X*0.98/X' END
  FROM v

  UNION ALL
  -- 8. 配送主做功客诉率（负向，X/Y/Z 由灯塔下发）
  SELECT 站点编号, '配送主做功客诉率(进线口径)', '权重项', ksr,
    CASE
      WHEN ksr IS NULL OR kx IS NULL OR ky IS NULL OR kz IS NULL THEN NULL
      WHEN ksr >= kx THEN 0.0
      WHEN ksr >  ky THEN (kx - ksr) / (kx - ky) * 80
      WHEN ksr >  kz THEN 80.0 + (ky - ksr) / (ky - kz) * 20
      ELSE 100.0
    END,
    '配送主做功工单量/推配送订单；0/80/100 分档（灯塔下发）='
      || COALESCE(printf('%.4f', kx), 'NULL') || '/'
      || COALESCE(printf('%.4f', ky), 'NULL') || '/'
      || COALESCE(printf('%.4f', kz), 'NULL')
  FROM v

  UNION ALL
  -- 9. 虚假点送达（负向）
  SELECT 站点编号, '虚假点送达', '权重项', fake_rate,
    CASE
      WHEN fake_rate IS NULL    THEN NULL
      WHEN fake_rate >= 0.0024  THEN 0.0
      WHEN fake_rate >  0.0020  THEN (0.0024 - fake_rate) / (0.0024 - 0.0020) * 80
      WHEN fake_rate >  0.0016  THEN 80.0 + (0.0020 - fake_rate) / (0.0020 - 0.0016) * 20
      ELSE 100.0
    END,
    '虚假点送达单量/配送完成单量；0/80/100 分档=0.24%/0.20%/0.16%'
  FROM v

  UNION ALL
  -- 10. 全距离段单均配送时长（调分，[-5,5]）
  SELECT 站点编号, '全距离段单均配送时长', '调分项', dfull,
    CASE
      WHEN dfull IS NULL OR tfull IS NULL THEN NULL
      WHEN dfull >= tfull * 1.15 THEN -5.0
      WHEN dfull >  tfull * 1.05 THEN (dfull - tfull * 1.05) / (tfull * 1.15 - tfull * 1.05) * (-5)
      WHEN dfull >  tfull        THEN (1 - (dfull - tfull) / (tfull * 1.05 - tfull)) * 5
      ELSE 5.0
    END,
    '底线值=目标*1.15、门槛值=目标*1.05、目标值=' || COALESCE(printf('%.4f', tfull), 'NULL')
      || '；>=底线-5，<=目标+5，区间内线性'
  FROM v

  UNION ALL
  -- 11. 骑手行为异常率（调分，[-5,5]；门槛0.032%/目标0.024%/卓越0.016%）
  SELECT 站点编号, '骑手行为异常率', '调分项', behav,
    CASE
      WHEN behav IS NULL     THEN NULL
      WHEN behav >= 0.00032  THEN -5.0
      WHEN behav >  0.00024  THEN -5.0 * (behav - 0.00024) / (0.00032 - 0.00024)
      WHEN behav >  0.00016  THEN 5.0 * (0.00024 - behav) / (0.00024 - 0.00016)
      ELSE 5.0
    END,
    '行为类客诉单量/推配送订单；>0.032% 得-5，（0.024%,0.032%] 线性(-5,0]，（0.016%,0.024%] 线性(0,5]，<=0.016% 得+5'
  FROM v

  UNION ALL
  -- 12. 配送原因取消订单占比（调分，[-10,0]；按日考核，占比>0.100% 每日扣2分，最多扣10分）
  SELECT v.站点编号, '配送原因取消订单占比', '调分项', cd.month_rate,
    -1.0 * MIN(10.0, 2.0 * COALESCE(cd.bad_days, 0)),
    printf('月累计占比=配送原因取消订单/推配送订单；占比>0.100%% 的天数=%s，每日扣2分（当月上限10分）',
           COALESCE(cd.bad_days, 0))
  FROM v LEFT JOIN cancel_days cd ON cd.站点编号 = v.站点编号

  UNION ALL
  -- 13. 安全管理（调分，[-5,5]；闯红灯率/逆行率/路口超速率/戴盔率各±1.25）
  SELECT v.站点编号, '安全管理', '调分项', NULL, sa.得分,
    '闯红灯率/逆行率/路口超速率/戴盔率四项各按挑战/目标/门槛/改善值计±1.25；明细（本月达成(指标得分)）：'
      || COALESCE(sa.明细, '无')
  FROM v LEFT JOIN safety_agg sa ON sa.站点编号 = v.站点编号

  UNION ALL
  -- 14. 薪资工单无效关单次数（调分，[-10,0]，每次-1）
  SELECT 站点编号, '薪资工单无效关单次数', '调分项', salary_n,
    -1.0 * MIN(10.0, salary_n),
    printf('无效关单次数=%s，每次扣1分，最低-10分', salary_n)
  FROM v

  UNION ALL
  -- 15. 筹建站员工地推试点（调分，[0,2]；蓄客新客每满30单+0.1，上限2分）
  SELECT 站点编号, '筹建站员工地推试点', '调分项', promo_n,
    MIN(2.0, CAST(CAST(promo_n AS INTEGER) / 30 AS INTEGER) * 0.1),
    printf('蓄客新客下单量=%s，每满30单+0.1分，上限2分；路区拉新人数=%s（原文为每路区>=10人门槛，数据仅站点合计，未参与计分）',
           promo_n, lq_n)
  FROM v

  UNION ALL
  -- 16. 配送刷单量（调级项，不赋分）
  SELECT 站点编号, '配送刷单量', '调级项', brush_n, NULL,
    CASE
      WHEN brush_n >= 100 THEN '触发：站点排名降至极差（X>=100）'
      WHEN brush_n >= 50  THEN '触发：站点排名降1级（50<=X<100）'
      ELSE '未触发（X<50）'
    END
  FROM v

  UNION ALL
  -- 17. 虚假补时单量（调级项，不赋分）
  SELECT 站点编号, '虚假补时单量', '调级项', fakeadd_n, NULL,
    CASE
      WHEN fakeadd_n >= 200 THEN '触发：站点排名降至极差（X>=200）'
      WHEN fakeadd_n >= 100 THEN '触发：站点排名降1级（100<=X<200）'
      ELSE '未触发（X<100）'
    END
  FROM v
)
INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT 站点编号, 考核项, 类别, 达成值, 得分, 说明 FROM scored;

-- 总分：权重项得分 = Σ(得分×权重)/100；调分合计 = Σ调分项得分；总分 = 两者之和
WITH totals_calc AS (
  SELECT s."站点编号" AS 站点编号,
         SUM(CASE WHEN i.类别 = '权重项' THEN
               i.得分 * CASE
                 WHEN s."新开业天数" IS NOT NULL AND s."新开业天数" <= 60 THEN
                   CASE i.考核项
                     WHEN 'A类骑手完单占比' THEN 0.0
                     WHEN 'A类骑手人效'     THEN 0.0
                     WHEN '排班产能满足率'  THEN 20.0
                     WHEN '排班出勤准确率'  THEN 20.0
                     WHEN '配送主做功客诉率(进线口径)' THEN 20.0
                     ELSE 10.0 END
                 ELSE CASE i.考核项
                     WHEN '配送主做功客诉率(进线口径)' THEN 20.0
                     ELSE 10.0 END
               END
             ELSE 0 END) / 100.0 AS 权重项得分,
         SUM(CASE WHEN i.类别 = '调分项' THEN COALESCE(i.得分, 0) ELSE 0 END) AS 调分合计,
         group_concat(CASE WHEN i.类别 IN ('权重项','调分项') AND i.得分 IS NULL
                           THEN i.考核项 END, '、') AS 空项,
         group_concat(CASE WHEN i.类别 = '调级项' AND i.说明 LIKE '触发%'
                           THEN i.考核项 END, '、') AS 触发降级项
  FROM stations s
  JOIN item_scores i ON i.站点编号 = s."站点编号"
  GROUP BY s."站点编号"
)
INSERT INTO totals (站点编号, 权重项得分, 调分合计, 总分, 说明)
SELECT 站点编号,
       权重项得分,
       调分合计,
       COALESCE(权重项得分, 0) + COALESCE(调分合计, 0) AS 总分,
       '合成数据复算；权重项得分=Σ(得分×权重)/100，总分=权重项得分+调分合计'
         || CASE WHEN 空项 IS NOT NULL THEN '；得分为NULL未计入的项：' || 空项 ELSE '' END
         || CASE WHEN 触发降级项 IS NOT NULL THEN '；调级项触发：' || 触发降级项 ELSE '' END
FROM totals_calc
ORDER BY 站点编号;