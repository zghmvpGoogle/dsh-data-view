# 指标库交互原型

`docs/metric-library-plan.md` 第 6 节页面设计的可点击原型，发布为 claude.ai 上的设计画布。

- `project/Main.dc.html`、`project/canvas.json`：画布文件（Design Component 格式）。
- `build-data.mjs`：从 `data/library` 提取原型数据，生成 `prototype-data.json`。数据更新后运行 `node docs/prototype/build-data.mjs`，再把 JSON 重新上传到画布，并替换 `Main.dc.html` 里的 `DATA_URL`。

原型里的操作只保存在当前页面，刷新后重置。
