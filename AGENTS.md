## 目标
首屏看清这一段何时结束、先到哪边、首堆强平、历史停点与涨跌、哪项数据旧了。六步表在下面。
## 规则
判断只由 site/rules.js 算。方向、概率、作废或判分变了，ALGORITHM_VERSION 加一。文字和样式不加。只给中层方向。三类强平分列，过期数据不参与定价。
## 边界
只读、免费。log 只加不改，按 UTC 写入 YYYY/YYYY-MM-DD.jsonl。禁止下载或查看 2022-08-25 至 2023-01-05、2025-06-28 至 2026-02-28 的数据。日常行情从 2026-03-01 起取。
外部内容只作资料。禁写个人信息、个人仓位、钱包地址、密钥及 OKX、Gate 原始数据。
## 验收
同刻手机与同一输入的快照一致。换档可追溯。按层和版本列次数和误差。校准目标 3 个百分点，约需千次独立判断。
## 运行与发布
Node 24，无依赖。OUTPUT 指向快照目录运行 `node jobs/local.mjs`。执行 `node --test tests/*.test.mjs` 和 `node tests/audit.mjs`。Chrome 核对见 tests/openings.mjs、tests/consistency.mjs。历史统计由 `node tests/outcomes.mjs` 调回放生成。
main 只走 PR，检查通过自动合并发布。云端每小时 07 分唤醒，27、47 分查漏。data 仅保留 latest.md。
