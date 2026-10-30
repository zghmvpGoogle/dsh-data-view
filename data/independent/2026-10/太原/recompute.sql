-- =====================================================================
-- recompute.sql —— 独立复算（合成数据）
-- 依据：scheme.txt（太原/晋中 2026-10 站点考核方案）原文
-- 输入：data.db 的 stations（每站一行）、days（逐日）
-- 输出：item_scores（每站每考核项）、totals（权重项得分/调分合计/总分）
-- 口径歧义与取舍见 notes.md
-- 说明：本脚本不复用任何现有系统的实现，全部公式按方案原文手写。
-- =====================================================================

PRAGMA foreign_keys = OFF;

DROP TABLE IF EXISTS item_scores;
CREATE TABLE item_scores (
  站点编号 TEXT NOT NULL,
  考核项   TEXT NOT NULL,
  类别     TEXT NOT NULL,           -- 权重项 / 调分项 / 调级项
  达成值   REAL,
  得分     REAL,                    -- 权重项=原始分×分值权重；调分项=加减分；调级项=NULL
  说明     TEXT
);

DROP TABLE IF EXISTS totals;
CREATE TABLE totals (
  站点编号   TEXT PRIMARY KEY,
  权重项得分 REAL,
  调分合计   REAL,
  总分       REAL,
  说明       TEXT
);

-- ---------------------------------------------------------------------
-- 中间表 1：逐日度量（配送原因取消订单占比按日考核，4.9）
-- 方案 4.9：按日维度，占比 > 目标值(0.100%)当天扣 2 分，当月不超过 10 分
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS _days;
CREATE TABLE _days AS
SELECT
  站点编号,
  SUM(推配送订单)          AS 月推配,
  SUM(配送原因取消订单)    AS 月取消,
  SUM(CASE WHEN 配送原因取消订单 * 1.0 / 推配送订单 > 0.001 THEN 1 ELSE 0 END) AS 超标天数
FROM days
GROUP BY 站点编号;

-- ---------------------------------------------------------------------
-- 中间表 2：站点派生度量（达成值 + 目标/档位锚点）
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS _site;
CREATE TABLE _site AS
SELECT
  s.站点编号 AS id,
  s.站点难度 AS diff,
  s.排名区域 AS area,
  s.新老城   AS city,
  s.站点类型 AS stype,
  s.配送完成单量 AS w,
  s.推配送订单   AS p,
  s.预估单量     AS fc,

  -- 2.1km 以内单均配送时长（4.3）：目标 X 由灯塔下发
  s."下发目标·2.1km以内单均配送时长·X"      AS t21,
  s."2.1km以内订单的单均配送时长"           AS d21,

  -- 复合严重超时率（4.2）：(超时8-30分×1 + 超时30-60分×3 + 超时>=60分×10) / 推配送订单
  (s.配送超时8至30分钟订单 + 3 * s.配送超时30至60分钟订单 + 10 * s.配送超时60分钟及以上订单) * 1.0
      / s.推配送订单 AS sev,

  -- 配送准时率（4.1）：分子 = 推配送订单 - 配送超时单量 - 未计入超时的虚假单量
  -- （“分子剔除虚假补时/虚假点送达/虚假刷单”，已被计入超时单量的虚假单不再重复扣减）
  (s.推配送订单 - s.配送超时单量 - s.未计入超时的虚假单量) * 1.0 / s.推配送订单 AS ok,
  s.配送超时单量       AS late,
  s.未计入超时的虚假单量 AS vfake,

  -- 排班产能满足率（4.10）：需求人数 = min(推配送订单, 预估单量*1.05) / 站点安全人效
  MIN(s.推配送订单, s.预估单量 * 1.05) * 1.0 / s.站点安全人效 AS demand,
  s.有效排班骑手数 * 1.0 / (MIN(s.推配送订单, s.预估单量 * 1.05) * 1.0 / s.站点安全人效) AS cap,
  s.推配送订单 * 1.0 / s.预估单量 AS achieve,

  -- 排班出勤准确率（4.11）
  s.有排班且考勤正常骑手数 * 1.0 / s.有排班骑手数 AS att,
  s.有排班且考勤正常骑手数 AS onr,
  s.有排班骑手数 AS sch,

  -- A 类骑手完单占比（4.6）
  s.整月A类骑手完成单量 * 1.0 / s.整月站点总完单 AS ar,
  s."下发目标·A类骑手完单占比·A" AS a_target,

  -- A 类骑手人效（4.7）
  s.整月A类骑手完成单量 * 1.0 / s.A类骑手出勤人天 AS eff,
  s."下发目标·A类骑手人效·X" AS effx,

  -- 配送主做功客诉率（进线口径）（4.4）
  s.配送主做功工单量 * 1.0 / s.推配送订单 AS cus,
  s."下发目标·配送主做功客诉率(进线口径)·X" AS cusx,
  s."下发目标·配送主做功客诉率(进线口径)·Y" AS cusy,
  s."下发目标·配送主做功客诉率(进线口径)·Z" AS cusz,

  -- 虚假点送达（4.5）：虚假点送达单量 / 配送完成单量
  s.虚假点送达单量 * 1.0 / s.配送完成单量 AS fake,

  -- 全距离段单均配送时长（4.13）
  s."下发目标·全距离段单均配送时长·X" AS tall,
  s."全距离段订单的单均配送时长"       AS dall,

  -- 骑手行为异常率（4.12）：行为类客诉单量 / 推配送订单量
  s.行为类客诉单量 * 1.0 / s.推配送订单 AS beh,

  -- 配送原因取消订单占比（4.9）月累计（用于展示），日维度超标天数用于计分
  d.月取消 * 1.0 / d.月推配 AS cancel,
  d.超标天数 AS baddays,

  -- 筹建站员工地推试点（4.14）
  s.路区拉新人数   AS lx,
  s.蓄客新客下单量 AS xk,

  -- 薪资工单无效关单次数（4.17）
  s.薪资工单无效关单次数 AS wg,

  -- 调级项（4.15 / 4.16）
  s.配送刷单量   AS brush,
  s.虚假补时单量 AS btime,

  -- 安全管理（4.8）四项本月/上月达成
  s.闯红灯通过路口次数 * 1.0 / s.通过有灯路口次数 AS rl_now,
  s."上月·闯红灯通过路口次数" * 1.0 / s."上月·通过有灯路口次数" AS rl_prev,
  s.逆行距离 * 1.0 / s.行驶距离 AS nx_now,
  s."上月·逆行距离" * 1.0 / s."上月·行驶距离" AS nx_prev,
  s.路口超速次数 * 1.0 / s.通过路口次数 AS cs_now,
  s."上月·路口超速次数" * 1.0 / s."上月·通过路口次数" AS cs_prev,
  s.护航戴盔合格骑手数 * 1.0 / s.护航采集骑手数 AS dk_now,
  s."上月·护航戴盔合格骑手数" * 1.0 / s."上月·护航采集骑手数" AS dk_prev
FROM stations s
LEFT JOIN _days d ON d.站点编号 = s.站点编号;

-- ---------------------------------------------------------------------
-- 中间表 3：安全管理四项分项加减分（4.8）
-- 每项指标：达成挑战值 +1.25；否则达成改善值(10%) +1.25；
--           否则达目标值/门槛值/改善值(5%) 记 0；否则 -1.25
-- 降幅类（闯红灯/逆行/路口超速）：越低越好；戴盔率：越高越好
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS _safe;
CREATE TABLE _safe AS
SELECT
  id,
  CASE
    WHEN rl_now <= 0.19 THEN 1.25
    WHEN rl_prev > 0 AND (rl_prev - rl_now) / rl_prev >= 0.10 THEN 1.25
    WHEN rl_now <= 0.24 OR rl_now <= 0.29
         OR (rl_prev > 0 AND (rl_prev - rl_now) / rl_prev >= 0.05) THEN 0
    ELSE -1.25 END AS s1,
  CASE
    WHEN nx_now <= 0.032 THEN 1.25
    WHEN nx_prev > 0 AND (nx_prev - nx_now) / nx_prev >= 0.10 THEN 1.25
    WHEN nx_now <= 0.04 OR nx_now <= 0.048
         OR (nx_prev > 0 AND (nx_prev - nx_now) / nx_prev >= 0.05) THEN 0
    ELSE -1.25 END AS s2,
  CASE
    WHEN cs_now <= 0.032 THEN 1.25
    WHEN cs_prev > 0 AND (cs_prev - cs_now) / cs_prev >= 0.10 THEN 1.25
    WHEN cs_now <= 0.04 OR cs_now <= 0.048
         OR (cs_prev > 0 AND (cs_prev - cs_now) / cs_prev >= 0.05) THEN 0
    ELSE -1.25 END AS s3,
  CASE
    WHEN dk_now >= 0.90 THEN 1.25
    WHEN dk_prev > 0 AND (dk_now - dk_prev) / dk_prev >= 0.10 THEN 1.25
    WHEN dk_now >= 0.85 OR dk_now >= 0.75
         OR (dk_prev > 0 AND (dk_now - dk_prev) / dk_prev >= 0.05) THEN 0
    ELSE -1.25 END AS s4
FROM _site;

-- ---------------------------------------------------------------------
-- 中间表 4：各考核项原始分（0/80/100/120 制或调分区间），再做加权
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS _raw;
CREATE TABLE _raw AS
SELECT
  b.id,
  -- 2.1km 以内单均配送时长：0 分档=1.15X、80 分档=1.05X、100 分档=X（越小越好）
  CASE
    WHEN d21 >= t21 * 1.15 THEN 0
    WHEN d21 >  t21 * 1.05 THEN 80 * (t21 * 1.15 - d21) / (t21 * 0.10)
    WHEN d21 >  t21        THEN 80 + 20 * (t21 * 1.05 - d21) / (t21 * 0.05)
    ELSE 100 END AS s_d21,

  -- 复合严重超时率：0 分档=1.80%、100 分档=0.95%（80 分档方案未给值，两点线性）
  CASE
    WHEN sev >= 0.018  THEN 0
    WHEN sev <= 0.0095 THEN 100
    ELSE 100 * (0.018 - sev) / (0.018 - 0.0095) END AS s_sev,

  -- 配送准时率：0/80/100 = 88.0% / 94.00% / 96.04%
  CASE
    WHEN ok <= 0.88   THEN 0
    WHEN ok <= 0.94   THEN 80 * (ok - 0.88) / (0.94 - 0.88)
    WHEN ok <  0.9604 THEN 80 + 20 * (ok - 0.94) / (0.9604 - 0.94)
    ELSE 100 END AS s_ok,

  -- 排班产能满足率：0/80/100 老城 90/100/105%，新城 95/105/110%；
  -- 订单达成率(推配/预估)<=80% 的站点当日按“达标”=目标值 80 分计（4.10(3)②）
  CASE
    WHEN achieve <= 0.80 THEN 80
    WHEN city = '新城' THEN CASE
      WHEN cap <= 0.95 THEN 0
      WHEN cap <= 1.05 THEN 80 * (cap - 0.95) / (1.05 - 0.95)
      WHEN cap <  1.10 THEN 80 + 20 * (cap - 1.05) / (1.10 - 1.05)
      ELSE 100 END
    ELSE CASE
      WHEN cap <= 0.90 THEN 0
      WHEN cap <= 1.00 THEN 80 * (cap - 0.90) / (1.00 - 0.90)
      WHEN cap <  1.05 THEN 80 + 20 * (cap - 1.00) / (1.05 - 1.00)
      ELSE 100 END
  END AS s_cap,

  -- 排班出勤准确率：0/80/100/120 老城 90/93/95/97%，新城 85/88/90/93%
  CASE WHEN city = '新城' THEN
    CASE WHEN att <= 0.85 THEN 0
         WHEN att <= 0.88 THEN 80 * (att - 0.85) / (0.88 - 0.85)
         WHEN att <= 0.90 THEN 80 + 20 * (att - 0.88) / (0.90 - 0.88)
         WHEN att <= 0.93 THEN 100 + 20 * (att - 0.90) / (0.93 - 0.90)
         ELSE 120 END
  ELSE
    CASE WHEN att <= 0.90 THEN 0
         WHEN att <= 0.93 THEN 80 * (att - 0.90) / (0.93 - 0.90)
         WHEN att <= 0.95 THEN 80 + 20 * (att - 0.93) / (0.95 - 0.93)
         WHEN att <= 0.97 THEN 100 + 20 * (att - 0.95) / (0.97 - 0.95)
         ELSE 120 END
  END AS s_att,

  -- A 类骑手完单占比：X>=A 得 100，否则 = 达成率(X/A)*100
  MIN(100.0, ar / a_target * 100.0) AS s_ar,

  -- A 类骑手人效：a=0.96X, b=0.98X, c=X
  CASE
    WHEN eff <= effx * 0.96 THEN 0
    WHEN eff <= effx * 0.98 THEN 80 * (eff - effx * 0.96) / (effx * 0.02)
    WHEN eff <  effx        THEN 80 + 20 * (eff - effx * 0.98) / (effx * 0.02)
    ELSE 100 END AS s_eff,

  -- 配送主做功客诉率：0/80/100 = X(0.200%) / Y(0.100%) / Z(0.050%)，越低越好
  CASE
    WHEN cus >= cusx THEN 0
    WHEN cus >= cusy THEN 80 * (cusx - cus) / (cusx - cusy)
    WHEN cus >  cusz THEN 80 + 20 * (cusy - cus) / (cusy - cusz)
    ELSE 100 END AS s_cus,

  -- 虚假点送达：0/80/100 = 0.24% / 0.20% / 0.16%
  CASE
    WHEN fake >= 0.0024 THEN 0
    WHEN fake >= 0.0020 THEN 80 * (0.0024 - fake) / (0.0024 - 0.0020)
    WHEN fake >  0.0016 THEN 80 + 20 * (0.0020 - fake) / (0.0020 - 0.0016)
    ELSE 100 END AS s_fake,

  -- 全距离段单均配送时长：a=1.15X(底线) b=1.05X(门槛) c=X，区间 [-5,5]
  CASE
    WHEN dall >= tall * 1.15 THEN -5
    WHEN dall >  tall * 1.05 THEN (dall - tall * 1.05) / (tall * 0.10) * (-5)
    WHEN dall >  tall        THEN (1 - (dall - tall) / (tall * 0.05)) * 5
    ELSE 5 END AS s_alld,

  -- 骑手行为异常率：门槛 0.032% / 目标 0.024% / 卓越 0.016%，区间 [-5,5]
  CASE
    WHEN beh >  0.00032 THEN -5
    WHEN beh >  0.00024 THEN (0.00032 - beh) / (0.00032 - 0.00024) * (-5)
    WHEN beh >  0.00016 THEN (0.00024 - beh) / (0.00024 - 0.00016) * 5
    ELSE 5 END AS s_beh,

  -- 配送原因取消订单占比：日维度每超标 1 天 -2 分，当月最多 -10 分
  MAX(-10.0, -2.0 * baddays) AS s_cancel,

  -- 安全管理：四项分项累加后限幅 [-5,5]
  MAX(-5.0, MIN(5.0, f.s1 + f.s2 + f.s3 + f.s4)) AS s_safe,

  -- 薪资工单无效关单：每个 -1 分，区间 [-10,0]
  MAX(-10.0, -1.0 * wg) AS s_wg,

  -- 筹建站员工地推试点：蓄客新客每完成 30 单下单 +0.1 分，上限 2 分
  CASE WHEN lx >= 10 THEN MIN(2.0, (xk / 30) * 0.1) ELSE 0 END AS s_tui
FROM _site b
JOIN _safe f ON f.id = b.id;

-- ---------------------------------------------------------------------
-- 权重项（考核指标表分值：共 9 项、合计 100 分；出勤准确率可达 120 分档）
-- 得分 = 原始分 × 分值/100
-- ---------------------------------------------------------------------
INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '2.1km 以内单均配送时长', '权重项', ROUND(d21, 4), ROUND(s_d21 * 0.10, 2),
       printf('达成值 %.2f 分钟/单；目标X=%.0f，0分档(1.15X)=%.2f，80分档(1.05X)=%.2f；原始分 %.2f × 权重 0.10',
              d21, t21, t21 * 1.15, t21 * 1.05, s_d21)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '复合严重超时率', '权重项', ROUND(sev, 6), ROUND(s_sev * 0.10, 2),
       printf('达成值 %.4f%%；0分档 1.80%%，100分档(卓越) 0.95%%，80分档方案未给值按两点线性；原始分 %.2f × 权重 0.10',
              sev * 100, s_sev)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '配送准时率', '权重项', ROUND(ok, 6), ROUND(s_ok * 0.10, 2),
       printf('达成值 %.4f%%（分子=推配送订单%d-超时单量%d-未计入超时的虚假单量%d）；0/80/100分档 88.0%%/94.00%%/96.04%%；原始分 %.2f × 权重 0.10',
              ok * 100, p, late, vfake, s_ok)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '排班产能满足率', '权重项', ROUND(cap, 6), ROUND(s_cap * 0.10, 2),
       printf('达成值 %.4f%%（有效排班骑手数/需求人数，需求人数=min(推配,预估×1.05)/站点安全人效=%.2f，订单达成率 %.2f%%）；%s档 0/80/100 分档；原始分 %.2f × 权重 0.10',
              cap * 100, demand, achieve * 100,
              CASE WHEN achieve <= 0.80 THEN '订单达成率<=80%，按方案4.10(3)②按达标(80分)计；' || city ELSE city END,
              s_cap)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '排班出勤准确率', '权重项', ROUND(att, 6), ROUND(s_att * 0.10, 2),
       printf('达成值 %.4f%%（有排班且考勤正常%d/有排班%d）；%s 0/80/100/120 分档；原始分 %.2f × 权重 0.10；入职7天内新骑手剔除无数据列未执行',
              att * 100, onr, sch, city, s_att)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, 'A 类骑手完单占比', '权重项', ROUND(ar, 6), ROUND(s_ar * 0.10, 2),
       printf('达成值 %.4f%%；目标A=%.2f%%，X>=A 得100分，X<A 得(X/A)×100=%.2f；原始分 × 权重 0.10',
              ar * 100, a_target * 100, s_ar)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, 'A 类骑手人效', '权重项', ROUND(eff, 4), ROUND(s_eff * 0.10, 2),
       printf('达成值 %.2f 单/人天（整月A类完成单量/A类出勤人天）；X=%.0f，0分档0.96X=%.1f，80分档0.98X=%.1f，100分档X=%.0f；原始分 %.2f × 权重 0.10',
              eff, effx, effx * 0.96, effx * 0.98, effx, s_eff)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '配送主做功客诉率(进线口径)', '权重项', ROUND(cus, 6), ROUND(s_cus * 0.20, 2),
       printf('达成值 %.4f%%；0/80/100 分档 X=%.3f%% / Y=%.3f%% / Z=%.3f%%（越低越好）；原始分 %.2f × 权重 0.20',
              cus * 100, cusx * 100, cusy * 100, cusz * 100, s_cus)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '虚假点送达', '权重项', ROUND(fake, 6), ROUND(s_fake * 0.10, 2),
       printf('达成值 %.4f%%（虚假点送达单量/配送完成单量）；0/80/100 分档 0.24%%/0.20%%/0.16%%；原始分 %.2f × 权重 0.10',
              fake * 100, s_fake)
FROM _site JOIN _raw USING (id);

-- ---------------------------------------------------------------------
-- 调分项（分值区间即加减分范围）
-- ---------------------------------------------------------------------
INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '全距离段单均配送时长', '调分项', ROUND(dall, 4), ROUND(s_alld, 2),
       printf('达成值 %.2f 分钟/单；目标=%.0f，底线(1.15X)=%.2f，门槛(1.05X)=%.2f；区间 [-5,5]，原始分 %.2f',
              dall, tall, tall * 1.15, tall * 1.05, s_alld)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '骑手行为异常率', '调分项', ROUND(beh, 6), ROUND(s_beh, 2),
       printf('达成值 %.4f%%（行为类客诉单量/推配送订单）；门槛 0.032%%、目标 0.024%%、卓越 0.016%%；区间 [-5,5]，原始分 %.2f',
              beh * 100, s_beh)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '配送原因取消订单占比', '调分项', ROUND(cancel, 6), ROUND(s_cancel, 2),
       printf('月累计占比 %.4f%%；按日考核：%d 天占比>目标值 0.100%%，每天扣2分，当月封顶 -10 分，得 %.2f',
              cancel * 100, baddays, s_cancel)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT b.id, '安全管理', '调分项', NULL, ROUND(s_safe, 2),
       printf('闯红灯率 %.2f%%(上月 %.2f%%)/逆行率 %.2f%%(上月 %.2f%%)/路口超速率 %.2f%%(上月 %.2f%%)/戴盔率 %.2f%%(上月 %.2f%%)；四项分项 %+.2f/%+.2f/%+.2f/%+.2f，限幅 [-5,5]',
              rl_now * 100, rl_prev * 100, nx_now * 100, nx_prev * 100,
              cs_now * 100, cs_prev * 100, dk_now * 100, dk_prev * 100,
              f.s1, f.s2, f.s3, f.s4)
FROM _site JOIN _raw b USING (id) JOIN _safe f ON f.id = b.id;

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '薪资工单无效关单次数', '调分项', wg, ROUND(s_wg, 2),
       printf('无效关单 %d 次，每次 -1 分，封顶 -10 分，得 %.2f', wg, s_wg)
FROM _site JOIN _raw USING (id);

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT id, '筹建站员工地推试点', '调分项', xk, ROUND(s_tui, 2),
       printf('路区拉新人数 %d 人（门槛每路区>=10 人，按总人数判定）；蓄客新客下单 %d 单，每 30 单 +0.1 分，上限 2 分，得 %.2f',
              lx, xk, s_tui)
FROM _site JOIN _raw USING (id);

-- ---------------------------------------------------------------------
-- 调级项（不单独打分，得分记 NULL，仅记录是否触发降级）
-- ---------------------------------------------------------------------
INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT 站点编号, '配送刷单量', '调级项', 配送刷单量, NULL,
       CASE
         WHEN 配送刷单量 >= 100 THEN printf('%d 单（>=100）：触发，站点排名降至极差', 配送刷单量)
         WHEN 配送刷单量 >= 50  THEN printf('%d 单（50<=X<100）：触发，站点排名降 1 级', 配送刷单量)
         ELSE printf('%d 单（<50）：未触发', 配送刷单量)
       END
FROM stations;

INSERT INTO item_scores (站点编号, 考核项, 类别, 达成值, 得分, 说明)
SELECT 站点编号, '虚假补时单量', '调级项', 虚假补时单量, NULL,
       CASE
         WHEN 虚假补时单量 >= 200 THEN printf('%d 单（>=200）：触发，站点排名降至极差', 虚假补时单量)
         WHEN 虚假补时单量 >= 100 THEN printf('%d 单（100<=X<200）：触发，站点排名降 1 级', 虚假补时单量)
         ELSE printf('%d 单（<100）：未触发', 虚假补时单量)
       END
FROM stations;

-- ---------------------------------------------------------------------
-- totals：总得分 = 权重项得分 + 调分项（方案 7.1）
-- ---------------------------------------------------------------------
INSERT INTO totals (站点编号, 权重项得分, 调分合计, 总分, 说明)
SELECT
  s.站点编号,
  ROUND(COALESCE(w.wsum, 0), 2),
  ROUND(COALESCE(a.asum, 0), 2),
  ROUND(COALESCE(w.wsum, 0) + COALESCE(a.asum, 0), 2),
  printf('权重项得分 %.2f（9 项原始分×分值/100 之和，满分 100，出勤准确率 120 分档可达 102）+ 调分合计 %.2f（6 项，区间合计 [-30,17]）= 总分 %.2f；依据方案 7.1 总得分=权重项得分+调分项',
         COALESCE(w.wsum, 0), COALESCE(a.asum, 0), COALESCE(w.wsum, 0) + COALESCE(a.asum, 0))
FROM stations s
LEFT JOIN (SELECT 站点编号, SUM(得分) wsum FROM item_scores WHERE 类别 = '权重项' GROUP BY 站点编号) w
       ON w.站点编号 = s.站点编号
LEFT JOIN (SELECT 站点编号, SUM(得分) asum FROM item_scores WHERE 类别 = '调分项' GROUP BY 站点编号) a
       ON a.站点编号 = s.站点编号;
