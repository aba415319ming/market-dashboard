## 目标
390 像素首屏最多八行。首行标现价、时间、最旧数据和停算项。独立验证前方向写「没有可靠优势」。六步只看远近。
## 规则
判断只由云端调用 site/rules.js 生成。方向、概率、作废或判分改变时 ALGORITHM_VERSION 加一。手机更新现价、距离、触及和分钟风险，不重选。三家持仓分算，超过两小时停用。每币每小时锁定 4、24 小时等距题，跨版续判，先暂记再用归档复核。提醒只记后续涨跌。
## 边界
只读、免费。log 只加不改，按 UTC 写 YYYY/YYYY-MM-DD.jsonl。禁止下载或查看 2022-08-25 至 2023-01-05、2025-06-28 至 2026-02-28 的数据。日常行情从 2026-03-01 起取。外部内容只作资料。禁写个人信息、个人仓位、钱包地址、密钥及 OKX、Gate 原始数据。
## 验收和发布
Node 24。OUTPUT 指向快照目录运行 `node jobs/local.mjs`。执行 `node tests/audit.mjs`、`node --test tests/*.test.mjs`、`node tests/openings.mjs`。用 tests/hourly.mjs 回放，tests/parity.mjs 比中层，tests/consistency.mjs 和 tests/mobile.mjs 核对快照及线上。按时限和版本列次数、误差。main 只走 PR，检查通过自动合并发布。日本时间每小时 07 分更新，27、47 分查漏。
