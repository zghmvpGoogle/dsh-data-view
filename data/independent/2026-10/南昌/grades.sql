-- =====================================================================
-- 独立复算（合成数据）：站点评级、奖金包与奖罚
-- 依据：当前目录 scheme.txt 五.2 站点评级、5.3~5.6 奖惩/分配/扣款/补充规则、
--       4.15/4.16 调级项（承接 recompute.sql 的 item_scores、totals）
-- 输出：grades(站点编号, 评级, 说明)、payout(站点编号, 奖金, 扣罚, 说明)
-- 前提：先执行 recompute.sql（本文件依赖 item_scores、totals）。
-- 歧义处理见 notes.md；方案表格仅 B 级给出目标线 91/安全线 77，A/C/D 行留空，
--       本文件按“全难度共用 91/77”处理并在说明中注明。
-- =====================================================================
PRAGMA foreign_keys = OFF;

DROP TABLE IF EXISTS grades;
DROP TABLE IF EXISTS payout;
DROP TABLE IF EXISTS _gdetail;

CREATE TABLE grades (站点编号 TEXT, 评级 TEXT, 说明 TEXT);
CREATE TABLE payout (站点编号 TEXT, 奖金 REAL, 扣罚 REAL, 说明 TEXT);

-- ---------------------------------------------------------------------
-- 评级明细（中间表，最后删除）：基础评级 → 5.2 强排 → 5.6 豁免 → 调级项
-- ---------------------------------------------------------------------
CREATE TABLE _gdetail AS
WITH
cfg AS (SELECT 91.0 AS target_line, 77.0 AS safe_line),
st AS (                                  -- 站点 + 总分 + 单量（单量取“配送完成单量”，异常/大网单无数据）
  SELECT s.站点编号, s.站点名称, s.站点难度, s.新老城, s.排名区域,
         s.配送完成单量 * 1.0      AS vol,
         s.配送刷单量              AS brush_cnt,
         s.虚假补时单量            AS fake_ext_cnt,
         s.客诉单量 * 1.0          AS comp_cnt,
         s.推配送订单 * 1.0        AS push,
         s."下发目标·配送主做功客诉率(进线口径)·X" AS ks_x,
         s."下发目标·配送主做功客诉率(进线口径)·Y" AS ks_y,
         s."下发目标·配送主做功客诉率(进线口径)·Z" AS ks_z,
         t.权重项得分, t.调分合计, t.总分
    FROM stations s
    JOIN totals t ON t.站点编号 = s.站点编号
),
th AS (                                  -- 5.6 三项强排用：配送准时率 + 复合严重超时率 的折算得分
  SELECT 站点编号, ROUND(SUM(得分), 2) AS two_sum
    FROM item_scores
   WHERE 考核项 IN ('配送准时率', '复合严重超时率')
   GROUP BY 站点编号
),
tr AS (                                  -- 5.6 第三项：配送客诉率 = 客诉单量/推配送订单，按 4.4 下发的 X/Y/Z 负向计分
  SELECT st.站点编号,
         ROUND(CASE WHEN comp_cnt / push >= ks_x THEN 0.0
                    WHEN comp_cnt / push >  ks_y THEN (ks_x - comp_cnt / push) / (ks_x - ks_y) * 80.0
                    WHEN comp_cnt / push >  ks_z THEN 80.0 + (ks_y - comp_cnt / push) / (ks_y - ks_z) * 20.0
                    ELSE 100.0 END, 2) AS comp_score_pct
    FROM st
),
grp AS (SELECT 排名区域, COUNT(*) AS grp_n FROM st GROUP BY 排名区域),
base AS (                                -- 基础评级：3=优秀 2=待强排 0=极差候选
  SELECT st.*,
         th.two_sum,
         ROUND(th.two_sum + tr.comp_score_pct * 20.0 / 100.0, 4) AS three_score,
         CASE WHEN st.总分 >= (SELECT target_line FROM cfg) THEN 3
              WHEN st.总分 >= (SELECT safe_line  FROM cfg) THEN 2
              ELSE 0 END AS base_rank
    FROM st
    JOIN th ON th.站点编号 = st.站点编号
    JOIN tr ON tr.站点编号 = st.站点编号
),
bkt AS (                                 -- 5.2(2)(3) 强排位置：仅统计“总得分在目标线与安全线之间”的站点单量
  SELECT 站点编号,
         ROUND((COALESCE(SUM(vol) OVER (PARTITION BY 排名区域 ORDER BY 总分 DESC, 站点编号
                                       ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)
                + SUM(vol) OVER (PARTITION BY 排名区域 ORDER BY 总分 DESC, 站点编号
                                 ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW))
               / (2.0 * SUM(vol) OVER (PARTITION BY 排名区域)), 4) AS mid_pos
    FROM base
   WHERE base_rank = 2
),
mid AS (                                 -- 位置【0,40%】→良好，其余合格
  SELECT b.*, bk.mid_pos
    FROM base b
    LEFT JOIN bkt bk ON bk.站点编号 = b.站点编号
),
brk AS (                                 -- 5.6 安全线以下：仅组内极差候选参与三项得分强排
  SELECT m.站点编号,
         ROW_NUMBER() OVER (PARTITION BY m.排名区域
                            ORDER BY CASE WHEN m.brush_cnt >= 50 OR m.fake_ext_cnt >= 100 THEN 1 ELSE 0 END,
                                     m.three_score DESC, m.站点编号) AS below_rank
    FROM mid m
   WHERE m.base_rank = 0
),
below AS (                               -- 5.6 组内极差占比 + 逐站三项得分名次（调级违规站排在末尾、不参与豁免）
  SELECT m.*,
         g.grp_n,
         ROUND(1.0 * SUM(CASE WHEN m.base_rank = 0 THEN 1 ELSE 0 END)
                     OVER (PARTITION BY m.排名区域) / g.grp_n, 4) AS below_ratio,
         r.below_rank
    FROM mid m
    JOIN grp g ON g.排名区域 = m.排名区域
    LEFT JOIN brk r ON r.站点编号 = m.站点编号
),
final AS (
  SELECT b.*,
         CASE WHEN b.base_rank = 3 THEN 3
              WHEN b.base_rank = 2 THEN (CASE WHEN b.mid_pos <= 0.40 THEN 2 ELSE 1 END)
              WHEN b.below_ratio > 0.20
                   AND b.brush_cnt < 50 AND b.fake_ext_cnt < 100
                   AND b.below_rank <= FLOOR(0.20 * b.grp_n) THEN 1
              ELSE 0 END AS pre_rank,     -- 5.2/5.6 之后的评级（3优秀 2良好 1合格 0极差）
         CASE WHEN b.brush_cnt >= 100 THEN 2 WHEN b.brush_cnt >= 50 THEN 1 ELSE 0 END AS rb_level,
         CASE WHEN b.fake_ext_cnt >= 200 THEN 2 WHEN b.fake_ext_cnt >= 100 THEN 1 ELSE 0 END AS bt_level,
         CASE WHEN b.base_rank = 2 AND b.mid_pos > 0.40 THEN 1
              WHEN b.base_rank = 2 THEN 2
              ELSE b.base_rank END AS mid_rank,
         b.vol AS 单量
    FROM below b
),
fin AS (
  SELECT f.*,
         CASE WHEN f.rb_level = 2 OR f.bt_level = 2 THEN 0
              WHEN f.pre_rank - (CASE WHEN f.rb_level = 1 THEN 1 ELSE 0 END)
                              - (CASE WHEN f.bt_level = 1 THEN 1 ELSE 0 END) < 0 THEN 0
              ELSE f.pre_rank - (CASE WHEN f.rb_level = 1 THEN 1 ELSE 0 END)
                             - (CASE WHEN f.bt_level = 1 THEN 1 ELSE 0 END) END AS final_rank
    FROM final f
)
SELECT 站点编号, 站点名称, 站点难度, 排名区域, 总分, 单量,
       three_score, below_ratio, below_rank, grp_n, mid_pos,
       base_rank, pre_rank, rb_level, bt_level, brush_cnt, fake_ext_cnt, final_rank,
       CASE pre_rank WHEN 3 THEN '优秀' WHEN 2 THEN '良好' WHEN 1 THEN '合格' ELSE '极差' END AS pre_grade,
       vol
  FROM fin;

-- ---------------------------------------------------------------------
-- grades：评级（等级名照抄方案：优秀 / 良好 / 合格 / 极差）
-- ---------------------------------------------------------------------
INSERT INTO grades
SELECT 站点编号,
       CASE final_rank WHEN 3 THEN '优秀' WHEN 2 THEN '良好' WHEN 1 THEN '合格' ELSE '极差' END,
       -- 基础评级与总分
       printf('总分%.2f（权重项%.2f+调分%.2f）；目标线91/安全线77（方案仅列B级数值，A/C/D行留空，按全难度共用91/77）', 总分,
              (SELECT 权重项得分 FROM totals WHERE totals.站点编号 = _gdetail.站点编号),
              (SELECT 调分合计 FROM totals WHERE totals.站点编号 = _gdetail.站点编号))
       || CASE base_rank
            WHEN 3 THEN '；总分≥目标线→优秀'
            WHEN 2 THEN printf('；总分在[77,91)内：%s组内按总得分强排，位置%.2f%%（=(前序单量+含本站单量)/(2×组内该区间单量)），%s',
                               排名区域, mid_pos * 100.0, CASE WHEN mid_pos <= 0.40 THEN '≤40%→良好' ELSE '>40%→合格' END)
            ELSE printf('；总分<安全线：%s组极差占比%.2f%%%s，按[配送准时率+复合严重超时率+配送客诉率]折算得分%.2f 组内强排第%d/%d，%s',
                        排名区域, below_ratio * 100.0,
                        CASE WHEN below_ratio > 0.20 THEN '（>20%，触发5.6(1)强排）' ELSE '（≤20%，不豁免）' END,
                        three_score, COALESCE(below_rank, 0), grp_n,
                        CASE WHEN below_ratio > 0.20 AND brush_cnt < 50 AND fake_ext_cnt < 100
                                  AND below_rank <= FLOOR(0.20 * grp_n) THEN '前20%划线内→合格'
                             WHEN brush_cnt >= 50 OR fake_ext_cnt >= 100 THEN '因调级项违规，按5.6(2)不做豁免→极差'
                             ELSE '20%划线外→极差' END)
         END
       || '；调级项：' || CASE WHEN rb_level = 0 AND bt_level = 0 THEN '无触发'
            ELSE TRIM(CASE WHEN rb_level = 2 THEN printf('配送刷单量%g(≥100)→降至极差', brush_cnt * 1.0)
                           WHEN rb_level = 1 THEN printf('配送刷单量%g(50~99)→降1级', brush_cnt * 1.0) ELSE '' END
                 || CASE WHEN rb_level > 0 AND bt_level > 0 THEN '，' ELSE '' END
                 || CASE WHEN bt_level = 2 THEN printf('虚假补时单量%g(≥200)→降至极差', fake_ext_cnt * 1.0)
                         WHEN bt_level = 1 THEN printf('虚假补时单量%g(100~199)→降1级', fake_ext_cnt * 1.0) ELSE '' END)
         END
       || printf('；调级前评级=%s，调级后评级=%s', pre_grade,
                 CASE final_rank WHEN 3 THEN '优秀' WHEN 2 THEN '良好' WHEN 1 THEN '合格' ELSE '极差' END)
  FROM _gdetail;

-- ---------------------------------------------------------------------
-- payout：奖金包、分配、扣罚
-- 单量：方案 5.3/5.4/5.5 均以“配送完成单量（剔除异常订单）”计；数据无异常单/大网单标识，按 配送完成单量 计
-- 奖金包 = 0.3元/单 × 城市配送完成单量 + 极差站点扣罚合计 + 其他项(0)
-- ---------------------------------------------------------------------
INSERT INTO payout
WITH
cfg2 AS (SELECT 0.3 AS base_reward),
ext AS (                                  -- 极差站点按单量降序强排，30%单量覆盖内 0.05 元/单，其余 0.1 元/单
  SELECT d.*,
         SUM(d.vol) OVER (ORDER BY d.vol DESC, d.站点编号
                          ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum_vol,
         SUM(d.vol) OVER () AS ext_vol
    FROM _gdetail d
   WHERE d.final_rank = 0
),
ext2 AS (
  SELECT ext.*,
         ROUND(CASE
           WHEN pre_rank = 0 AND (rb_level > 0 OR bt_level > 0)
                THEN 0.10                       -- 4.15/4.16：已为极差站点违规→奖励清零且 -0.1 元/单
           WHEN (0.30 * ext_vol - (cum_vol - vol)) >= 0.50 * vol
                THEN 0.05                       -- 该站单量一半及以上落在前 30% 单量内
           ELSE 0.10 END, 2) AS pen_rate
    FROM ext
),
pen AS (
  SELECT ext2.站点编号, ext2.vol, ext2.pen_rate,
         ROUND(ext2.vol * ext2.pen_rate, 2) AS penalty
    FROM ext2
),
pool AS (
  SELECT ROUND((SELECT base_reward FROM cfg2) * (SELECT SUM(vol) FROM _gdetail)
               + COALESCE((SELECT SUM(penalty) FROM pen), 0), 2) AS bonus_pool,
         (SELECT SUM(vol) FROM _gdetail) AS city_vol,
         COALESCE((SELECT SUM(penalty) FROM pen), 0) AS penalty_sum
),
mult AS (                                 -- 优秀3 / 良好2 / 合格1；极差无分配资格
  SELECT d.站点编号, d.vol, d.final_rank,
         CASE d.final_rank WHEN 3 THEN 3 WHEN 2 THEN 2 WHEN 1 THEN 1 ELSE 0 END AS m
    FROM _gdetail d
),
den AS (SELECT SUM(vol * m) AS denom FROM mult WHERE m > 0)
SELECT d.站点编号,
       CASE WHEN d.final_rank = 0 THEN 0.0
            ELSE ROUND(d.vol * (SELECT m FROM mult WHERE mult.站点编号 = d.站点编号)
                       * (SELECT bonus_pool FROM pool) / (SELECT denom FROM den), 2) END AS 奖金,
       CASE WHEN d.final_rank = 0 THEN COALESCE((SELECT penalty FROM pen WHERE pen.站点编号 = d.站点编号), 0.0)
            ELSE 0.0 END AS 扣罚,
       CASE WHEN d.final_rank = 0 THEN
            printf('评级=极差，无分配资格；完成单量%.0f，扣罚单价%.2f元/单（%s），扣罚%.2f元；当月奖金包%.2f元=0.3×城市完成单量%.0f+极差扣罚合计%.2f+其他项0',
                   d.vol, COALESCE((SELECT pen_rate FROM pen WHERE pen.站点编号 = d.站点编号), 0.1),
                   CASE WHEN d.pre_rank = 0 AND (d.rb_level > 0 OR d.bt_level > 0)
                             THEN '已为极差站点触发调级项→奖励清零且-0.1元/单'
                        WHEN COALESCE((SELECT pen_rate FROM pen WHERE pen.站点编号 = d.站点编号), 0) = 0.05
                             THEN '极差站点30%单量覆盖内'
                        ELSE '极差站点后70%单量覆盖' END,
                   COALESCE((SELECT penalty FROM pen WHERE pen.站点编号 = d.站点编号), 0),
                   (SELECT bonus_pool FROM pool), (SELECT city_vol FROM pool), (SELECT penalty_sum FROM pool))
            ELSE
            printf('评级=%s，有分配资格，奖励倍数%d；完成单量%.0f，加权单量合计%.0f；奖金=单量×倍数×奖金包/Σ(各级单量×倍数)=%.0f×%d×%.2f/%.0f=%.2f元；当月奖金包%.2f元=0.3×城市完成单量%.0f+极差扣罚合计%.2f',
                   CASE d.final_rank WHEN 3 THEN '优秀' WHEN 2 THEN '良好' ELSE '合格' END,
                   (SELECT m FROM mult WHERE mult.站点编号 = d.站点编号),
                   d.vol, (SELECT denom FROM den),
                   d.vol, (SELECT m FROM mult WHERE mult.站点编号 = d.站点编号),
                   (SELECT bonus_pool FROM pool), (SELECT denom FROM den),
                   ROUND(d.vol * (SELECT m FROM mult WHERE mult.站点编号 = d.站点编号)
                         * (SELECT bonus_pool FROM pool) / (SELECT denom FROM den), 2),
                   (SELECT bonus_pool FROM pool), (SELECT city_vol FROM pool), (SELECT penalty_sum FROM pool))
       END
  FROM _gdetail d;

DROP TABLE _gdetail;