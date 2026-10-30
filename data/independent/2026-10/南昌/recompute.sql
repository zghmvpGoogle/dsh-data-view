-- =====================================================================
-- 独立复算（合成数据）：考核项得分、权重项得分、调分合计、总分
-- 依据：当前目录 scheme.txt 七、考核内容（考核指标表 / 各项计分规则 / 调分项 / 调级项）
-- 输入：当前目录 data.db 的 stations（站点月度度量与灯塔下发目标）、days（逐日）
-- 输出：item_scores(站点编号, 考核项, 类别['权重项'|'调分项'|'调级项'], 达成值, 得分, 说明)
--       totals(站点编号, 权重项得分, 调分合计, 总分, 说明)
-- 说明：本文件只按方案原文独立计算，不引用任何外部系统或既有实现。
--      方案存在歧义/缺值处按 notes.md 的理解处理，均在本文件说明字段中注明。
--      权重项“得分”= 百分制得分（出勤准确率可达 120）× 分值/100；
--      调分项“得分”= 方案调分分值（元/分）。故 totals 权重项得分 = 该项 9 行得分之和。
-- =====================================================================
PRAGMA foreign_keys = OFF;

DROP TABLE IF EXISTS item_scores;
DROP TABLE IF EXISTS totals;

CREATE TABLE item_scores (
  站点编号 TEXT,
  考核项   TEXT,
  类别     TEXT,
  达成值   REAL,
  得分     REAL,
  说明     TEXT
);

CREATE TABLE totals (
  站点编号     TEXT,
  权重项得分   REAL,
  调分合计     REAL,
  总分         REAL,
  说明         TEXT
);

-- ---------------------------------------------------------------------
-- 1) 逐站基础度量与达成值
-- ---------------------------------------------------------------------
INSERT INTO item_scores
WITH
cn AS (                          -- 逐日：配送原因取消订单占比 > 目标值(0.100%) 的天数
  SELECT 站点编号,
         COUNT(*) AS n_days,
         SUM(CASE WHEN 配送原因取消订单 * 1.0 / 推配送订单 > 0.001 THEN 1 ELSE 0 END) AS cancel_days
    FROM days
   GROUP BY 站点编号
),
m AS (                           -- 达成值
  SELECT s.站点编号,
         s.站点难度,
         s.新老城,
         s.排名区域,
         s.推配送订单 * 1.0                                   AS push,
         s.配送完成单量 * 1.0                                  AS done,
         cn.n_days,
         cn.cancel_days,
         -- 4.2 复合严重超时率 = (8-30分*1 + 30-60分*3 + >=60分*10)/推配送订单
         (s.配送超时8至30分钟订单 * 1.0
          + s.配送超时30至60分钟订单 * 3.0
          + s.配送超时60分钟及以上订单 * 10.0) / s.推配送订单 AS cst_rate,
         -- 4.1 配送准时率 = (推配送订单 - 配送超时单量 - 未计入超时的虚假单量)/推配送订单
         --     4.1(3)③ 分子剔除虚假补时/虚假点送达/虚假刷单，数据以“未计入超时的虚假单量”列给出
         (s.推配送订单 - s.配送超时单量 - s.未计入超时的虚假单量) * 1.0
             / s.推配送订单                                   AS ontime_rate,
         -- 4.10 排班产能满足率 = 有效排班骑手数 / 需求人数
         --      需求人数 = min(推配送单量, 预估单量*1.05) / 站点安全人效
         s.有效排班骑手数 * 1.0
             / (MIN(s.推配送订单, s.预估单量 * 1.05) / s.站点安全人效) AS cap_rate,
         s.推配送订单 * 1.0 / s.预估单量                       AS order_ach_rate,
         -- 4.11 排班出勤准确率 = 有排班且考勤正常骑手数 / 有排班骑手数
         s.有排班且考勤正常骑手数 * 1.0 / s.有排班骑手数        AS att_rate,
         -- 4.6 A 类骑手完单占比 = 整月A类骑手完成单量 / 整月站点总完单
         s.整月A类骑手完成单量 * 1.0 / s.整月站点总完单         AS a_share_rate,
         -- 4.7 A 类骑手人效 = 整月A类骑手完成单量 / A类骑手出勤人天
         s.整月A类骑手完成单量 * 1.0 / s.A类骑手出勤人天        AS a_eff,
         -- 4.4 配送主做功客诉率 = 配送主做功工单量 / 推配送订单
         s.配送主做功工单量 * 1.0 / s.推配送订单               AS ks_rate,
         -- 4.5 虚假点送达率 = 虚假点送达单量 / 配送完成单量
         s.虚假点送达单量 * 1.0 / s.配送完成单量               AS fake_rate,
         -- 4.12 骑手行为异常率 = 行为类客诉单量 / 推配送订单
         s.行为类客诉单量 * 1.0 / s.推配送订单                 AS be_rate,
         -- 4.9 配送原因取消订单占比（月度）
         s.配送原因取消订单 * 1.0 / s.推配送订单               AS cancel_rate,
         s."2.1km以内订单的单均配送时长"                          AS km2,
         s."下发目标·2.1km以内单均配送时长·X"                     AS km2_x,
         s."全距离段订单的单均配送时长"                            AS full,
         s."下发目标·全距离段单均配送时长·X"                       AS full_x,
         s."下发目标·配送主做功客诉率(进线口径)·X"                  AS ks_x,
         s."下发目标·配送主做功客诉率(进线口径)·Y"                  AS ks_y,
         s."下发目标·配送主做功客诉率(进线口径)·Z"                  AS ks_z,
         s."下发目标·A类骑手完单占比·A"                            AS a_share_target,
         s."下发目标·A类骑手人效·X"                               AS a_eff_x,
         s.薪资工单无效关单次数                                  AS wage_cnt,
         s.路区拉新人数                                         AS ground_people,
         s.蓄客新客下单量                                       AS ground_orders,
         s.配送刷单量                                           AS brush_cnt,
         s.虚假补时单量                                         AS fake_ext_cnt,
         -- 4.8 安全管理 4 个子项：本月率
         s.闯红灯通过路口次数 * 1.0 / s.通过有灯路口次数          AS rb_now,
         s.逆行距离 * 1.0 / s.行驶距离                           AS nx_now,
         s.路口超速次数 * 1.0 / s.通过路口次数                   AS lk_now,
         s.护航戴盔合格骑手数 * 1.0 / s.护航采集骑手数            AS dh_now,
         -- 上月率
         s.上月·闯红灯通过路口次数 * 1.0 / s.上月·通过有灯路口次数 AS rb_last,
         s.上月·逆行距离 * 1.0 / s.上月·行驶距离                  AS nx_last,
         s.上月·路口超速次数 * 1.0 / s.上月·通过路口次数          AS lk_last,
         s.上月·护航戴盔合格骑手数 * 1.0 / s.上月·护航采集骑手数   AS dh_last
    FROM stations s
    JOIN cn ON cn.站点编号 = s.站点编号
),
sf AS (                          -- 4.8 安全管理：四个子项各自加分/扣分（每个子项 [-1.25, +1.25]）
  SELECT m.*,
         CASE WHEN m.rb_now <= 0.19 THEN 1.25
              WHEN m.rb_now <= 0.29 THEN 0.0
              WHEN (m.rb_last - m.rb_now) / m.rb_last >= 0.10 THEN 1.25
              WHEN (m.rb_last - m.rb_now) / m.rb_last >= 0.05 THEN 0.0
              ELSE -1.25 END AS s_rb,
         CASE WHEN m.nx_now <= 0.032 THEN 1.25
              WHEN m.nx_now <= 0.048 THEN 0.0
              WHEN (m.nx_last - m.nx_now) / m.nx_last >= 0.10 THEN 1.25
              WHEN (m.nx_last - m.nx_now) / m.nx_last >= 0.05 THEN 0.0
              ELSE -1.25 END AS s_nx,
         CASE WHEN m.lk_now <= 0.032 THEN 1.25
              WHEN m.lk_now <= 0.048 THEN 0.0
              WHEN (m.lk_last - m.lk_now) / m.lk_last >= 0.10 THEN 1.25
              WHEN (m.lk_last - m.lk_now) / m.lk_last >= 0.05 THEN 0.0
              ELSE -1.25 END AS s_lk,
         CASE WHEN m.dh_now >= 0.90 THEN 1.25
              WHEN m.dh_now >= 0.75 THEN 0.0
              WHEN (m.dh_now - m.dh_last) / m.dh_last >= 0.10 THEN 1.25
              WHEN (m.dh_now - m.dh_last) / m.dh_last >= 0.05 THEN 0.0
              ELSE -1.25 END AS s_dh
    FROM m
),
sc AS (                          -- 各考核项百分制得分 / 调分分值
  SELECT sf.*,
    -- 3.1 正向 + 4.3：0分=1.15X，80分=1.05X，100分=X（时长为负向，用负向公式）
    CASE WHEN km2 >= 1.15 * km2_x THEN 0.0
         WHEN km2 >  1.05 * km2_x THEN (1.15 * km2_x - km2) / (0.10 * km2_x) * 80.0
         WHEN km2 >  km2_x        THEN 80.0 + (1.05 * km2_x - km2) / (0.05 * km2_x) * 20.0
         ELSE 100.0 END AS s_km2,
    -- 3.2 负向：X=1.80%，Y=方案空缺（取 X 与 Z 中点 1.375%），Z=0.95%
    CASE WHEN cst_rate >= 0.018 THEN 0.0
         WHEN cst_rate >  0.01375 THEN (0.018 - cst_rate) / 0.00425 * 80.0
         WHEN cst_rate >  0.0095  THEN 80.0 + (0.01375 - cst_rate) / 0.00425 * 20.0
         ELSE 100.0 END AS s_cst,
    -- 3.1 正向：X=88.0%，Y=94.00%，Z=96.04%
    CASE WHEN ontime_rate <= 0.88   THEN 0.0
         WHEN ontime_rate <  0.94   THEN (ontime_rate - 0.88) / 0.06 * 80.0
         WHEN ontime_rate <  0.9604 THEN 80.0 + (ontime_rate - 0.94) / 0.0204 * 20.0
         ELSE 100.0 END AS s_ontime,
    -- 4.10 排班产能满足率：完成率<=80% 的站点按“达标”记满分；否则按老城/新城目标
    CASE WHEN sf.order_ach_rate <= 0.80 THEN 100.0
         WHEN sf.新老城 = '老城' THEN
              CASE WHEN cap_rate <= 0.90 THEN 0.0
                   WHEN cap_rate <  1.00 THEN (cap_rate - 0.90) / 0.10 * 80.0
                   WHEN cap_rate <  1.05 THEN 80.0 + (cap_rate - 1.00) / 0.05 * 20.0
                   ELSE 100.0 END
         ELSE
              CASE WHEN cap_rate <= 0.95 THEN 0.0
                   WHEN cap_rate <  1.05 THEN (cap_rate - 0.95) / 0.10 * 80.0
                   WHEN cap_rate <  1.10 THEN 80.0 + (cap_rate - 1.05) / 0.05 * 20.0
                   ELSE 100.0 END
         END AS s_cap,
    -- 4.11 排班出勤准确率：老城 0/80/100/120 = 90/93/95/97%，新城 = 85/88/90/93%
    CASE WHEN sf.新老城 = '老城' THEN
              CASE WHEN att_rate <= 0.90 THEN 0.0
                   WHEN att_rate <  0.93 THEN (att_rate - 0.90) / 0.03 * 80.0
                   WHEN att_rate <  0.95 THEN 80.0 + (att_rate - 0.93) / 0.02 * 20.0
                   WHEN att_rate <  0.97 THEN 100.0 + (att_rate - 0.95) / 0.02 * 20.0
                   ELSE 120.0 END
         ELSE
              CASE WHEN att_rate <= 0.85 THEN 0.0
                   WHEN att_rate <  0.88 THEN (att_rate - 0.85) / 0.03 * 80.0
                   WHEN att_rate <  0.90 THEN 80.0 + (att_rate - 0.88) / 0.02 * 20.0
                   WHEN att_rate <  0.93 THEN 100.0 + (att_rate - 0.90) / 0.03 * 20.0
                   ELSE 120.0 END
         END AS s_att,
    -- 4.6 A 类骑手完单占比：X<=A 时得分=达成率*100，X>A 时=100
    MIN(100.0, a_share_rate / a_share_target * 100.0) AS s_ashare,
    -- 4.7 A 类骑手人效：0/80/100 = 0.96X / 0.98X / X
    CASE WHEN a_eff <= 0.96 * a_eff_x THEN 0.0
         WHEN a_eff <  0.98 * a_eff_x THEN (a_eff - 0.96 * a_eff_x) / (0.02 * a_eff_x) * 80.0
         WHEN a_eff <  a_eff_x        THEN 80.0 + (a_eff - 0.98 * a_eff_x) / (0.02 * a_eff_x) * 20.0
         ELSE 100.0 END AS s_aeff,
    -- 3.2 负向：X/Y/Z 由灯塔按站下发
    CASE WHEN ks_rate >= ks_x THEN 0.0
         WHEN ks_rate >  ks_y THEN (ks_x - ks_rate) / (ks_x - ks_y) * 80.0
         WHEN ks_rate >  ks_z THEN 80.0 + (ks_y - ks_rate) / (ks_y - ks_z) * 20.0
         ELSE 100.0 END AS s_ks,
    -- 3.2 负向：X=0.24%，Y=0.20%，Z=0.16%
    CASE WHEN fake_rate >= 0.0024 THEN 0.0
         WHEN fake_rate >  0.0020 THEN (0.0024 - fake_rate) / 0.0004 * 80.0
         WHEN fake_rate >  0.0016 THEN 80.0 + (0.0020 - fake_rate) / 0.0004 * 20.0
         ELSE 100.0 END AS s_fake,
    -- 4.13 全距离段单均配送时长：a=1.15X 底线，b=1.05X 门槛，c=X 目标
    CASE WHEN full >= 1.15 * full_x THEN -5.0
         WHEN full >  1.05 * full_x THEN (full - 1.05 * full_x) / (0.10 * full_x) * (-5.0)
         WHEN full >  full_x        THEN (1.0 - (full - full_x) / (0.05 * full_x)) * 5.0
         ELSE 5.0 END AS s_full,
    -- 4.12 骑手行为异常率：门槛 0.032% / 目标 0.024% / 卓越 0.016%
    CASE WHEN be_rate > 0.00032 THEN -5.0
         WHEN be_rate > 0.00024 THEN -5.0 + (be_rate - 0.00032) / (0.00024 - 0.00032) * 5.0
         WHEN be_rate > 0.00016 THEN (be_rate - 0.00024) / (0.00016 - 0.00024) * 5.0
         ELSE 5.0 END AS s_be,
    -- 4.9 配送原因取消订单占比：日维度 > 0.100% 则每天 -2 分，月度封顶 -10 分
    -MIN(10.0, 2.0 * COALESCE(cancel_days, 0)) AS s_cancel,
    -- 4.8 安全管理：四个子项合计 [-5, 5]
    (s_rb + s_nx + s_lk + s_dh) AS s_safe,
    -- 4.17 薪资工单无效关单次数：每次 -1 分
    -1.0 * wage_cnt AS s_wage,
    -- 4.14 筹建站员工地推试点：路区拉新每区>=10人（门槛），蓄客每 30 单 +0.1，上限 2
    CASE WHEN ground_people >= 10
         THEN MIN(2.0, FLOOR(ground_orders / 30.0) * 0.1)
         ELSE 0.0 END AS s_ground
    FROM sf
)
-- ============================ 权重项（9 项，分值合计 100） ============================
SELECT 站点编号, '2.1km 以内单均配送时长', '权重项',
       ROUND(km2, 2),
       ROUND(s_km2 * 10.0 / 100.0, 2),
       printf('时长为负向指标：0分=1.15×X=%.2f分, 80分=1.05×X=%.2f分, 100分=X=%.2f分(灯塔下发); 百分制%.2f×分值10%%',
              1.15 * km2_x, 1.05 * km2_x, km2_x, s_km2)
  FROM sc
UNION ALL
SELECT 站点编号, '复合严重超时率', '权重项',
       ROUND(cst_rate, 6),
       ROUND(s_cst * 10.0 / 100.0, 2),
       printf('负向指标，达成=(8-30分×1+30-60分×3+≥60分×10)/推配送=(%d×1+%d×3+%d×10)/%d=%.4f%%; X=1.80%%(0分), Y方案表格空缺(0.80分档)按X/Z中点取1.375%%, Z=0.95%%(100分); 百分制%.2f×分值10%%',
              (SELECT 配送超时8至30分钟订单 FROM stations WHERE 站点编号 = sc.站点编号),
              (SELECT 配送超时30至60分钟订单 FROM stations WHERE 站点编号 = sc.站点编号),
              (SELECT 配送超时60分钟及以上订单 FROM stations WHERE 站点编号 = sc.站点编号),
              push, cst_rate * 100.0, s_cst)
  FROM sc
UNION ALL
SELECT 站点编号, '配送准时率', '权重项',
       ROUND(ontime_rate, 6),
       ROUND(s_ontime * 10.0 / 100.0, 2),
       printf('正向指标，达成=(推配送-配送超时单量-未计入超时的虚假单量)/推配送; X=88.0%%, Y=94.00%%, Z=96.04%%; 百分制%.2f×分值10%%', s_ontime)
  FROM sc
UNION ALL
SELECT 站点编号, '排班产能满足率', '权重项',
       ROUND(cap_rate, 6),
       ROUND(s_cap * 10.0 / 100.0, 2),
       printf('正向指标，达成=有效排班骑手数/需求人数，需求人数=min(推配送,%d×1.05)/安全人效%.2f=%.2f人; %s目标 0/80/100=%s; 百分制%.2f×分值10%%',
              (SELECT 预估单量 FROM stations WHERE 站点编号 = sc.站点编号),
              (SELECT 站点安全人效 FROM stations WHERE 站点编号 = sc.站点编号),
              MIN(push, (SELECT 预估单量 FROM stations WHERE 站点编号 = sc.站点编号) * 1.05) / (SELECT 站点安全人效 FROM stations WHERE 站点编号 = sc.站点编号),
              新老城,
              CASE WHEN 新老城 = '老城' THEN '90%/100%/105%' ELSE '95%/105%/110%' END,
              s_cap)
  || CASE WHEN order_ach_rate <= 0.80 THEN '；订单达成率(推配送/预估)<=80%，按达标记满分' ELSE '' END
  FROM sc
UNION ALL
SELECT 站点编号, '排班出勤准确率', '权重项',
       ROUND(att_rate, 6),
       ROUND(s_att * 10.0 / 100.0, 2),
       printf('正向指标，达成=有排班且考勤正常骑手数/有排班骑手数; %s目标 0/80/100/120=%s; 百分制%.2f×分值10%%（120分档对应12分）',
              新老城,
              CASE WHEN 新老城 = '老城' THEN '90%/93%/95%/97%' ELSE '85%/88%/90%/93%' END,
              s_att)
  FROM sc
UNION ALL
SELECT 站点编号, 'A 类骑手完单占比', '权重项',
       ROUND(a_share_rate, 6),
       ROUND(s_ashare * 10.0 / 100.0, 2),
       printf('正向指标，达成=整月A类骑手完成单量/整月站点总完单=%d/%d; 目标A=%.4f，X<A按达成率×100，X>=A记100分; 百分制%.2f×分值10%%',
              (SELECT 整月A类骑手完成单量 FROM stations WHERE 站点编号 = sc.站点编号),
              (SELECT 整月站点总完单 FROM stations WHERE 站点编号 = sc.站点编号),
              a_share_target, s_ashare)
  FROM sc
UNION ALL
SELECT 站点编号, 'A 类骑手人效', '权重项',
       ROUND(a_eff, 4),
       ROUND(s_aeff * 10.0 / 100.0, 2),
       printf('正向指标，达成=整月A类骑手完成单量/A类骑手出勤人天=%d/%d; 0/80/100档=0.96X/0.98X/X=%.2f/%.2f/%.2f; 百分制%.2f×分值10%%',
              (SELECT 整月A类骑手完成单量 FROM stations WHERE 站点编号 = sc.站点编号),
              (SELECT A类骑手出勤人天 FROM stations WHERE 站点编号 = sc.站点编号),
              0.96 * a_eff_x, 0.98 * a_eff_x, a_eff_x, s_aeff)
  FROM sc
UNION ALL
SELECT 站点编号, '配送主做功客诉率(进线口径)', '权重项',
       ROUND(ks_rate, 6),
       ROUND(s_ks * 20.0 / 100.0, 2),
       printf('负向指标，达成=配送主做功工单量/推配送=%d/%d; 灯塔按站下发 X=%.4f%%/Y=%.4f%%/Z=%.4f%%; 百分制%.2f×分值20%%',
              (SELECT 配送主做功工单量 FROM stations WHERE 站点编号 = sc.站点编号),
              push, ks_x * 100.0, ks_y * 100.0, ks_z * 100.0, s_ks)
  FROM sc
UNION ALL
SELECT 站点编号, '虚假点送达', '权重项',
       ROUND(fake_rate, 6),
       ROUND(s_fake * 10.0 / 100.0, 2),
       printf('负向指标，达成=虚假点送达单量/配送完成单量=%d/%d; X=0.24%%, Y=0.20%%, Z=0.16%%; 百分制%.2f×分值10%%',
              (SELECT 虚假点送达单量 FROM stations WHERE 站点编号 = sc.站点编号),
              (SELECT 配送完成单量 FROM stations WHERE 站点编号 = sc.站点编号),
              s_fake)
  FROM sc
-- ============================ 调分项（6 项） ============================
UNION ALL
SELECT 站点编号, '全距离段单均配送时长', '调分项',
       ROUND(full, 2),
       ROUND(s_full, 2),
       printf('a底线=1.15X=%.2f, b门槛=1.05X=%.2f, c目标=X=%.2f(灯塔下发); X>=a记-5, (b,a]线性扣分, (c,b]线性加分, X<=c记+5; 得分%.2f', 1.15 * full_x, 1.05 * full_x, full_x, s_full)
  FROM sc
UNION ALL
SELECT 站点编号, '骑手行为异常率', '调分项',
       ROUND(be_rate, 6),
       ROUND(s_be, 2),
       printf('负向，达成=行为类客诉单量/推配送=%d/%d; 门槛0.032%%/目标0.024%%/卓越0.016%%; 门槛以上-5, 目标-门槛线性(-5,0], 卓越-目标线性(0,5], 卓越以下+5; 得分%.2f',
              (SELECT 行为类客诉单量 FROM stations WHERE 站点编号 = sc.站点编号),
              push, s_be)
  FROM sc
UNION ALL
SELECT 站点编号, '配送原因取消订单占比', '调分项',
       ROUND(cancel_rate, 6),
       ROUND(s_cancel, 2),
       printf('负向，月度达成=配送原因取消订单/推配送=%d/%d=%.4f%%; 目标值0.100%%; 逐日达成>0.100%% 的天数=%d 天（共%d天），每天-2分，月度封顶-10分；得分%.2f',
              (SELECT 配送原因取消订单 FROM stations WHERE 站点编号 = sc.站点编号),
              push, cancel_rate * 100.0, COALESCE(cancel_days, 0), n_days, s_cancel)
  FROM sc
UNION ALL
SELECT 站点编号, '安全管理', '调分项',
       NULL,
       ROUND(s_safe, 2),
       printf('闯红灯率%.4f%%(挑战19%%/门槛29%%)得%.2f; 逆行率%.4f%%(3.2%%/4.8%%)得%.2f; 路口超速率%.4f%%(3.2%%/4.8%%)得%.2f; 戴盔率%.2f%%(挑战90%%/门槛75%%)得%.2f; 合计%.2f（各项达成挑战值或改善值达10%%加1.25，未达门槛且改善<5%%扣1.25，其余0）',
              rb_now * 100.0, s_rb, nx_now * 100.0, s_nx, lk_now * 100.0, s_lk, dh_now * 100.0, s_dh, s_safe)
  FROM sc
UNION ALL
SELECT 站点编号, '薪资工单无效关单次数', '调分项',
       wage_cnt,
       ROUND(s_wage, 2),
       printf('无效关单次数=%d，每个-1分; 得分%.2f', wage_cnt, s_wage)
  FROM sc
UNION ALL
SELECT 站点编号, '筹建站员工地推试点', '调分项',
       ground_orders,
       ROUND(s_ground, 2),
       printf('路区拉新人数=%d(门槛每路区>=10人)，蓄客新客下单量=%d；每30单+0.1分，上限2分; 得分%.2f',
              ground_people, ground_orders, s_ground)
  FROM sc
-- ============================ 调级项（2 项，不单独打分） ============================
UNION ALL
SELECT 站点编号, '配送刷单量', '调级项',
       brush_cnt,
       NULL,
       CASE WHEN brush_cnt >= 100 THEN printf('配送刷单量=%d，X>=100：站点排名降至极差（若已为极差则奖励清零且-0.1元/单）', brush_cnt)
            WHEN brush_cnt >= 50  THEN printf('配送刷单量=%d，50<=X<100：站点排名降1级（若已为极差则奖励清零且-0.1元/单）', brush_cnt)
            ELSE printf('配送刷单量=%d，未触发（X<50）', brush_cnt) END
  FROM sc
UNION ALL
SELECT 站点编号, '虚假补时单量', '调级项',
       fake_ext_cnt,
       NULL,
       CASE WHEN fake_ext_cnt >= 200 THEN printf('虚假补时单量=%d，X>=200：站点排名降至极差（若已为极差则奖励清零且-0.1元/单）', fake_ext_cnt)
            WHEN fake_ext_cnt >= 100 THEN printf('虚假补时单量=%d，100<=X<200：站点排名降1级（若已为极差则奖励清零且-0.1元/单）', fake_ext_cnt)
            ELSE printf('虚假补时单量=%d，未触发（X<100）', fake_ext_cnt) END
  FROM sc;

-- ---------------------------------------------------------------------
-- 2) 总分：总得分 = 权重项得分 + 调分项
-- ---------------------------------------------------------------------
INSERT INTO totals
SELECT 站点编号,
       ROUND(SUM(CASE WHEN 类别 = '权重项' THEN 得分 END), 2) AS 权重项得分,
       ROUND(SUM(CASE WHEN 类别 = '调分项' THEN 得分 END), 2) AS 调分合计,
       ROUND(ROUND(SUM(CASE WHEN 类别 = '权重项' THEN 得分 END), 2)
           + ROUND(SUM(CASE WHEN 类别 = '调分项' THEN 得分 END), 2), 2) AS 总分,
       '权重项得分=9项权重项折算得分之和（满分100，出勤准确率可达120→12分）；'
       || '调分合计=6项调分项之和；总分=权重项得分+调分合计（方案 七.1）；'
       || '调级项不计分，只影响 rating（见 grades.sql）'
  FROM item_scores
 GROUP BY 站点编号;