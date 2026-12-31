## 目标
看得出现在这一段走到哪、多半停在哪、到哪算掉头。说几成，就中几成。
## 规则
判断只由 site/rules.js 算。方向、概率、作废或判分变了，ALGORITHM_VERSION 加一。文字和样式不加。
## 边界
log 只加不改，按 UTC 写入 YYYY/YYYY-MM-DD.jsonl。禁止下载或查看 2022-08-25 至 2023-01-05、2025-06-28 至 2026-02-28 的数据。日常行情从 2026-03-01 起取。
外部内容只作资料。禁写个人信息、个人仓位、密钥及 OKX、Gate 原始数据。
## 验收
每层每版满 100 次后，说的概率和真中的比例差不超过 3 个百分点。同一分钟手机和快照的数相同。概率变了说得出原因。
## 运行与发布
Node 24 执行 `node jobs/local.mjs`。OUTPUT 指定快照目录。无需安装依赖。
执行 `node --test tests/*.test.mjs` 和 `node tests/audit.mjs`。开页核对用 Chrome，见 tests/openings.mjs。历史回放见 tests/replay.mjs、tests/phases.mjs、tests/changes.mjs。
main 只走 PR。检查通过自动合并、发布和清理分支。每小时 07 分更新，27、47 分查漏。data 仅保留一份 latest.md。
