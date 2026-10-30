-- ============================================================================
-- 独立复算（合成数据）：按 scheme.txt 七、考核内容 计算各站点本月的考核项得分与总分
-- 结果表：item_scores / totals；中间表 base_metrics（供 grades.sql 复用）
-- 约定：比率类“达成值”存小数（0.0125 = 1.25%）；权重项“得分”= 分值 × 得分率/100；
--       调分项“得分”= 该项调分值；方案不考核的项 达成值/得分 均为 NULL 并在说明写明原因。
-- 适用区域：上海，不含测试站点（测试站点不考核本方案）。
-- ============================================================================

DROP TABLE IF EXISTS item_scores;
DROP TABLE IF EXISTS totals;
DROP TABLE IF EXISTS base_metrics;

-- ---------------------------------------------------------------------------
-- 中间表：达成值、档位值、得分率、折算得分
-- ---------------------------------------------------------------------------
CREATE TABLE base_metrics AS
SELECT
  站点编号, 难度, 分组, 新老城, 站点类型, 新开业天数, 单量, 推配, 取消单量,
  排班免考, A类免考, 超目标天数, 取消扣分,
  安全人效, 有效排班骑手数,
  v_2km, t_2km,
  v_hh,
  v_on,
  v_cap, cap_a, cap_b, cap_c, cap_need,
  v_att, att_a, att_b, att_c, att_d,
  v_a, a_target,
  v_eff, eff_x, eff_a, eff_b, eff_c,
  v_comp, comp_x, comp_y, comp_z,
  v_fake, fake_x, fake_y, fake_z,
  v_dist, dist_a, dist_b, dist_c,
  v_behav, beh_x, beh_y, beh_z,
  v_red, v_rev, v_speed, v_helmet,
  m_red, m_rev, m_speed, m_helmet,
  薪资次数, 路区拉新, 蓄客下单, 刷单量, 补时量,
  sc_2km, sc_hh, sc_on, sc_cap, sc_att, sc_a, sc_eff, sc_comp, sc_fake,
  sc_dist, sc_behav, sc_red, sc_rev, sc_speed, sc_helmet,
  pts_2km, pts_hh, pts_on, pts_cap, pts_att, pts_a, pts_eff, pts_comp, pts_fake,
  pts_dist, pts_behav, pts_cancel, pts_safe, pts_salary, pts_promo,
  pts_cap_max, pts_att_max
FROM (
  SELECT
    r.*,
    -- 权重项折算得分 = 得分率 × 分值 / 100
    ROUND(sc_2km  *  10 / 100.0, 4) AS pts_2km,
    ROUND(sc_hh   *  10 / 100.0, 4) AS pts_hh,
    ROUND(sc_on   *  10 / 100.0, 4) AS pts_on,
    ROUND(sc_cap  * pts_cap_max / 100.0, 4) AS pts_cap,
    ROUND(sc_att  * pts_att_max / 100.0, 4) AS pts_att,
    ROUND(sc_a    *  10 / 100.0, 4) AS pts_a,
    ROUND(sc_eff  *  10 / 100.0, 4) AS pts_eff,
    ROUND(sc_comp *  20 / 100.0, 4) AS pts_comp,
    ROUND(sc_fake *  10 / 100.0, 4) AS pts_fake,
    -- 调分项
    ROUND(sc_dist, 4) AS pts_dist,
    ROUND(sc_behav, 4) AS pts_behav,
    取消扣分 AS pts_cancel,
    -- 4.8 安全管理：4 项子指标合计，区间 [-5,5]
    MAX(-5, MIN(5,
      COALESCE(sc_red,0) + COALESCE(sc_rev,0) + COALESCE(sc_speed,0) + COALESCE(sc_helmet,0))) AS pts_safe,
    -- 4.17 薪资工单无效关单次数：每次 -1，区间 [-10,0]
    MAX(-10, MIN(0, -薪资次数)) AS pts_salary,
    -- 4.14 筹建站员工地推试点：路区拉新每区 ≥10 人为门槛，蓄客新客每 30 单 +0.1，上限 2
    CASE WHEN 路区拉新 < 10 THEN 0
         ELSE MIN(2, ROUND(CAST(蓄客下单/30 AS INTEGER)*0.1, 4)) END AS pts_promo
  FROM (
    SELECT
      r0.*,
      -- 3.1 正向指标（配送准时率）：≤X 0 分，=Y 80 分，≥Z 100 分，区间等比例
      CASE WHEN v_on IS NULL THEN NULL
           WHEN v_on <= 0.8800 THEN 0
           WHEN v_on >= 0.9604 THEN 100
           WHEN v_on <= 0.9400 THEN (v_on-0.8800)/(0.9400-0.8800)*80
           ELSE 80+(v_on-0.9400)/(0.9604-0.9400)*20 END AS sc_on,
      -- 4.3 2.1km 以内单均配送时长：0 分档 = X*1.15、80 分档 = X*1.05、100 分档 = X
      CASE WHEN v_2km IS NULL OR t_2km IS NULL THEN NULL
           WHEN v_2km >= t_2km*1.15 THEN 0
           WHEN v_2km <= t_2km THEN 100
           WHEN v_2km >= t_2km*1.05 THEN (t_2km*1.15-v_2km)/(t_2km*1.15-t_2km*1.05)*80
           ELSE 80+(t_2km*1.05-v_2km)/(t_2km*1.05-t_2km)*20 END AS sc_2km,
      -- 4.2 复合严重超时率（负向）：门槛 1.80% 0 分、卓越 0.95% 100 分，方案未给 80 分档 → 两点线性
      CASE WHEN v_hh IS NULL THEN NULL
           WHEN v_hh >= 0.0180 THEN 0
           WHEN v_hh <= 0.0095 THEN 100
           ELSE (0.0180-v_hh)/(0.0180-0.0095)*100 END AS sc_hh,
      -- 4.10 排班产能满足率：(a,b] → 0~80，(b,c] → 80~100，>c 100
      CASE WHEN 排班免考 = 1 OR v_cap IS NULL THEN NULL
           WHEN v_cap <= cap_a THEN 0
           WHEN v_cap <= cap_b THEN (v_cap-cap_a)/(cap_b-cap_a)*80
           WHEN v_cap <= cap_c THEN 80+(v_cap-cap_b)/(cap_c-cap_b)*20
           ELSE 100 END AS sc_cap,
      -- 4.11 排班出勤准确率：四档 a/b/c/d，最高 120 分
      CASE WHEN 排班免考 = 1 OR v_att IS NULL THEN NULL
           WHEN v_att <= att_a THEN 0
           WHEN v_att <= att_b THEN (v_att-att_a)/(att_b-att_a)*80
           WHEN v_att <= att_c THEN 80+(v_att-att_b)/(att_c-att_b)*20
           WHEN v_att <= att_d THEN 100+(v_att-att_c)/(att_d-att_c)*20
           ELSE 120 END AS sc_att,
      -- 4.6 A 类骑手完单占比：X≥A → 100，X<A → 达成率*100（达成率 = X/A）
      CASE WHEN A类免考 = 1 OR v_a IS NULL OR a_target IS NULL THEN NULL
           WHEN v_a >= a_target THEN 100
           ELSE v_a/a_target*100 END AS sc_a,
      -- 4.7 A 类骑手人效：0.96X / 0.98X / X 三档
      CASE WHEN A类免考 = 1 OR v_eff IS NULL OR eff_x IS NULL THEN NULL
           WHEN v_eff <= eff_a THEN 0
           WHEN v_eff <= eff_b THEN (v_eff-eff_a)/(eff_b-eff_a)*80
           WHEN v_eff <= eff_c THEN 80+(v_eff-eff_b)/(eff_c-eff_b)*20
           ELSE 100 END AS sc_eff,
      -- 4.4 配送主做功客诉率（负向，X>Y>Z）
      CASE WHEN v_comp IS NULL THEN NULL
           WHEN v_comp >= comp_x THEN 0
           WHEN v_comp <= comp_z THEN 100
           WHEN v_comp >= comp_y THEN (comp_x-v_comp)/(comp_x-comp_y)*80
           ELSE 80+(comp_y-v_comp)/(comp_y-comp_z)*20 END AS sc_comp,
      -- 4.5 虚假点送达率（负向，X>Y>Z）
      CASE WHEN v_fake IS NULL THEN NULL
           WHEN v_fake >= fake_x THEN 0
           WHEN v_fake <= fake_z THEN 100
           WHEN v_fake >= fake_y THEN (fake_x-v_fake)/(fake_x-fake_y)*80
           ELSE 80+(fake_y-v_fake)/(fake_y-fake_z)*20 END AS sc_fake,
      -- 4.13 全距离段单均配送时长（调分 [-5,5]）
      CASE WHEN v_dist IS NULL OR dist_c IS NULL THEN NULL
           WHEN v_dist >= dist_a THEN -5
           WHEN v_dist > dist_b THEN (v_dist-dist_b)/(dist_a-dist_b)*(-5)
           WHEN v_dist > dist_c THEN (1-(v_dist-dist_c)/(dist_b-dist_c))*5
           ELSE 5 END AS sc_dist,
      -- 4.12 骑手行为异常率（调分 [-5,5]）
      CASE WHEN v_behav IS NULL THEN NULL
           WHEN v_behav > beh_x THEN -5
           WHEN v_behav > beh_y THEN (beh_x-v_behav)/(beh_x-beh_y)*(-5)
           WHEN v_behav > beh_z THEN (beh_y-v_behav)/(beh_y-beh_z)*5
           ELSE 5 END AS sc_behav,
      -- 4.8 安全管理子项：闯红灯率 / 逆行率 / 路口超速率（负向，挑战值 < 目标值 < 门槛值）
      CASE WHEN v_red IS NULL THEN NULL
           WHEN v_red <= 0.1900 THEN 1.25
           WHEN m_red > 0 AND (m_red-v_red)/m_red >= 0.10 THEN 1.25
           WHEN v_red <= 0.2900 THEN 0
           WHEN m_red > 0 AND (m_red-v_red)/m_red >= 0.05 THEN 0
           ELSE -1.25 END AS sc_red,
      CASE WHEN v_rev IS NULL THEN NULL
           WHEN v_rev <= 0.0320 THEN 1.25
           WHEN m_rev > 0 AND (m_rev-v_rev)/m_rev >= 0.10 THEN 1.25
           WHEN v_rev <= 0.0480 THEN 0
           WHEN m_rev > 0 AND (m_rev-v_rev)/m_rev >= 0.05 THEN 0
           ELSE -1.25 END AS sc_rev,
      CASE WHEN v_speed IS NULL THEN NULL
           WHEN v_speed <= 0.0320 THEN 1.25
           WHEN m_speed > 0 AND (m_speed-v_speed)/m_speed >= 0.10 THEN 1.25
           WHEN v_speed <= 0.0480 THEN 0
           WHEN m_speed > 0 AND (m_speed-v_speed)/m_speed >= 0.05 THEN 0
           ELSE -1.25 END AS sc_speed,
      -- 戴盔率（正向，挑战值 90% > 目标值 85% > 门槛值 75%，改善按涨幅）
      CASE WHEN v_helmet IS NULL THEN NULL
           WHEN v_helmet >= 0.9000 THEN 1.25
           WHEN m_helmet > 0 AND (v_helmet-m_helmet)/m_helmet >= 0.10 THEN 1.25
           WHEN v_helmet >= 0.7500 THEN 0
           WHEN m_helmet > 0 AND (v_helmet-m_helmet)/m_helmet >= 0.05 THEN 0
           ELSE -1.25 END AS sc_helmet
    FROM (
      SELECT
        r00.*,
        -- 4.10 档位（老城 90/100/105%，新城 95/105/110%）
        CASE WHEN r00.新老城 = '新城' THEN 0.95 ELSE 0.90 END AS cap_a,
        CASE WHEN r00.新老城 = '新城' THEN 1.05 ELSE 1.00 END AS cap_b,
        CASE WHEN r00.新老城 = '新城' THEN 1.10 ELSE 1.05 END AS cap_c,
        -- 4.11 档位（老城 90/93/95/97%，新城 85/88/90/93%）
        CASE WHEN r00.新老城 = '新城' THEN 0.85 ELSE 0.90 END AS att_a,
        CASE WHEN r00.新老城 = '新城' THEN 0.88 ELSE 0.93 END AS att_b,
        CASE WHEN r00.新老城 = '新城' THEN 0.90 ELSE 0.95 END AS att_c,
        CASE WHEN r00.新老城 = '新城' THEN 0.93 ELSE 0.97 END AS att_d,
        -- 4.7 A 类骑手人效档位：有效骑手人效
        r00.eff_x*0.96 AS eff_a,
        r00.eff_x*0.98 AS eff_b,
        r00.eff_x AS eff_c,
        -- 4.13 全距离段档位：底线 = 目标*1.15，门槛 = 目标*1.05，目标 = X
        r00.t_dist*1.15 AS dist_a,
        r00.t_dist*1.05 AS dist_b,
        r00.t_dist AS dist_c,
        -- 4.12 行为异常率档位
        0.00032 AS beh_x,
        0.00024 AS beh_y,
        0.00016 AS beh_z,
        -- 4.5 虚假点送达率档位
        0.0024 AS fake_x,
        0.0020 AS fake_y,
        0.0016 AS fake_z,
        -- 4.10 需求人数 = min(推配送单量, 预估单量*1.05) / 站点安全人效
        CASE WHEN r00.安全人效 > 0
             THEN MIN(r00.推配, r00.预估单量*1.05)/r00.安全人效 END AS cap_need,
        -- 权重项分值：新开站（60 天内）A 类两项共 10 分迁移到排班产能/排班出勤（各 +5）
        CASE WHEN r00.A类免考 = 1 THEN 15 ELSE 10 END AS pts_cap_max,
        CASE WHEN r00.A类免考 = 1 THEN 15 ELSE 10 END AS pts_att_max
      FROM (
        SELECT
          s."站点编号" AS 站点编号,
          s."站点难度" AS 难度,
          s."排名区域" AS 分组,
          s."新老城" AS 新老城,
          s."站点类型" AS 站点类型,
          s."新开业天数" AS 新开业天数,
          s."配送完成单量" AS 单量,
          s."推配送订单" AS 推配,
          s."预估单量" AS 预估单量,
          s."站点安全人效" AS 安全人效,
          s."有效排班骑手数" AS 有效排班骑手数,
          s."配送原因取消订单" AS 取消单量,
          CASE WHEN s."首日订单量超过门槛的日期" IS NOT NULL
                AND date(s."首日订单量超过门槛的日期", '+14 day') > '2026-10-31' THEN 1 ELSE 0 END AS 排班免考,
          CASE WHEN s."新开业天数" IS NOT NULL AND s."新开业天数" <= 60 THEN 1 ELSE 0 END AS A类免考,
          COALESCE(d.超目标天数, 0) AS 超目标天数,
          MAX(-10, MIN(0, -2*COALESCE(d.超目标天数, 0))) AS 取消扣分,
          -- 2.1km 以内单均配送时长
          s."2.1km以内订单的单均配送时长" AS v_2km,
          s."下发目标·2.1km以内单均配送时长·X" AS t_2km,
          -- 4.2 复合严重超时率 = (8-30分钟*1 + 30-60分钟*3 + ≥60分钟*10) / 推配送订单
          CASE WHEN s."推配送订单" > 0 THEN
            (COALESCE(s."配送超时8至30分钟订单",0) * 1.0
             + COALESCE(s."配送超时30至60分钟订单",0) * 3.0
             + COALESCE(s."配送超时60分钟及以上订单",0) * 10.0) / s."推配送订单" END AS v_hh,
          -- 4.1 配送准时率 = (推配送订单 - 配送超时单量 - 未计入超时的虚假单量) / 推配送订单
          CASE WHEN s."推配送订单" > 0 THEN
            (s."推配送订单" - COALESCE(s."配送超时单量",0) - COALESCE(s."未计入超时的虚假单量",0)) * 1.0
            / s."推配送订单" END AS v_on,
          -- 4.10 排班产能满足率 = 有效排班骑手数 / 需求人数
          CASE WHEN s."站点安全人效" > 0
               THEN s."有效排班骑手数" * 1.0
                    / (MIN(s."推配送订单", s."预估单量"*1.05)/s."站点安全人效") END AS v_cap,
          -- 4.11 排班出勤准确率 = 有排班且考勤正常骑手数 / 有排班骑手数
          CASE WHEN s."有排班骑手数" > 0
               THEN s."有排班且考勤正常骑手数" * 1.0 / s."有排班骑手数" END AS v_att,
          -- 4.6 A 类骑手完单占比 = 整月A类骑手完成单量 / 整月站点总完单
          CASE WHEN s."整月站点总完单" > 0
               THEN s."整月A类骑手完成单量" * 1.0 / s."整月站点总完单" END AS v_a,
          s."下发目标·A类骑手完单占比·A" AS a_target,
          -- 4.7 A 类骑手人效 = 整月A类骑手完成单量 / A类骑手出勤人天
          CASE WHEN s."A类骑手出勤人天" > 0
               THEN s."整月A类骑手完成单量" * 1.0 / s."A类骑手出勤人天" END AS v_eff,
          s."下发目标·A类骑手人效·X" AS eff_x,
          -- 4.4 配送主做功客诉率（进线口径） = 配送主做功工单量 / 推配单量
          CASE WHEN s."推配送订单" > 0
               THEN s."配送主做功工单量" * 1.0 / s."推配送订单" END AS v_comp,
          s."下发目标·配送主做功客诉率(进线口径)·X" AS comp_x,
          s."下发目标·配送主做功客诉率(进线口径)·Y" AS comp_y,
          s."下发目标·配送主做功客诉率(进线口径)·Z" AS comp_z,
          -- 4.5 虚假点送达率 = 虚假点送达单量 / 配送完成单量
          CASE WHEN s."配送完成单量" > 0
               THEN s."虚假点送达单量" * 1.0 / s."配送完成单量" END AS v_fake,
          -- 4.13 全距离段单均配送时长
          s."全距离段订单的单均配送时长" AS v_dist,
          s."下发目标·全距离段单均配送时长·X" AS t_dist,
          -- 4.12 骑手行为异常率 = 行为类客诉单量 / 推配送订单量
          CASE WHEN s."推配送订单" > 0
               THEN s."行为类客诉单量" * 1.0 / s."推配送订单" END AS v_behav,
          -- 4.8 安全管理四项达成值与上月值
          CASE WHEN s."通过有灯路口次数" > 0
               THEN s."闯红灯通过路口次数" * 1.0 / s."通过有灯路口次数" END AS v_red,
          CASE WHEN s."行驶距离" > 0 THEN s."逆行距离" * 1.0 / s."行驶距离" END AS v_rev,
          CASE WHEN s."通过路口次数" > 0
               THEN s."路口超速次数" * 1.0 / s."通过路口次数" END AS v_speed,
          CASE WHEN s."护航采集骑手数" > 0
               THEN s."护航戴盔合格骑手数" * 1.0 / s."护航采集骑手数" END AS v_helmet,
          CASE WHEN s."上月·通过有灯路口次数" > 0
               THEN s."上月·闯红灯通过路口次数" * 1.0 / s."上月·通过有灯路口次数" END AS m_red,
          CASE WHEN s."上月·行驶距离" > 0
               THEN s."上月·逆行距离" * 1.0 / s."上月·行驶距离" END AS m_rev,
          CASE WHEN s."上月·通过路口次数" > 0
               THEN s."上月·路口超速次数" * 1.0 / s."上月·通过路口次数" END AS m_speed,
          CASE WHEN s."上月·护航采集骑手数" > 0
               THEN s."上月·护航戴盔合格骑手数" * 1.0 / s."上月·护航采集骑手数" END AS m_helmet,
          -- 4.17 / 4.14 / 4.15 / 4.16
          s."薪资工单无效关单次数" AS 薪资次数,
          s."路区拉新人数" AS 路区拉新,
          s."蓄客新客下单量" AS 蓄客下单,
          s."配送刷单量" AS 刷单量,
          s."虚假补时单量" AS 补时量
        FROM stations s
        LEFT JOIN (
          -- 4.9 日维度：占比 > 目标值（0.100%）的天数
          SELECT 站点编号,
                 SUM(CASE WHEN "推配送订单" > 0
                            AND 1.0*"配送原因取消订单"/"推配送订单" > 0.001 THEN 1 ELSE 0 END) AS 超目标天数
          FROM days GROUP BY 站点编号
        ) d ON d.站点编号 = s."站点编号"
      ) r00
    ) r0
  ) r
) zz;

-- ---------------------------------------------------------------------------
-- 考核项得分明细
-- ---------------------------------------------------------------------------
CREATE TABLE item_scores (
  站点编号 TEXT,
  考核项 TEXT,
  类别 TEXT,
  达成值 REAL,
  得分 REAL,
  说明 TEXT
);

-- 权重项 1：2.1km 以内单均配送时长（10 分）
INSERT INTO item_scores
SELECT 站点编号, '2.1km 以内单均配送时长', '权重项', ROUND(v_2km,4), pts_2km,
  printf('达成值 %.2f 分钟（非恶劣天气 2.1km 以内单均配送时长）；目标 X=%.2f，0 分档 X*1.15=%.2f、80 分档 X*1.05=%.2f、100 分档=X=%.2f；得分率 %.1f%%，分值 10 分',
         v_2km, t_2km, t_2km*1.15, t_2km*1.05, t_2km, sc_2km)
FROM base_metrics;

-- 权重项 2：复合严重超时率（10 分）
INSERT INTO item_scores
SELECT 站点编号, '复合严重超时率', '权重项', ROUND(v_hh,6), pts_hh,
  printf('达成值 %.4f%%（(超时8-30分钟×1+超时30-60分钟×3+超时≥60分钟×10)/推配送订单）；门槛 0 分档 1.80%%，卓越 100 分档 0.95%%，方案未给 80 分档目标值，按门槛—卓越两点线性计分；得分率 %.1f%%，分值 10 分',
         v_hh*100, sc_hh)
FROM base_metrics;

-- 权重项 3：配送准时率（10 分）
INSERT INTO item_scores
SELECT 站点编号, '配送准时率', '权重项', ROUND(v_on,6), pts_on,
  printf('达成值 %.4f%%（(推配送订单−配送超时单量−未计入超时的虚假单量)/推配送订单）；0 分档 88.00%%，80 分档 94.00%%，100 分档 96.04%%；得分率 %.1f%%，分值 10 分',
         v_on*100, sc_on)
FROM base_metrics;

-- 权重项 4：排班产能满足率（10 分；新开站 14 天内免考）
INSERT INTO item_scores
SELECT 站点编号, '排班产能满足率', '权重项',
  CASE WHEN 排班免考 = 1 THEN NULL ELSE ROUND(v_cap,6) END,
  pts_cap,
  CASE WHEN 排班免考 = 1 THEN
    printf('免考：新开站自首日订单量>50 单起 14 天内不考核本项（4.10(3)①），14 天覆盖本月全月；得分记 NULL')
  WHEN v_cap IS NULL THEN '数据不足，未计算'
  ELSE printf('达成值 %.4f%%（有效排班骑手数 %.0f / 需求人数 %.2f，需求人数 = min(推配送订单, 预估单量×1.05)/站点安全人效 %.2f）；%s档位 0 分 %.0f%%、80 分 %.0f%%、100 分 %.0f%%；得分率 %.1f%%，分值 %.0f 分',
         v_cap*100, 有效排班骑手数, cap_need, 安全人效, 新老城, cap_a*100, cap_b*100, cap_c*100, sc_cap, pts_cap_max) END
FROM base_metrics;

-- 权重项 5：排班出勤准确率（10 分，最高 120 分；新开站 14 天内免考）
INSERT INTO item_scores
SELECT 站点编号, '排班出勤准确率', '权重项',
  CASE WHEN 排班免考 = 1 THEN NULL ELSE ROUND(v_att,6) END,
  pts_att,
  CASE WHEN 排班免考 = 1 THEN
    printf('免考：新开站自首日订单量>50 单起 14 天内不考核本项（4.11(2)⑤），14 天覆盖本月全月；得分记 NULL')
  WHEN v_att IS NULL THEN '数据不足，未计算'
  ELSE printf('达成值 %.4f%%（有排班且考勤正常骑手数/有排班骑手数）；%s档位 0 分 %.0f%%、80 分 %.0f%%、100 分 %.0f%%、120 分 %.0f%%；得分率 %.1f%%，分值 %.0f 分',
         v_att*100, 新老城, att_a*100, att_b*100, att_c*100, att_d*100, sc_att, pts_att_max) END
FROM base_metrics;

-- 权重项 6：A 类骑手完单占比（10 分；新开站 60 天内权重迁移、不考核）
INSERT INTO item_scores
SELECT 站点编号, 'A 类骑手完单占比', '权重项',
  CASE WHEN A类免考 = 1 THEN NULL ELSE ROUND(v_a,6) END,
  pts_a,
  CASE WHEN A类免考 = 1 THEN
    printf('免考：新开站 60 天以内无核心运力目标，按 4.6(4) 相关权重（5%%）迁移至排班产能满足率，本项不考核；得分记 NULL')
  ELSE printf('达成值 %.4f%%（整月A类骑手完成单量/整月站点总完单）；目标值 A=%.2f%%，X<A 时得分率=X/A×100，X≥A 时 100%%；得分率 %.1f%%，分值 10 分',
         v_a*100, a_target*100, sc_a) END
FROM base_metrics;

-- 权重项 7：A 类骑手人效（10 分；新开站 60 天内权重迁移、不考核）
INSERT INTO item_scores
SELECT 站点编号, 'A 类骑手人效', '权重项',
  CASE WHEN A类免考 = 1 THEN NULL ELSE ROUND(v_eff,4) END,
  pts_eff,
  CASE WHEN A类免考 = 1 THEN
    printf('免考：新开站 60 天以内无核心运力目标，按 4.7(4) 相关权重（5%%）迁移至排班出勤准确率，本项不考核；得分记 NULL')
  ELSE printf('达成值 %.2f 单/人天（整月A类骑手完成单量/A类骑手出勤人天）；目标 X=%.2f，0 分档 0.96X=%.2f、80 分档 0.98X=%.2f、100 分档 X=%.2f；得分率 %.1f%%，分值 10 分',
         v_eff, eff_x, eff_a, eff_b, eff_c, sc_eff) END
FROM base_metrics;

-- 权重项 8：配送主做功客诉率(进线口径)（20 分）
INSERT INTO item_scores
SELECT 站点编号, '配送主做功客诉率(进线口径)', '权重项', ROUND(v_comp,6), pts_comp,
  printf('达成值 %.4f%%（配送主做功工单量/推配单量）；灯塔目标 0 分档 X=%.2f%%、80 分档 Y=%.2f%%、100 分档 Z=%.2f%%；得分率 %.1f%%，分值 20 分',
         v_comp*100, comp_x*100, comp_y*100, comp_z*100, sc_comp)
FROM base_metrics;

-- 权重项 9：虚假点送达（10 分）
INSERT INTO item_scores
SELECT 站点编号, '虚假点送达', '权重项', ROUND(v_fake,6), pts_fake,
  printf('达成值 %.4f%%（虚假点送达单量/配送完成单量）；0 分档 0.24%%、80 分档 0.20%%、100 分档 0.16%%；得分率 %.1f%%，分值 10 分',
         v_fake*100, sc_fake)
FROM base_metrics;

-- 调分项 1：全距离段单均配送时长（[-5,5]）
INSERT INTO item_scores
SELECT 站点编号, '全距离段单均配送时长', '调分项', ROUND(v_dist,4), pts_dist,
  printf('达成值 %.2f 分钟（非恶劣天气全距离段单均配送时长）；目标 X=%.2f，底线值 X*1.15=%.2f（≥扣满 -5）、门槛值 X*1.05=%.2f，区间线性；得分 %.2f',
         v_dist, dist_c, dist_a, dist_b, sc_dist)
FROM base_metrics;

-- 调分项 2：骑手行为异常率（[-5,5]）
INSERT INTO item_scores
SELECT 站点编号, '骑手行为异常率', '调分项', ROUND(v_behav,6), pts_behav,
  printf('达成值 %.4f%%（行为类客诉单量/推配送订单量，月度）；卓越值 0.016%% 得 +5、目标值 0.024%% 得 0、门槛值 0.032%% 得 -5，区间线性；得分 %.2f',
         v_behav*100, sc_behav)
FROM base_metrics;

-- 调分项 3：配送原因取消订单占比（[-10,0]，按日考核）
INSERT INTO item_scores
SELECT 站点编号, '配送原因取消订单占比', '调分项',
  ROUND(CASE WHEN 推配 > 0 THEN 取消单量*1.0/推配 END,6), pts_cancel,
  printf('达成值 %.4f%%（本月配送原因取消订单/推配送订单）；按日考核：日占比>目标值 0.100%% 的天数 %d 天、每天扣 2 分、上限 10 分，合计 %.0f 分',
         CASE WHEN 推配 > 0 THEN 取消单量*100.0/推配 ELSE NULL END, 超目标天数, pts_cancel)
FROM base_metrics;

-- 调分项 4：安全管理（[-5,5]，四项各 ±1.25）
INSERT INTO item_scores
SELECT 站点编号, '安全管理', '调分项',
  round(100*v_red,2)||'/'||round(100*v_rev,2)||'/'||round(100*v_speed,2)||'/'||round(100*v_helmet,2),
  pts_safe,
  printf('闯红灯率 %.2f%%（上月 %s，挑战值 19%%/目标值 24%%/门槛值 29%%）得分 %s；逆行率 %.2f%%（上月 %s，挑战值 3.2%%/目标值 4%%/门槛值 4.8%%）得分 %s；路口超速率 %.2f%%（上月 %s，挑战值 3.2%%/目标值 4%%/门槛值 4.8%%）得分 %s；戴盔率 %.2f%%（上月 %s，挑战值 90%%/目标值 85%%/门槛值 75%%）得分 %s；合计 %.2f（区间 [-5,5]）',
    v_red*100, CASE WHEN m_red IS NULL THEN '无上月数据' ELSE printf('%.2f%%', m_red*100) END, COALESCE(printf('%.2f', sc_red),'无数据'),
    v_rev*100, CASE WHEN m_rev IS NULL THEN '无上月数据' ELSE printf('%.2f%%', m_rev*100) END, COALESCE(printf('%.2f', sc_rev),'无数据'),
    v_speed*100, CASE WHEN m_speed IS NULL THEN '无上月数据' ELSE printf('%.2f%%', m_speed*100) END, COALESCE(printf('%.2f', sc_speed),'无数据'),
    v_helmet*100, CASE WHEN m_helmet IS NULL THEN '无上月数据' ELSE printf('%.2f%%', m_helmet*100) END, COALESCE(printf('%.2f', sc_helmet),'无数据'),
    pts_safe)
FROM base_metrics;

-- 调分项 5：薪资工单无效关单次数（[-10,0]）
INSERT INTO item_scores
SELECT 站点编号, '薪资工单无效关单次数', '调分项', 薪资次数*1.0, pts_salary,
  printf('无效关单 %d 次（首月考核 1-28 日数据；无效关单 = 关单超 48 小时/重复工单/不满意工单），每次 -1 分，区间 [-10,0]；得分 %.0f',
         薪资次数, pts_salary)
FROM base_metrics;

-- 调分项 6：筹建站员工地推试点（[0,2]）
INSERT INTO item_scores
SELECT 站点编号, '筹建站员工地推试点', '调分项', 蓄客下单*1.0, pts_promo,
  printf('蓄客新客下单量 %d 单（每完成 30 单 +0.1 分，上限 2 分）；路区拉新人数 %d 人%s；得分 %.2f',
         蓄客下单, 路区拉新,
         CASE WHEN 路区拉新 < 10 THEN '，未达每路区 ≥10 人门槛，不计激励' ELSE '，达到每路区 ≥10 人门槛' END,
         pts_promo)
FROM base_metrics;

-- 调级项 1：配送刷单量（不打分）
INSERT INTO item_scores
SELECT 站点编号, '配送刷单量', '调级项', 刷单量*1.0, NULL,
  CASE WHEN 刷单量 >= 100 THEN printf('本月配送刷单量 %d 单，≥100：站点排名降至极差（已是极差则奖励清零且 -0.1 元/单）', 刷单量)
       WHEN 刷单量 >= 50  THEN printf('本月配送刷单量 %d 单，50≤X<100：站点排名降 1 级（已是极差则奖励清零且 -0.1 元/单）', 刷单量)
       ELSE printf('本月配送刷单量 %d 单，未触发降级（50≤X<100 降 1 级，X≥100 降至极差）', 刷单量) END
FROM base_metrics;

-- 调级项 2：虚假补时单量（不打分）
INSERT INTO item_scores
SELECT 站点编号, '虚假补时单量', '调级项', 补时量*1.0, NULL,
  CASE WHEN 补时量 >= 200 THEN printf('本月虚假补时单量 %d 单，≥200：站点排名降至极差（已是极差则奖励清零且 -0.1 元/单）', 补时量)
       WHEN 补时量 >= 100 THEN printf('本月虚假补时单量 %d 单，100≤X<200：站点排名降 1 级（已是极差则奖励清零且 -0.1 元/单）', 补时量)
       ELSE printf('本月虚假补时单量 %d 单，未触发降级（100≤X<200 降 1 级，X≥200 降至极差）', 补时量) END
FROM base_metrics;

-- 测试站点：本方案不适用，全部考核项不考核
UPDATE item_scores
   SET 达成值 = NULL, 得分 = NULL,
       说明 = '测试站点：方案（三、适用区域）明确“不包含测试站点，测试站点考核方案单独制定”，本方案不适用，不考核'
 WHERE 站点编号 IN (SELECT 站点编号 FROM base_metrics WHERE 站点类型 = '测试站点');

-- ---------------------------------------------------------------------------
-- 总分：总得分 = 权重项得分 + 调分项
-- ---------------------------------------------------------------------------
CREATE TABLE totals (
  站点编号 TEXT,
  权重项得分 REAL,
  调分合计 REAL,
  总分 REAL,
  说明 TEXT
);

INSERT INTO totals
SELECT
  b.站点编号,
  ROUND(w.权重项得分, 4) AS 权重项得分,
  ROUND(t.调分合计, 4) AS 调分合计,
  ROUND(CASE WHEN w.权重项得分 IS NULL THEN NULL
             ELSE w.权重项得分 + COALESCE(t.调分合计,0) END, 4) AS 总分,
  CASE WHEN b.站点类型 = '测试站点' THEN
    '测试站点：本方案不适用，不考核、不计总分'
  ELSE printf('权重项得分 = 本月计分的权重项得分之和（%d 项，满分 %.0f 分）；调分合计 = 6 个调分项之和；总分 = 权重项得分 + 调分合计；方案无“不考核项按满分或归一化折算”的条款，未计分项不折算%s',
         w.项数, 满分,
         CASE WHEN w.项数 < 9 THEN printf('（本月有 %d 项权重项按方案不考核，得分 NULL）', 9 - w.项数) ELSE '' END)
  END
FROM base_metrics b
LEFT JOIN (
  SELECT 站点编号, SUM(得分) AS 权重项得分, COUNT(得分) AS 项数
  FROM item_scores WHERE 类别 = '权重项'
  GROUP BY 站点编号
) w ON w.站点编号 = b.站点编号
LEFT JOIN (
  SELECT 站点编号, SUM(得分) AS 调分合计
  FROM item_scores WHERE 类别 = '调分项'
  GROUP BY 站点编号
) t ON t.站点编号 = b.站点编号
JOIN (
  SELECT 站点编号,
         100
         - CASE WHEN pts_cap IS NULL THEN 10 ELSE 0 END
         - CASE WHEN pts_att IS NULL THEN 10 ELSE 0 END
         - CASE WHEN pts_a   IS NULL THEN 10 ELSE 0 END
         - CASE WHEN pts_eff IS NULL THEN 10 ELSE 0 END AS 满分
  FROM base_metrics
) f ON f.站点编号 = b.站点编号;