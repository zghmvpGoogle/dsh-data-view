-- grades.sql —— 独立复算：按 scheme.txt《七、5 激励规则》原文，在 recompute.sql 的 totals/item_scores 基础上
-- 计算各站点评级（grades）与奖金/扣罚（payout）。全部为合成数据复算结果。
-- 口径与歧义处理见 notes.md。

DROP TABLE IF EXISTS grades;
DROP TABLE IF EXISTS payout;

CREATE TABLE grades (
  站点编号 TEXT,
  评级     TEXT,   -- '优秀' | '良好' | '合格' | '极差'
  说明     TEXT
);

CREATE TABLE payout (
  站点编号 TEXT,
  奖金     REAL,   -- 正数金额（元），无则 0
  扣罚     REAL,   -- 正数金额（元），无则 0
  说明     TEXT
);

INSERT INTO grades (站点编号, 评级, 说明)
WITH
-- 5.5(4) 目标线/安全线
cfg(难度, 目标线, 安全线) AS (
  VALUES
    ('A', 100.0, 80.0),
    ('B',  98.0, 78.0),
    ('C',  95.0, 75.0),
    ('D',  92.0, 70.0)
),
s AS (
  SELECT st.*, t.总分
  FROM stations st
  JOIN totals t ON t.站点编号 = st.站点编号
),
base AS (
  SELECT s.*, c.目标线, c.安全线,
         CASE
           WHEN s.总分 >= c.目标线 THEN '优秀'
           WHEN s.总分 >= c.安全线 THEN '中段'   -- 安全线~目标线，需按 5.2 强排
           ELSE '极差'
         END AS 基础档
  FROM s
  JOIN cfg c ON c.难度 = s.站点难度
),
-- 5.6(1) 核心三项得分：配送准时率 + 复合严重超时率 + 配送主做功客诉率(进线口径)
core AS (
  SELECT 站点编号, SUM(得分) AS 核心得分
  FROM item_scores
  WHERE 考核项 IN ('配送准时率','复合严重超时率','配送主做功客诉率(进线口径)')
  GROUP BY 站点编号
),
-- 4.15/4.16 调级项触发档位
viol AS (
  SELECT 站点编号,
         CASE WHEN 配送刷单量 >= 100 THEN 1 ELSE 0 END AS 刷单至极差,
         CASE WHEN 配送刷单量 >= 50 AND 配送刷单量 < 100 THEN 1 ELSE 0 END AS 刷单降1,
         CASE WHEN 虚假补时单量 >= 200 THEN 1 ELSE 0 END AS 补时至极差,
         CASE WHEN 虚假补时单量 >= 100 AND 虚假补时单量 < 200 THEN 1 ELSE 0 END AS 补时降1,
         CASE WHEN 配送刷单量 >= 50 OR 虚假补时单量 >= 100 THEN 1 ELSE 0 END AS 有调级
  FROM s
),
-- 5.2(3) 中段站点在排名区域内按总分降序、以配送完成单量计算强排位置（累计单量的区间中点）
midcalc AS (
  SELECT b.站点编号, b.排名区域, b.配送完成单量,
         SUM(b.配送完成单量) OVER (
           PARTITION BY b.排名区域
           ORDER BY b.总分 DESC, b.站点编号
           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
         ) AS 累计单量,
         SUM(b.配送完成单量) OVER (PARTITION BY b.排名区域) AS 组内单量
  FROM base b
  WHERE b.基础档 = '中段'
),
midpos AS (
  SELECT 站点编号,
         (累计单量 + (累计单量 - 配送完成单量)) * 1.0
           / (2.0 * 组内单量) AS 强排位置
  FROM midcalc
),
after_mid AS (
  SELECT b.*, m.强排位置,
         CASE
           WHEN b.基础档 = '中段' THEN
             CASE WHEN m.强排位置 <= 0.40 + 1e-9 THEN '良好' ELSE '合格' END
           ELSE b.基础档
         END AS 中段后评级
  FROM base b
  LEFT JOIN midpos m ON m.站点编号 = b.站点编号
),
-- 5.6 组内极差站占比与核心三项强排名次
grp AS (
  SELECT 排名区域, COUNT(*) AS 组内站数, SUM(配送完成单量) AS 组内单量
  FROM base
  GROUP BY 排名区域
),
bad AS (
  SELECT * FROM base WHERE 基础档 = '极差'
),
badcnt AS (
  SELECT b.排名区域, COUNT(*) AS 极差站数, g.组内站数, g.组内单量
  FROM bad b
  JOIN grp g ON g.排名区域 = b.排名区域
  GROUP BY b.排名区域, g.组内站数, g.组内单量
),
badrank AS (
  SELECT b.站点编号, b.排名区域, b.总分,
         COALESCE(c.核心得分, 0) AS 核心得分,
         bc.极差站数, bc.组内站数,
         -- 5.6(1) 文字为“组总站数20%”，但示例为 6 个极差站豁免 2 个（=ceil(6*20%)）；
         -- 按示例取“极差候选站数的 20%（向上取整）”，见 notes.md。
         CASE WHEN bc.极差站数 * 1.0 / bc.组内站数 > 0.20 + 1e-12
              THEN (bc.极差站数 + 4) / 5
              ELSE 0 END AS 豁免名额,
         ROW_NUMBER() OVER (
           PARTITION BY b.排名区域
           ORDER BY COALESCE(c.核心得分, 0) DESC, b.总分 DESC, b.站点编号
         ) AS 核心名次
  FROM bad b
  JOIN badcnt bc ON bc.排名区域 = b.排名区域
  LEFT JOIN core c ON c.站点编号 = b.站点编号
),
supp AS (
  SELECT a.*,
         COALESCE(v.刷单至极差, 0) AS 刷单至极差,
         COALESCE(v.刷单降1, 0)   AS 刷单降1,
         COALESCE(v.补时至极差, 0) AS 补时至极差,
         COALESCE(v.补时降1, 0)   AS 补时降1,
         COALESCE(v.有调级, 0)     AS 有调级,
         br.核心得分, br.核心名次, br.极差站数, br.组内站数, br.豁免名额,
         CASE
           WHEN a.基础档 = '极差' THEN
             CASE WHEN br.豁免名额 > 0
                   AND br.核心名次 <= br.豁免名额
                   AND COALESCE(v.有调级, 0) = 0
                  THEN '合格' ELSE '极差' END
           ELSE a.中段后评级
         END AS 补充后评级
  FROM after_mid a
  LEFT JOIN badrank br ON br.站点编号 = a.站点编号
  LEFT JOIN viol v ON v.站点编号 = a.站点编号
),
ranked AS (
  SELECT supp.*,
         CASE supp.补充后评级
           WHEN '优秀' THEN 4 WHEN '良好' THEN 3 WHEN '合格' THEN 2 ELSE 1
         END AS r0
  FROM supp
),
final AS (
  SELECT ranked.*,
         CASE
           WHEN 刷单至极差 = 1 THEN 1
           WHEN 刷单降1 = 1 THEN MAX(1, r0 - 1)
           ELSE r0
         END AS r1
  FROM ranked
),
final2 AS (
  SELECT final.*,
         CASE
           WHEN 补时至极差 = 1 THEN 1
           WHEN 补时降1 = 1 THEN MAX(1, r1 - 1)
           ELSE r1
         END AS r2
  FROM final
)
SELECT 站点编号,
       CASE r2 WHEN 4 THEN '优秀' WHEN 3 THEN '良好' WHEN 2 THEN '合格' ELSE '极差' END AS 评级,
       '总分' || printf('%.2f', 总分)
         || '；' || 站点难度 || '级目标线' || printf('%.0f', 目标线)
         || '/安全线' || printf('%.0f', 安全线)
         || '；基础评级' || 基础档
         || CASE
              WHEN 基础档 = '中段' THEN
                '；5.2强排位置' || printf('%.2f%%', 强排位置 * 100)
                || '（≤40%为良好，否则合格；按总分降序、配送完成单量累计中点）'
              ELSE ''
            END
         || CASE
              WHEN 基础档 = '极差' THEN
                '；5.6组内极差站' || 极差站数 || '/' || 组内站数
                || '=' || printf('%.1f%%', 极差站数 * 100.0 / 组内站数)
                || CASE WHEN 极差站数 * 1.0 / 组内站数 > 0.20 + 1e-12
                        THEN '（>20%，触发补充规则）' ELSE '（未>20%，不触发）' END
                || '，核心三项得分' || printf('%.2f', 核心得分)
                || '，组内核心强排名' || 核心名次 || '/' || 极差站数
                || CASE WHEN 豁免名额 > 0
                        THEN '，前' || 豁免名额 || '名可豁免'
                        ELSE '，无豁免名额' END
                || CASE WHEN 补充后评级 = '合格' THEN '→豁免为合格' ELSE '' END
                || CASE WHEN 有调级 = 1 AND 豁免名额 > 0 AND 核心名次 <= 豁免名额
                        THEN '（本站触发调级项，按5.6(2)不予豁免）' ELSE '' END
              ELSE ''
            END
         || CASE
              WHEN 有调级 = 1 THEN
                '；调级项：配送刷单量' || printf('%.0f', 配送刷单量)
                || '单、虚假补时单量' || printf('%.0f', 虚假补时单量) || '单→'
                || CASE WHEN 刷单至极差 = 1 THEN '配送刷单≥100降至极差'
                        WHEN 刷单降1 = 1 THEN '配送刷单50~99降1级'
                        ELSE '' END
                || CASE WHEN (刷单至极差 = 1 OR 刷单降1 = 1)
                          AND (补时至极差 = 1 OR 补时降1 = 1)
                        THEN '；' ELSE '' END
                || CASE WHEN 补时至极差 = 1 THEN '虚假补时≥200降至极差'
                        WHEN 补时降1 = 1 THEN '虚假补时100~199降1级'
                        ELSE '' END
                || '；连续降级后为'
                || CASE r2 WHEN 4 THEN '优秀' WHEN 3 THEN '良好' WHEN 2 THEN '合格' ELSE '极差' END
              ELSE ''
            END AS 说明
FROM final2
ORDER BY 站点编号;

-- payout：奖金包与分配按 5.3/5.4；极差站扣罚按 5.5。金额四舍五入到分。
INSERT INTO payout (站点编号, 奖金, 扣罚, 说明)
WITH
cfg(难度, 目标线, 安全线) AS (
  VALUES
    ('A', 100.0, 80.0),
    ('B',  98.0, 78.0),
    ('C',  95.0, 75.0),
    ('D',  92.0, 70.0)
),
s AS (
  SELECT st.*, t.总分, g.评级
  FROM stations st
  JOIN totals t ON t.站点编号 = st.站点编号
  JOIN grades g ON g.站点编号 = st.站点编号
),
viol AS (
  SELECT 站点编号,
         CASE WHEN 配送刷单量 >= 50 OR 虚假补时单量 >= 100 THEN 1 ELSE 0 END AS 有调级
  FROM s
),
pen AS (
  SELECT s.*, c.目标线, c.安全线, COALESCE(v.有调级, 0) AS 有调级,
         CASE WHEN s.评级 = '极差' THEN 1 ELSE 0 END AS 是否极差,
         SUM(CASE WHEN s.评级 = '极差' THEN s.配送完成单量 ELSE 0 END) OVER (
           PARTITION BY s.排名区域
           ORDER BY s.总分 DESC, s.站点编号
           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
         ) AS 极差累计单量,
         SUM(CASE WHEN s.评级 = '极差' THEN s.配送完成单量 ELSE 0 END) OVER (
           PARTITION BY s.排名区域
         ) AS 组内极差单量
  FROM s
  JOIN cfg c ON c.难度 = s.站点难度
  LEFT JOIN viol v ON v.站点编号 = s.站点编号
),
penalty AS (
  SELECT pen.*,
         CASE
           WHEN 评级 <> '极差' THEN 0.0
           -- 4.15/4.16：本身已是极差且触发调级项 → 按条文“-0.1 元/单”
           WHEN 有调级 = 1 AND 总分 < 安全线 THEN 0.10
           -- 5.5(1)(2)：组内极差站按总分降序，累计单量中点落在前 30% → 0.05，否则 0.1
           WHEN 组内极差单量 > 0
                AND (极差累计单量 + (极差累计单量 - 配送完成单量)) * 1.0
                    / (2.0 * 组内极差单量) <= 0.30 + 1e-9
             THEN 0.05
           ELSE 0.10
         END AS 扣罚单价
  FROM pen
),
agg AS (
  SELECT SUM(配送完成单量) AS 总完成单量,
         SUM(扣罚单价 * 配送完成单量) AS 极差扣罚合计
  FROM penalty
),
volgrade AS (
  SELECT 评级, SUM(配送完成单量) AS 评级单量
  FROM penalty
  GROUP BY 评级
),
weighted AS (
  SELECT
    SUM(CASE 评级 WHEN '优秀' THEN 评级单量 * 3
                  WHEN '良好' THEN 评级单量 * 2
                  WHEN '合格' THEN 评级单量 * 1
                  ELSE 0 END) AS 加权单量
  FROM volgrade
),
pool AS (
  SELECT agg.总完成单量, agg.极差扣罚合计,
         0.30 * agg.总完成单量 + agg.极差扣罚合计 AS 奖金包,
         w.加权单量
  FROM agg CROSS JOIN weighted w
)
SELECT p.站点编号,
       CASE
         WHEN p.评级 = '极差' THEN 0.0
         WHEN pool.加权单量 > 0
           THEN ROUND(p.配送完成单量 *
                 CASE p.评级 WHEN '优秀' THEN 3 WHEN '良好' THEN 2 WHEN '合格' THEN 1 ELSE 0 END
                 * pool.奖金包 / pool.加权单量, 2)
         ELSE 0.0
       END AS 奖金,
       CASE
         WHEN p.评级 = '极差' THEN ROUND(p.扣罚单价 * p.配送完成单量, 2)
         ELSE 0.0
       END AS 扣罚,
       CASE
         WHEN p.评级 = '极差' THEN
           '评级极差，无奖金分配资格；配送完成单量' || p.配送完成单量
             || '单×扣罚单价' || printf('%.2f', p.扣罚单价) || '元/单='
             || printf('%.2f', p.扣罚单价 * p.配送完成单量) || '元'
             || CASE WHEN p.有调级 = 1 AND p.总分 < p.安全线
                     THEN '（调级项触发且原为极差，按条文-0.1元/单）'
                     ELSE '（5.5组内极差强排，累计单量中点≤30%为0.05，否则0.1）' END
         ELSE
           '评级' || p.评级
             || '，奖励倍数' || CASE p.评级 WHEN '优秀' THEN 3 WHEN '良好' THEN 2 WHEN '合格' THEN 1 ELSE 0 END
             || '；配送完成单量' || p.配送完成单量
             || '单；奖金=单量×倍数×奖金包/' || printf('%.0f', pool.加权单量)
             || '；奖金包=0.3×总完成单量' || printf('%.0f', pool.总完成单量)
             || '+极差扣罚' || printf('%.2f', pool.极差扣罚合计)
             || '(其他项按0)=' || printf('%.2f', pool.奖金包)
       END AS 说明
FROM penalty p
CROSS JOIN pool
ORDER BY p.站点编号;