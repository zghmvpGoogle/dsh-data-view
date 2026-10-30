-- =====================================================================
-- 独立复算 1/2：考核项得分 + 总分（依据 scheme.txt 原文，合成数据）
-- 输入：stations、days；输出：item_scores、totals
-- 约定：达成值里的“率”一律用 0~1 小数；考核项名称照抄方案考核指标表。
-- 本项之外的口径选择（分档留空、剔除规则、不考核项等）见 notes.md。
-- =====================================================================
DROP TABLE IF EXISTS item_scores;
DROP TABLE IF EXISTS totals;

CREATE TABLE item_scores (
  站点编号 TEXT,
  考核项   TEXT,
  类别     TEXT,          -- '权重项' | '调分项' | '调级项'
  达成值   REAL,
  得分     REAL,          -- 权重项=分值×得分率；调分项=调分值；调级项=NULL
  说明     TEXT
);

CREATE TABLE totals (
  站点编号   TEXT,
  权重项得分 REAL,
  调分合计   REAL,
  总分       REAL,
  说明       TEXT
);

-- ---------------------------------------------------------------------
-- 基础度量：逐站算好各项达成值（避免各分支重复写同一公式）
-- ---------------------------------------------------------------------
WITH b AS (
  SELECT
    st."站点编号"                                   AS sid,
    st."新老城"                                     AS city,
    st."新开业天数"                                 AS new_days,
    st."推配送订单"                                 AS tp,
    st."配送完成单量"                               AS done,
    -- 权重项 1：2.1km 以内单均配送时长（越低越好，目标值 X 由灯塔下发）
    st."2.1km以内订单的单均配送时长"                AS v1,
    st."下发目标·2.1km以内单均配送时长·X"           AS t1,
    -- 权重项 2：复合严重超时率 = (8-30分*1 + 30-60分*3 + >=60分*10)/推配送订单
    (st."配送超时8至30分钟订单" + 3.0 * st."配送超时30至60分钟订单"
     + 10.0 * st."配送超时60分钟及以上订单") / st."推配送订单" AS v2,
    -- 权重项 3：配送准时率 = (推配送 - 配送超时单 - 未计入超时的虚假单)/推配送
    (st."推配送订单" - st."配送超时单量" - COALESCE(st."未计入超时的虚假单量", 0)) * 1.0
      / st."推配送订单"                            AS v3,
    -- 权重项 4：排班产能满足率 = 有效排班骑手数 / 需求人数
    -- 需求单量 = min(推配送单量, 预估单量*1.05)；需求人数 = 需求单量 / 站点安全人效
    st."有效排班骑手数" * 1.0
      / ( MIN(st."推配送订单", st."预估单量" * 1.05) / st."站点安全人效" ) AS v4,
    st."推配送订单" * 1.0 / st."预估单量"           AS order_acq,   -- 订单达成率（剔除规则②）
    -- 权重项 5：排班出勤准确率
    st."有排班且考勤正常骑手数" * 1.0 / st."有排班骑手数" AS v5,
    -- 权重项 6：A 类骑手完单占比
    st."整月A类骑手完成单量" * 1.0 / st."整月站点总完单"   AS v6,
    st."下发目标·A类骑手完单占比·A"                AS t6,
    -- 权重项 7：A 类骑手人效
    st."整月A类骑手完成单量" * 1.0 / st."A类骑手出勤人天" AS v7,
    st."下发目标·A类骑手人效·X"                    AS t7,
    -- 权重项 8：配送主做功客诉率(进线口径)
    st."配送主做功工单量" * 1.0 / st."推配送订单"  AS v8,
    st."下发目标·配送主做功客诉率(进线口径)·X"     AS t8x,
    st."下发目标·配送主做功客诉率(进线口径)·Y"     AS t8y,
    st."下发目标·配送主做功客诉率(进线口径)·Z"     AS t8z,
    -- 权重项 9：虚假点送达率 = 虚假点送达单量/配送完成单量
    st."虚假点送达单量" * 1.0 / st."配送完成单量"  AS v9,
    -- 调分项 1：全距离段单均配送时长
    st."全距离段订单的单均配送时长"                 AS va1,
    st."下发目标·全距离段单均配送时长·X"            AS ta1,
    -- 调分项 2：骑手行为异常率 = 行为类客诉单量/推配送订单
    st."行为类客诉单量" * 1.0 / st."推配送订单"    AS va2,
    -- 调分项 3：配送原因取消订单占比（日维度考核）
    st."配送原因取消订单" * 1.0 / st."推配送订单"  AS va3,
    (SELECT COUNT(*) FROM days d
      WHERE d."站点编号" = st."站点编号"
        AND d."推配送订单" > 0
        AND d."配送原因取消订单" * 1.0 / d."推配送订单" > 0.001) AS va3_days,
    -- 调分项 4：安全管理（4 个交通行为指标：本月率 + 上月率/改善值）
    st."闯红灯通过路口次数" * 1.0 / st."通过有灯路口次数" AS r_light,
    CASE WHEN COALESCE(st."上月·通过有灯路口次数", 0) > 0
      THEN (st."上月·闯红灯通过路口次数" * 1.0 / st."上月·通过有灯路口次数" - st."闯红灯通过路口次数" * 1.0 / st."通过有灯路口次数")
           / (st."上月·闯红灯通过路口次数" * 1.0 / st."上月·通过有灯路口次数")
      ELSE 0 END                                   AS imp_light,   -- 降幅
    st."逆行距离" * 1.0 / st."行驶距离"             AS r_back,
    CASE WHEN COALESCE(st."上月·行驶距离", 0) > 0
      THEN (st."上月·逆行距离" * 1.0 / st."上月·行驶距离" - st."逆行距离" * 1.0 / st."行驶距离")
           / (st."上月·逆行距离" * 1.0 / st."上月·行驶距离")
      ELSE 0 END                                   AS imp_back,
    st."路口超速次数" * 1.0 / st."通过路口次数"     AS r_speed,
    CASE WHEN COALESCE(st."上月·通过路口次数", 0) > 0
      THEN (st."上月·路口超速次数" * 1.0 / st."上月·通过路口次数" - st."路口超速次数" * 1.0 / st."通过路口次数")
           / (st."上月·路口超速次数" * 1.0 / st."上月·通过路口次数")
      ELSE 0 END                                   AS imp_speed,
    st."护航戴盔合格骑手数" * 1.0 / st."护航采集骑手数" AS r_helmet,
    CASE WHEN COALESCE(st."上月·护航采集骑手数", 0) > 0
      THEN (st."护航戴盔合格骑手数" * 1.0 / st."护航采集骑手数" - st."上月·护航戴盔合格骑手数" * 1.0 / st."上月·护航采集骑手数")
           / (st."上月·护航戴盔合格骑手数" * 1.0 / st."上月·护航采集骑手数")
      ELSE 0 END                                   AS imp_helmet,  -- 涨幅
    -- 调分项 5、6、调级项
    st."薪资工单无效关单次数"                       AS va5,
    st."蓄客新客下单量"                             AS va6,
    st."路区拉新人数"                               AS laxin,
    st."配送刷单量"                                 AS brush,
    st."虚假补时单量"                               AS fake_add
  FROM stations st
),
-- ---------------------------------------------------------------------
-- 各项得分率（0~100 分档；NULL=本项不考核）
-- ---------------------------------------------------------------------
s AS (
  SELECT b.*,
    -- 1) 2.1km 以内单均配送时长（越低越好）：a=0分档=X*1.15, b=80分档=X*1.05, c=100分档=X
    CASE WHEN v1 >= t1 * 1.15 THEN 0
         WHEN v1 <= t1        THEN 100
         WHEN v1 >= t1 * 1.05 THEN (t1 * 1.15 - v1) / (t1 * 1.15 - t1 * 1.05) * 80
         ELSE 80 + (t1 * 1.05 - v1) / (t1 * 1.05 - t1) * 20 END           AS s1,
    -- 2) 复合严重超时率（越低越好）：0分档=1.80%, 100分档=0.95%（方案的 80 分档留空）
    CASE WHEN v2 >= 0.018  THEN 0
         WHEN v2 <= 0.00095 THEN 100
         ELSE (0.018 - v2) / (0.018 - 0.00095) * 100 END                   AS s2,
    -- 3) 配送准时率（越高越好）：0/80/100 = 88.0% / 94.00% / 96.04%
    CASE WHEN v3 <= 0.88     THEN 0
         WHEN v3 >= 0.9604   THEN 100
         WHEN v3 <= 0.94     THEN (v3 - 0.88) / (0.94 - 0.88) * 80
         ELSE 80 + (v3 - 0.94) / (0.9604 - 0.94) * 20 END                  AS s3,
    -- 4) 排班产能满足率：新开站 14 天内不考核；订单达成率<=80% 按达标计（目标值 80 分档）
    CASE WHEN new_days IS NOT NULL THEN NULL
         WHEN order_acq <= 0.80    THEN 80
         WHEN city = '老城'
           THEN CASE WHEN v4 <= 0.90 THEN 0 WHEN v4 >= 1.05 THEN 100
                     WHEN v4 <= 1.00 THEN (v4 - 0.90) / (1.00 - 0.90) * 80
                     ELSE 80 + (v4 - 1.00) / (1.05 - 1.00) * 20 END
           ELSE CASE WHEN v4 <= 0.95 THEN 0 WHEN v4 >= 1.10 THEN 100
                     WHEN v4 <= 1.05 THEN (v4 - 0.95) / (1.05 - 0.95) * 80
                     ELSE 80 + (v4 - 1.05) / (1.10 - 1.05) * 20 END
    END                                                                   AS s4,
    -- 5) 排班出勤准确率：120/100/80/0 分档（老城 97/95/93/90，新城 93/90/88/85）
    CASE WHEN new_days IS NOT NULL THEN NULL
         WHEN city = '老城' THEN
           CASE WHEN v5 <= 0.90 THEN 0
                WHEN v5 <= 0.93 THEN (v5 - 0.90) / (0.93 - 0.90) * 80
                WHEN v5 <= 0.95 THEN 80 + (v5 - 0.93) / (0.95 - 0.93) * 20
                WHEN v5 <= 0.97 THEN 100 + (v5 - 0.95) / (0.97 - 0.95) * 20
                ELSE 120 END
         ELSE
           CASE WHEN v5 <= 0.85 THEN 0
                WHEN v5 <= 0.88 THEN (v5 - 0.85) / (0.88 - 0.85) * 80
                WHEN v5 <= 0.90 THEN 80 + (v5 - 0.88) / (0.90 - 0.88) * 20
                WHEN v5 <= 0.93 THEN 100 + (v5 - 0.90) / (0.93 - 0.90) * 20
                ELSE 120 END
    END                                                                   AS s5,
    -- 6) A 类骑手完单占比：X>=A 得 100，X<A 得 达成率*100
    CASE WHEN new_days IS NOT NULL THEN NULL
         ELSE MIN(100.0, 100.0 * v6 / t6) END                             AS s6,
    -- 7) A 类骑手人效：0/80/100 分档 = X*0.96 / X*0.98 / X
    CASE WHEN new_days IS NOT NULL THEN NULL
         WHEN v7 <= t7 * 0.96 THEN 0
         WHEN v7 <= t7 * 0.98 THEN (v7 - t7 * 0.96) / (t7 * 0.98 - t7 * 0.96) * 80
         WHEN v7 <= t7        THEN 80 + (v7 - t7 * 0.98) / (t7 * 0.02) * 20
         ELSE 100 END                                                     AS s7,
    -- 8) 配送主做功客诉率(进线口径)（越低越好）：X/Y/Z = 0/80/100 分档，站点差异化
    CASE WHEN v8 >= t8x THEN 0
         WHEN v8 <= t8z THEN 100
         WHEN v8 >= t8y THEN (t8x - v8) / (t8x - t8y) * 80
         ELSE 80 + (t8y - v8) / (t8y - t8z) * 20 END                      AS s8,
    -- 9) 虚假点送达（越低越好）：0/80/100 = 0.24% / 0.20% / 0.16%
    CASE WHEN v9 >= 0.0024  THEN 0
         WHEN v9 <= 0.0016  THEN 100
         WHEN v9 >= 0.0020  THEN (0.0024 - v9) / 0.0004 * 80
         ELSE 80 + (0.0020 - v9) / 0.0004 * 20 END                        AS s9,
    -- 调分 1) 全距离段单均配送时长：a=底线=X*1.15, b=门槛=X*1.05, c=目标=X
    CASE WHEN va1 >= ta1 * 1.15 THEN -5
         WHEN va1 > ta1 * 1.05  THEN (ta1 * 1.15 - va1) / (ta1 * 0.10) * (-5)
         WHEN va1 > ta1         THEN (1 - (va1 - ta1) / (ta1 * 0.05)) * 5
         ELSE 5 END                                                       AS a1,
    -- 调分 2) 骑手行为异常率：门槛 0.032% / 目标 0.024% / 卓越 0.016%
    CASE WHEN va2 > 0.00032 THEN -5
         WHEN va2 > 0.00024 THEN -5 * (va2 - 0.00024) / (0.00032 - 0.00024)
         WHEN va2 > 0.00016 THEN  5 * (0.00024 - va2) / (0.00024 - 0.00016)
         ELSE 5 END                                                       AS a2,
    -- 调分 3) 配送原因取消订单占比：日维度，超目标(0.100%)每天 -2 分，当月上限 -10
    -2.0 * MIN(va3_days, 5)                                               AS a3,
    -- 调分 4) 安全管理：闯红灯率 / 逆行率 / 路口超速率 / 戴盔率，各 ±1.25
    ( CASE WHEN r_light <= 0.19 THEN 1.25
           WHEN imp_light >= 0.10 THEN 1.25
           WHEN r_light <= 0.29 OR imp_light >= 0.05 THEN 0
           ELSE -1.25 END
    + CASE WHEN r_back <= 0.032 THEN 1.25
           WHEN imp_back >= 0.10 THEN 1.25
           WHEN r_back <= 0.048 OR imp_back >= 0.05 THEN 0
           ELSE -1.25 END
    + CASE WHEN r_speed <= 0.032 THEN 1.25
           WHEN imp_speed >= 0.10 THEN 1.25
           WHEN r_speed <= 0.048 OR imp_speed >= 0.05 THEN 0
           ELSE -1.25 END
    + CASE WHEN r_helmet >= 0.90 THEN 1.25
           WHEN imp_helmet >= 0.10 THEN 1.25
           WHEN r_helmet >= 0.75 OR imp_helmet >= 0.05 THEN 0
           ELSE -1.25 END )                                               AS a4,
    -- 调分 5) 薪资工单无效关单次数：-1 分/次，区间 [-10,0]
    -1.0 * MIN(va5, 10)                                                   AS a5,
    -- 调分 6) 筹建站员工地推试点：蓄客新客每 30 单 +0.1 分，上限 2 分
    MIN(2.0, CAST(va6 / 30 AS INTEGER) * 0.1)                             AS a6
  FROM b
)
-- ---------------------------------------------------------------------
-- 权重项（9 项，满分 100）
-- ---------------------------------------------------------------------
INSERT INTO item_scores
SELECT sid, '2.1km 以内单均配送时长', '权重项', ROUND(v1, 2), ROUND(s1 * 0.10, 2),
       printf('分值10；目标值X=%.2f，0分档=X*1.15=%.2f，80分档=X*1.05=%.2f（越低越好）；得分率%.1f%%',
              t1, t1 * 1.15, t1 * 1.05, s1)
FROM s
UNION ALL
SELECT sid, '复合严重超时率', '权重项', ROUND(v2, 6), ROUND(s2 * 0.10, 2),
       printf('分值10；加权超时单量(8-30分*1+30-60分*3+>=60分*10)=%d，推配送%d；0分档1.80%%，100分档0.95%%（方案未给80分档，按0↔100分档线性）；得分率%.1f%%',
              CAST(ROUND(v2 * tp) AS INTEGER), tp, s2)
FROM s
UNION ALL
SELECT sid, '配送准时率', '权重项', ROUND(v3, 6), ROUND(s3 * 0.10, 2),
       printf('分值10；(推配送-配送超时单-未计入超时的虚假单)/推配送；0/80/100分档=88.0%%/94.00%%/96.04%%；得分率%.1f%%', s3)
FROM s
UNION ALL
SELECT sid, '排班产能满足率', '权重项', ROUND(v4, 6), ROUND(s4 * 0.10, 2),
       CASE WHEN new_days IS NOT NULL
              THEN printf('新开站自首日单量>50起14天内不考核（本月运营%d天，全月都在剔除期内），按4.10(3)①本项不考核，得分记NULL',
                          (SELECT COUNT(*) FROM days d WHERE d.站点编号 = s.sid))
            WHEN order_acq <= 0.80
              THEN printf('订单达成率=推配送/预估=%.1f%%<=80%%，按剔除规则②当日按达标（目标值80分档）计；需求人数=min(推配送,预估*1.05)/安全人效；得分率80.0%%', order_acq * 100)
            ELSE printf('分值10；%s档：0/80/100分档=%s；需求人数=min(推配送,预估*1.05)/安全人效；有效排班骑手数/需求人数；得分率%.1f%%',
                        city,
                        CASE WHEN city = '老城' THEN '90%/100%/105%' ELSE '95%/105%/110%' END,
                        s4) END
FROM s
UNION ALL
SELECT sid, '排班出勤准确率', '权重项', ROUND(v5, 6), ROUND(s5 * 0.10, 2),
       CASE WHEN new_days IS NOT NULL
              THEN printf('新开站自首日单量>50起14天内不考核（本月运营%d天，全月都在剔除期内），按4.11(2)⑤本项不考核，得分记NULL',
                          (SELECT COUNT(*) FROM days d WHERE d.站点编号 = s.sid))
            ELSE printf('分值10；%s档：0/80/100/120分档=%s；有排班且考勤正常骑手数/有排班骑手数；得分率%.1f%%',
                        city,
                        CASE WHEN city = '老城' THEN '90%/93%/95%/97%' ELSE '85%/88%/90%/93%' END,
                        s5) END
FROM s
UNION ALL
SELECT sid, 'A 类骑手完单占比', '权重项', ROUND(v6, 6), ROUND(s6 * 0.10, 2),
       CASE WHEN new_days IS NOT NULL
              THEN '新开站60天以内无核心运力目标，按方案4.6(4)权重迁移至排班产能满足率/排班出勤准确率，本项不考核，得分记NULL'
            ELSE printf('分值10；目标A=%.4f；实际X=整月A类骑手完成单量/整月站点总完单；X>=A得100，否则X/A*100；得分率%.1f%%', t6, s6) END
FROM s
UNION ALL
SELECT sid, 'A 类骑手人效', '权重项', ROUND(v7, 4), ROUND(s7 * 0.10, 2),
       CASE WHEN new_days IS NOT NULL
              THEN '新开站60天以内无核心运力目标，按方案4.7(4)权重迁移至排班产能满足率/排班出勤准确率，本项不考核，得分记NULL'
            ELSE printf('分值10；目标X=%.2f，0/80/100分档=%.2f/%.2f/%.2f；实际=整月A类骑手完成单量/A类骑手出勤人天；得分率%.1f%%',
                        t7, t7 * 0.96, t7 * 0.98, t7, s7) END
FROM s
UNION ALL
SELECT sid, '配送主做功客诉率(进线口径)', '权重项', ROUND(v8, 6), ROUND(s8 * 0.20, 2),
       printf('分值20；灯塔下发X/Y/Z=%.4f/%.4f/%.4f（0/80/100分档）；实际=配送主做功工单量/推配送；得分率%.1f%%',
              t8x, t8y, t8z, s8)
FROM s
UNION ALL
SELECT sid, '虚假点送达', '权重项', ROUND(v9, 6), ROUND(s9 * 0.10, 2),
       printf('分值10；实际=虚假点送达单量/配送完成单量；0/80/100分档=0.24%%/0.20%%/0.16%%；得分率%.1f%%', s9)
FROM s
-- ---------------------------------------------------------------------
-- 调分项（6 项）
-- ---------------------------------------------------------------------
UNION ALL
SELECT sid, '全距离段单均配送时长', '调分项', ROUND(va1, 2), ROUND(a1, 2),
       printf('区间[-5,5]；目标X=%.2f，底线=X*1.15=%.2f，门槛=X*1.05=%.2f；实际=%.2f；按4.13区间线性；得分%.2f',
              ta1, ta1 * 1.15, ta1 * 1.05, va1, a1)
FROM s
UNION ALL
SELECT sid, '骑手行为异常率', '调分项', ROUND(va2, 6), ROUND(a2, 2),
       printf('区间[-5,5]；门槛0.032%%/目标0.024%%/卓越0.016%%；实际=行为类客诉单量/推配送；得分%.2f', a2)
FROM s
UNION ALL
SELECT sid, '配送原因取消订单占比', '调分项', ROUND(va3, 6), ROUND(a3, 2),
       printf('区间[-10,0]；目标值0.100%%；日维度超目标天数=%d，每天-2分（当月上限-10，即最多记5天）；得分%.2f',
              va3_days, a3)
FROM s
UNION ALL
SELECT sid, '安全管理', '调分项', NULL, ROUND(a4, 2),
       printf('区间[-5,5]；闯红灯率%.2f%%(改善%.1f%%)/逆行率%.2f%%(改善%.1f%%)/路口超速率%.2f%%(改善%.1f%%)/戴盔率%.2f%%(改善%.1f%%)，各指标挑战值或改善值达标+1.25、未达门槛且改善<5%%记-1.25，其余0；得分%.2f',
              r_light * 100, imp_light * 100, r_back * 100, imp_back * 100,
              r_speed * 100, imp_speed * 100, r_helmet * 100, imp_helmet * 100, a4)
FROM s
UNION ALL
SELECT sid, '薪资工单无效关单次数', '调分项', va5, ROUND(a5, 2),
       printf('区间[-10,0]；无效关单%d次，-1分/次；得分%.2f', va5, a5)
FROM s
UNION ALL
SELECT sid, '筹建站员工地推试点', '调分项', va6, ROUND(a6, 2),
       CASE WHEN laxin < 10
              THEN printf('区间[0,2]；路区拉新人数%d<10未达门槛，得分0', laxin)
            ELSE printf('区间[0,2]；路区拉新人数%d（>=10达标）；蓄客新客下单%d单，每30单+0.1分，上限2分；得分%.2f',
                        laxin, va6, a6) END
FROM s
-- ---------------------------------------------------------------------
-- 调级项（不打分，得分 NULL；得分记 NULL，触发情况见说明）
-- ---------------------------------------------------------------------
UNION ALL
SELECT sid, '配送刷单量', '调级项', brush, NULL,
       CASE WHEN brush >= 100 THEN printf('触发：X=%d>=100，站点排名降至极差', brush)
            WHEN brush >= 50  THEN printf('触发：50<=X=%d<100，站点排名降1级', brush)
            ELSE printf('未触发：X=%d<50', brush) END
FROM s
UNION ALL
SELECT sid, '虚假补时单量', '调级项', fake_add, NULL,
       CASE WHEN fake_add >= 200 THEN printf('触发：X=%d>=200，站点排名降至极差', fake_add)
            WHEN fake_add >= 100 THEN printf('触发：100<=X=%d<200，站点排名降1级', fake_add)
            ELSE printf('未触发：X=%d<100', fake_add) END
FROM s;

-- ---------------------------------------------------------------------
-- 总分 = 权重项得分 + 调分项
-- ---------------------------------------------------------------------
INSERT INTO totals
SELECT i.站点编号,
       ROUND(SUM(CASE WHEN i.类别 = '权重项' THEN i.得分 END), 2),
       ROUND(SUM(CASE WHEN i.类别 = '调分项' THEN i.得分 END), 2),
       ROUND(SUM(CASE WHEN i.类别 = '权重项' THEN i.得分 END)
           + SUM(CASE WHEN i.类别 = '调分项' THEN i.得分 END), 2),
       printf('%s；权重项计入%d项，权重项分值合计%.0f（排班出勤准确率设120分档，该分项得分可高于分值）；调分项%d项',
              CASE WHEN st.新开业天数 IS NOT NULL
                   THEN '新开站：排班产能满足率/排班出勤准确率（14天剔除）与A类骑手完单占比/A类骑手人效（60天内无核心运力目标）共4项不考核，总分按实际权重相加，未做等比放大'
                   ELSE '9项权重项全部考核' END,
              COUNT(CASE WHEN i.类别 = '权重项' AND i.得分 IS NOT NULL THEN 1 END),
              CASE WHEN st.新开业天数 IS NOT NULL THEN 60.0 ELSE 100.0 END,
              COUNT(CASE WHEN i.类别 = '调分项' THEN 1 END))
FROM item_scores i
JOIN stations st ON st.站点编号 = i.站点编号
GROUP BY i.站点编号
ORDER BY i.站点编号;
