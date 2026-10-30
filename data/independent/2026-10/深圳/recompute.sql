-- 独立复算（合成数据）：考核项得分与总分
-- 依据：scheme.txt 七、考核内容（考核指标表、3.1/3.2 计分规则、4.1~4.17 指标解释）
-- 产出：item_scores（每站 17 项）、totals（权重项得分、调分合计、总分）
-- 口径说明见 notes.md

DROP TABLE IF EXISTS item_scores;
CREATE TABLE item_scores (
  "站点编号" TEXT,
  "考核项"   TEXT,
  "类别"     TEXT,
  "达成值"   REAL,
  "得分"     REAL,
  "说明"     TEXT
);

DROP TABLE IF EXISTS totals;
CREATE TABLE totals (
  "站点编号"   TEXT,
  "权重项得分" REAL,
  "调分合计"   REAL,
  "总分"       REAL,
  "说明"       TEXT
);

DROP VIEW IF EXISTS temp.p;
CREATE TEMP VIEW p AS
SELECT
  s."站点编号" AS id,
  s."站点难度" AS diff,
  s."排名区域" AS area,
  s."新老城"   AS city,
  s."新开业天数" AS nd,
  s."配送完成单量" AS done,
  s."推配送订单"   AS push,
  s."配送刷单量"   AS brush,
  s."虚假补时单量" AS fake,
  -- 2.1km 以内单均配送时长（4.3：0 分档=X*1.15，80 分档=X*1.05，100 分档=X）
  s."2.1km以内订单的单均配送时长" AS v1,
  1.15 * s."下发目标·2.1km以内单均配送时长·X" AS t1a,
  1.05 * s."下发目标·2.1km以内单均配送时长·X" AS t1b,
         s."下发目标·2.1km以内单均配送时长·X" AS t1c,
  -- 复合严重超时率（4.2）
  (s."配送超时8至30分钟订单" + 3 * s."配送超时30至60分钟订单" + 10 * s."配送超时60分钟及以上订单") * 1.0
    / s."推配送订单" AS v2,
  -- 配送准时率（4.1：分子剔除虚假补时/虚假点送达/虚假刷单）
  (s."推配送订单" - s."配送超时单量" - s."虚假补时单量" - s."虚假点送达单量" - s."配送刷单量") * 1.0
    / s."推配送订单" AS v3,
  -- 排班产能满足率（4.10：需求人数=min(推配,预估*1.05)/站点安全人效；订单达成率=推配/预估）
  s."有效排班骑手数" * 1.0
    / (MIN(s."推配送订单", s."预估单量" * 1.05) / s."站点安全人效") AS v4,
  s."推配送订单" * 1.0 / s."预估单量" AS v4b,
  -- 排班出勤准确率（4.11）
  s."有排班且考勤正常骑手数" * 1.0 / s."有排班骑手数" AS v5,
  -- A 类骑手完单占比（4.6）
  s."整月A类骑手完成单量" * 1.0 / s."整月站点总完单" AS v6,
  s."下发目标·A类骑手完单占比·A" AS t6,
  -- A 类骑手人效（4.7）
  s."整月A类骑手完成单量" * 1.0 / s."A类骑手出勤人天" AS v7,
  s."下发目标·A类骑手人效·X" AS t7,
  -- 配送主做功客诉率(进线口径)（4.4）
  s."配送主做功工单量" * 1.0 / s."推配送订单" AS v8,
  -- 虚假点送达（4.5：分母为配送完成单量）
  s."虚假点送达单量" * 1.0 / s."配送完成单量" AS v9,
  -- 全距离段单均配送时长（4.13）
  s."全距离段订单的单均配送时长" AS v10,
  1.15 * s."下发目标·全距离段单均配送时长·X" AS t10a,
  1.05 * s."下发目标·全距离段单均配送时长·X" AS t10b,
         s."下发目标·全距离段单均配送时长·X" AS t10c,
  -- 骑手行为异常率（4.12）
  s."行为类客诉单量" * 1.0 / s."推配送订单" AS v11,
  -- 配送原因取消订单占比（4.9）
  s."配送原因取消订单" * 1.0 / s."推配送订单" AS v12,
  (SELECT COUNT(*) FROM days d
    WHERE d."站点编号" = s."站点编号"
      AND d."推配送订单" > 0
      AND d."配送原因取消订单" * 1.0 / d."推配送订单" > 0.001) AS v12b,
  -- 安全管理（4.8）本月/上月四项率
  s."闯红灯通过路口次数" * 1.0 / s."通过有灯路口次数" AS c1,
  s."逆行距离" * 1.0 / s."行驶距离"             AS c2,
  s."路口超速次数" * 1.0 / s."通过路口次数"       AS c3,
  s."护航戴盔合格骑手数" * 1.0 / s."护航采集骑手数" AS c4,
  s."上月·闯红灯通过路口次数" * 1.0 / s."上月·通过有灯路口次数" AS q1,
  s."上月·逆行距离" * 1.0 / s."上月·行驶距离"             AS q2,
  s."上月·路口超速次数" * 1.0 / s."上月·通过路口次数"       AS q3,
  s."上月·护航戴盔合格骑手数" * 1.0 / s."上月·护航采集骑手数" AS q4,
  -- 薪资工单无效关单次数（4.17）
  s."薪资工单无效关单次数" AS v14,
  -- 筹建站员工地推试点（4.14）
  s."蓄客新客下单量" AS v15,
  s."路区拉新人数"   AS v15b
FROM stations s;

DROP VIEW IF EXISTS temp.b;
CREATE TEMP VIEW b AS
SELECT
  p.*,
  -- 1) 2.1km 以内单均配送时长：越低越好，a=t1a(0 分) > b=t1b(80 分) > c=t1c(100 分)
  CASE WHEN v1 >= t1a THEN 0
       WHEN v1 >  t1b THEN (t1a - v1) / (t1a - t1b) * 80
       WHEN v1 >  t1c THEN 80 + (t1b - v1) / (t1b - t1c) * 20
       ELSE 100 END AS s1,
  -- 2) 复合严重超时率：负向，0 分=1.80%，100 分=0.95%（80 分档目标值方案未下发，单段线性）
  MAX(0, MIN(100, (0.018 - v2) / (0.018 - 0.0095) * 100)) AS s2,
  -- 3) 配送准时率：正向，0/80/100 分档=88%/94%/96.04%
  CASE WHEN v3 <= 0.88 THEN 0
       WHEN v3 <  0.94 THEN (v3 - 0.88) / (0.94 - 0.88) * 80
       WHEN v3 <  0.9604 THEN 80 + (v3 - 0.94) / (0.9604 - 0.94) * 20
       ELSE 100 END AS s3,
  -- 4) 排班产能满足率：新开站首日起 14 天内不考核；订单达成率<=80% 按达标(80分档)计算；
  --    老城 90/100/105，新城 95/105/110
  CASE WHEN nd IS NOT NULL AND nd <= 14 THEN NULL
       WHEN v4b <= 0.80 THEN 80
       WHEN v4 <= (CASE WHEN city = '老城' THEN 0.90 ELSE 0.95 END) THEN 0
       WHEN v4 <  (CASE WHEN city = '老城' THEN 1.00 ELSE 1.05 END)
         THEN (v4 - (CASE WHEN city = '老城' THEN 0.90 ELSE 0.95 END))
              / ((CASE WHEN city = '老城' THEN 1.00 ELSE 1.05 END) - (CASE WHEN city = '老城' THEN 0.90 ELSE 0.95 END)) * 80
       WHEN v4 <  (CASE WHEN city = '老城' THEN 1.05 ELSE 1.10 END)
         THEN 80 + (v4 - (CASE WHEN city = '老城' THEN 1.00 ELSE 1.05 END))
              / ((CASE WHEN city = '老城' THEN 1.05 ELSE 1.10 END) - (CASE WHEN city = '老城' THEN 1.00 ELSE 1.05 END)) * 20
       ELSE 100 END AS s4,
  -- 5) 排班出勤准确率：新开站首日起 14 天内不考核；老城 90/93/95/97，新城 85/88/90/93
  CASE WHEN nd IS NOT NULL AND nd <= 14 THEN NULL
       WHEN v5 <= (CASE WHEN city = '老城' THEN 0.90 ELSE 0.85 END) THEN 0
       WHEN v5 <  (CASE WHEN city = '老城' THEN 0.93 ELSE 0.88 END)
         THEN (v5 - (CASE WHEN city = '老城' THEN 0.90 ELSE 0.85 END))
              / ((CASE WHEN city = '老城' THEN 0.93 ELSE 0.88 END) - (CASE WHEN city = '老城' THEN 0.90 ELSE 0.85 END)) * 80
       WHEN v5 <  (CASE WHEN city = '老城' THEN 0.95 ELSE 0.90 END)
         THEN 80 + (v5 - (CASE WHEN city = '老城' THEN 0.93 ELSE 0.88 END))
              / ((CASE WHEN city = '老城' THEN 0.95 ELSE 0.90 END) - (CASE WHEN city = '老城' THEN 0.93 ELSE 0.88 END)) * 20
       WHEN v5 <  (CASE WHEN city = '老城' THEN 0.97 ELSE 0.93 END)
         THEN 100 + (v5 - (CASE WHEN city = '老城' THEN 0.95 ELSE 0.90 END))
              / ((CASE WHEN city = '老城' THEN 0.97 ELSE 0.93 END) - (CASE WHEN city = '老城' THEN 0.95 ELSE 0.90 END)) * 20
       ELSE 120 END AS s5,
  -- 6) A 类骑手完单占比：X>=A 得 100，X<A 得 X/A*100（4.6(2)）
  MIN(100, v6 / t6 * 100) AS s6,
  -- 7) A 类骑手人效：0/80/100 分档 = X*0.96 / X*0.98 / X（4.7(3)）
  CASE WHEN v7 <= t7 * 0.96 THEN 0
       WHEN v7 <  t7 * 0.98 THEN (v7 - t7 * 0.96) / (t7 * 0.98 - t7 * 0.96) * 80
       WHEN v7 <  t7 THEN 80 + (v7 - t7 * 0.98) / (t7 - t7 * 0.98) * 20
       ELSE 100 END AS s7,
  -- 8) 配送主做功客诉率：负向，0/80/100 分档 = 0.20% / 0.10% / 0.05%
  CASE WHEN v8 >= 0.002  THEN 0
       WHEN v8 >  0.001  THEN (0.002 - v8) / (0.002 - 0.001) * 80
       WHEN v8 >  0.0005 THEN 80 + (0.001 - v8) / (0.001 - 0.0005) * 20
       ELSE 100 END AS s8,
  -- 9) 虚假点送达：负向，0/80/100 分档 = 0.24% / 0.20% / 0.16%
  CASE WHEN v9 >= 0.0024 THEN 0
       WHEN v9 >  0.0020 THEN (0.0024 - v9) / (0.0024 - 0.0020) * 80
       WHEN v9 >  0.0016 THEN 80 + (0.0020 - v9) / (0.0020 - 0.0016) * 20
       ELSE 100 END AS s9,
  -- 10) 全距离段单均配送时长：调分项 [-5,5]（4.13(3)）
  CASE WHEN v10 >= t10a THEN -5
       WHEN v10 >  t10b THEN (v10 - t10b) / (t10a - t10b) * (-5)
       WHEN v10 >  t10c THEN (1 - (v10 - t10c) / (t10b - t10c)) * 5
       ELSE 5 END AS s10,
  -- 11) 骑手行为异常率：调分项 [-5,5]，门槛 0.032%、目标 0.024%、卓越 0.016%（4.12）
  CASE WHEN v11 > 0.00032 THEN -5
       WHEN v11 > 0.00024 THEN -(v11 - 0.00024) / (0.00032 - 0.00024) * 5
       WHEN v11 > 0.00016 THEN (0.00024 - v11) / (0.00024 - 0.00016) * 5
       ELSE 5 END AS s11,
  -- 12) 配送原因取消订单占比：日占比>0.100% 每天扣 2 分，当月上限 -10（4.9(3)）
  -MIN(10, 2 * v12b) AS s12,
  -- 13) 安全管理：四项各 ±1.25（4.8），改善值=(本月-上月)/上月，降幅/涨幅 >=10% 加 1.25，>=5% 不扣分
  (CASE WHEN c1 <= 0.19 THEN 1.25
        WHEN q1 IS NOT NULL AND q1 <> 0 AND (q1 - c1) / q1 >= 0.10 THEN 1.25
        WHEN q1 IS NOT NULL AND q1 <> 0 AND (q1 - c1) / q1 >= 0.05 THEN 0
        WHEN c1 > 0.29 THEN -1.25
        ELSE 0 END)
+ (CASE WHEN c2 <= 0.032 THEN 1.25
        WHEN q2 IS NOT NULL AND q2 <> 0 AND (q2 - c2) / q2 >= 0.10 THEN 1.25
        WHEN q2 IS NOT NULL AND q2 <> 0 AND (q2 - c2) / q2 >= 0.05 THEN 0
        WHEN c2 > 0.048 THEN -1.25
        ELSE 0 END)
+ (CASE WHEN c3 <= 0.032 THEN 1.25
        WHEN q3 IS NOT NULL AND q3 <> 0 AND (q3 - c3) / q3 >= 0.10 THEN 1.25
        WHEN q3 IS NOT NULL AND q3 <> 0 AND (q3 - c3) / q3 >= 0.05 THEN 0
        WHEN c3 > 0.048 THEN -1.25
        ELSE 0 END)
+ (CASE WHEN c4 >= 0.90 THEN 1.25
        WHEN q4 IS NOT NULL AND q4 <> 0 AND (c4 - q4) / q4 >= 0.10 THEN 1.25
        WHEN q4 IS NOT NULL AND q4 <> 0 AND (c4 - q4) / q4 >= 0.05 THEN 0
        WHEN c4 < 0.75 THEN -1.25
        ELSE 0 END) AS s13,
  -- 14) 薪资工单无效关单次数：每次 -1，区间 [-10,0]（4.17）
  -MIN(10, v14) AS s14,
  -- 15) 筹建站员工地推试点：路区拉新>=10 人达门槛，蓄客每 30 单 +0.1，上限 2 分（4.14）
  CASE WHEN v15b >= 10 THEN MIN(2, CAST(v15 / 30 AS INTEGER) * 0.1) ELSE 0 END AS s15
FROM p;

-- ============ 权重项（9 项） ============
INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '2.1km 以内单均配送时长', '权重项', v1, ROUND(s1, 2),
  printf('目标X=%g；0分档=X*1.15=%g、80分档=X*1.05=%g、100分档=X=%g；区间内线性计分（4.3、3.1）', t1c, t1a, t1b, t1c)
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '复合严重超时率', '权重项', v2, ROUND(s2, 2),
  '达成值=(8-30分钟单*1+30-60分钟单*3+60分钟以上单*10)/推配送订单；0分=1.80%(门槛)，100分=0.95%(卓越)，80分档目标值方案未下发，按单段线性（4.2、3.2）'
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '配送准时率', '权重项', v3, ROUND(s3, 2),
  '达成值=(推配送订单-配送超时单量-虚假补时单量-虚假点送达单量-配送刷单量)/推配送订单；0/80/100分档=88%/94%/96.04%（4.1、3.1）'
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '排班产能满足率', '权重项', v4,
  CASE WHEN s4 IS NULL THEN NULL ELSE ROUND(s4, 2) END,
  CASE WHEN s4 IS NULL
    THEN printf('新开站首日起14天内不考核（新开业天数%g，首日>50单日期在考核期内）；需求人数=min(推配,%s*1.05)/站点安全人效（4.10(3)①）', nd, '预估单量')
    WHEN v4b <= 0.80
    THEN printf('订单达成率=实推配%g/预估%g=%g%%<=80%%，按达标计算（取目标值80分档），不按比值计分（4.10(3)②）；需求人数=min(推配,预估*1.05)/站点安全人效',
                push, push / v4b, v4b * 100)
    ELSE printf('%s目标：0/80/100分档=%s；需求人数=min(推配,预估单量*1.05)/站点安全人效（4.10）',
      city,
      CASE WHEN city='老城' THEN '90%/100%/105%' ELSE '95%/105%/110%' END)
  END
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '排班出勤准确率', '权重项', v5,
  CASE WHEN s5 IS NULL THEN NULL ELSE ROUND(s5, 2) END,
  CASE WHEN s5 IS NULL
    THEN printf('新开站首日起14天内不考核（新开业天数%g）（4.11(2)⑤）', nd)
    ELSE printf('%s目标：0/80/100/120分档=%s；达成值=有排班且考勤正常骑手数/有排班骑手数（4.11）',
      city,
      CASE WHEN city='老城' THEN '90%/93%/95%/97%' ELSE '85%/88%/90%/93%' END)
  END
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, 'A 类骑手完单占比', '权重项', v6, ROUND(s6, 2),
  printf('目标A=%g；达成值=整月A类骑手完成单量/整月站点总完单；X>=A得100，X<A得X/A*100（4.6(2)）', t6)
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, 'A 类骑手人效', '权重项', v7, ROUND(s7, 2),
  printf('目标X=%g；0/80/100分档=X*0.96/%g、X*0.98/%g、X/%g；达成值=整月A类骑手完成单量/A类骑手出勤人天（4.7）',
    t7, t7*0.96, t7*0.98, t7)
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '配送主做功客诉率(进线口径)', '权重项', v8, ROUND(s8, 2),
  '达成值=配送主做功工单量/推配送订单；0/80/100分档=0.20%/0.10%/0.05%（灯塔下发X/Y/Z）（4.4、3.2）'
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '虚假点送达', '权重项', v9, ROUND(s9, 2),
  '达成值=虚假点送达单量/配送完成单量；0/80/100分档=0.24%/0.20%/0.16%（4.5、3.2）'
FROM b;

-- ============ 调分项（6 项） ============
INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '全距离段单均配送时长', '调分项', v10, ROUND(s10, 2),
  printf('下限/底线=X*1.15=%g，门槛=X*1.05=%g，目标=X=%g；>=底线-5分，区间线性，<目标+5分（4.13）', t10a, t10b, t10c)
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '骑手行为异常率', '调分项', v11, ROUND(s11, 2),
  '达成值=行为类客诉单量/推配送订单量；门槛0.032%(得分-5)、目标0.024%(0分)、卓越0.016%(+5)，区间线性（4.12）'
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '配送原因取消订单占比', '调分项', v12, ROUND(s12, 2),
  printf('月占比=配送原因取消订单/推配送订单；日占比>0.100%% 的天数=%g 天，每天扣2分，本月扣%g分（上限-10）（4.9）', v12b, 2 * v12b)
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '安全管理', '调分项', NULL, ROUND(s13, 2),
  printf('闯红灯率%.2f%%/逆行率%.2f%%/路口超速率%.2f%%/戴盔率%.2f%%→对应加分项（挑战值或改善值）与扣分项合计%g；四项各±1.25，总区间[-5,5]（4.8）',
    c1*100, c2*100, c3*100, c4*100, s13)
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '薪资工单无效关单次数', '调分项', v14, ROUND(s14, 2),
  printf('月度无效关单%g次，每次-1分，区间[-10,0]；方案考核周期为首月1-28日、之后29日-28日，数据仅月度合计（4.17）', v14)
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '筹建站员工地推试点', '调分项', v15, ROUND(s15, 2),
  printf('路区拉新人数=%g（门槛每路区>=10人%s）；蓄客新客下单%g单，每30单+0.1分，上限2分（4.14）',
    v15b, CASE WHEN v15b >= 10 THEN '已达标' ELSE '未达标，本项0分' END, v15)
FROM b;

-- ============ 调级项（2 项）：不单独打分 ============
INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '配送刷单量', '调级项', brush, NULL,
  CASE WHEN brush >= 100 THEN printf('触发：刷单量%g（X>=100），站点排名降至极差（4.15）', brush)
       WHEN brush >= 50  THEN printf('触发：刷单量%g（50<=X<100），站点排名降1级（4.15）', brush)
       ELSE printf('未触发：刷单量%g（<50）（4.15）', brush) END
FROM b;

INSERT INTO item_scores ("站点编号","考核项","类别","达成值","得分","说明")
SELECT id, '虚假补时单量', '调级项', fake, NULL,
  CASE WHEN fake >= 200 THEN printf('触发：虚假补时单量%g（X>=200），站点排名降至极差（4.16）', fake)
       WHEN fake >= 100 THEN printf('触发：虚假补时单量%g（100<=X<200），站点排名降1级（4.16）', fake)
       ELSE printf('未触发：虚假补时单量%g（<100）（4.16）', fake) END
FROM b;

-- ============ 总分 ============
-- 权重项得分 = Σ 各项得分 × 分值/100（10,10,10,10,10,10,10,20,10）
-- 调分合计 = Σ 六项调分项得分；总分 = 权重项得分 + 调分合计
-- 分数取自 item_scores（已按 2 位小数落盘），使 totals 与 item_scores 逐项可对上
DROP VIEW IF EXISTS temp.w;
CREATE TEMP VIEW w AS
SELECT s."站点编号" AS id, s."新开业天数" AS nd,
  ROUND(SUM(CASE WHEN i."类别" = '权重项'
                 THEN COALESCE(i."得分", 0) *
                      (CASE WHEN i."考核项" = '配送主做功客诉率(进线口径)' THEN 0.2 ELSE 0.1 END)
                 ELSE 0 END), 2) AS w,
  ROUND(SUM(CASE WHEN i."类别" = '调分项' THEN COALESCE(i."得分", 0) ELSE 0 END), 2) AS a
FROM stations s
LEFT JOIN item_scores i ON i."站点编号" = s."站点编号"
GROUP BY s."站点编号";

INSERT INTO totals ("站点编号","权重项得分","调分合计","总分","说明")
SELECT id, w, a, ROUND(w + a, 2),
  CASE WHEN nd IS NOT NULL AND nd <= 14
    THEN printf('新开站（新开业天数%g）：排班产能满足率、排班出勤准确率按14天内不考核记NULL，权重项满分80；总分=权重项得分+调分合计', nd)
    ELSE '总分=权重项得分（各项得分×分值/100）+调分合计；权重项满分100（排班出勤120档可使权重项得分最高102）'
  END
FROM w;
