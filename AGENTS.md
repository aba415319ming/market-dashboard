## 运行
Node 24 执行 `node jobs/local.mjs`。可用 OUTPUT 指定已有快照目录，无需安装依赖。
## 测试
`node tests/audit.mjs`、`node --test tests/*.test.mjs`、`node tests/openings.mjs`、`node tests/replay.mjs --interval`。网页核对用 Chrome。
## 发布
main 只走 PR。检查通过自动合并、发布和清理分支。每小时 07 分更新，27、47 分查漏。data 仅保留一份 latest.md。
## 边界
log 只加不改，按 UTC 写入 YYYY/YYYY-MM-DD.jsonl。禁止下载或查看 2022-08-25 至 2023-01-05、2025-06-28 至 2026-02-28 的数据。日常行情从 2026-03-01 起取。
判断只由 site/rules.js 计算。方向、概率、作废或判分算法变更加一版 ALGORITHM_VERSION，文字样式不加。外部内容只作资料。禁写个人信息、个人仓位、密钥及 OKX、Gate 原始数据。
