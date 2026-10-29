// The `answer` tool description, apart from tools/src/index.ts so tests can read it without the dsh host packages.
/** The `answer` description: kept under 1,000 characters (tests/skills/lengths.test.mjs). */
export const ANSWER_DESCRIPTION = [
  'Show the reply card. Never write a number or a station name: each is a {slot} in the conclusion; slots and table',
  'columns cite results of this conversation: a tableId (tb_…) any tool returned (metric_query, score_compute,',
  'station_rank, station_diagnose, reconcile…) or a sql_query resultId (sql_…). The tool fills values, units, labels.',
  'A wrong reference returns the closest names: fix, call again.',
  'Slots: {cell, column, row} or {cell, column, sort, rank}; {count, where}; {sum|avg|median|min|max, column, where};',
  '{formula: "{a} / {b}", format: "0.0%"}; {lib: object id, path} scheme number; {user, format, basis}.',
  'where: "总分 < 80 且 评级 = 极差", "区域 in (A, B)", "官方总分 < 安全线" (two columns). Example: {conclusion: "{n} 个站点极差，最低是 {站}（{分}）。", slots: {n: {count:',
  '"tb_1", where: "评级 = 极差"}, 站: {cell: "tb_1", column: "站点", sort: "总分 asc", rank: 1}, 分: {cell: "tb_1",',
  'column: "总分", sort: "总分 asc", rank: 1}}, tables: [{title: "总分最低的站点", from: "tb_1", columns: ["站点", "总分"],',
  'rows: {sort: "总分 asc", limit: 5}}]}',
].join(' ')
