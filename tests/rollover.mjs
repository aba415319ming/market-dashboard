// node tests/rollover.mjs <log 目录> [检查时刻的 Unix 毫秒数]
// 默认以最后一条判断为准。读取首个有效日和末尾所需的日文件，不随历史增长反复扫描全库。
import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { coins, layers, H, D, M, span, jst } from '../site/config.js'

const root = process.argv[2]
if (!root) throw Error('缺少 log 目录')
const until = process.argv[3] === undefined ? null : Number(process.argv[3])
if (until !== null && !Number.isSafeInteger(until)) throw Error('检查时刻须为 Unix 毫秒')
const days = []
for (const year of await readdir(root, {withFileTypes:true})) {
  if (!year.isDirectory() || !/^\d{4}$/.test(year.name)) continue
  for (const file of await readdir(join(root, year.name), {withFileTypes:true})) {
    if (file.isFile() && /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file.name) && file.name.startsWith(year.name+'-'))
      days.push(join(year.name, file.name))
  }
}
days.sort()
const checks = Object.keys(coins).flatMap(symbol => Object.keys(layers).map(layer =>
  ({ symbol, layer, duration: span[layer], closes: new Set() })))
const read = new Set()
let first = Infinity, latest = -Infinity, errors = 0

async function load(day) {
  if (read.has(day)) return
  read.add(day)
  for (const line of (await readFile(join(root, day), 'utf8')).split('\n')) {
    if (!line.trim()) continue
    let item
    try { item = JSON.parse(line) } catch { errors++; continue }
    const check = checks.find(x => x.symbol === item?.symbol && x.layer === item?.layer)
    if (!check || !Object.hasOwn(item, 'bar')) continue
    const { t, bar } = item
    if (until !== null && t > until) continue
    if (!Number.isSafeInteger(t) || !Number.isSafeInteger(bar) || bar % check.duration || bar + check.duration > t) {
      errors++
      continue
    }
    first = Math.min(first, t)
    latest = Math.max(latest, t)
    check.closes.add(bar + check.duration)
  }
}

for (const day of days) {
  await load(day)
  if (Number.isFinite(first)) break
}
for (const day of days.slice().reverse()) {
  await load(day)
  // 24 小时再加上尚未滚满的一小时，最多跨三个 UTC 自然日。
  if (Date.parse(basename(day).slice(0, 10)) <= latest - D - H) break
}

console.log('## 连续 24 小时收盘检查\n')
if (!Number.isFinite(first)) {
  console.log(errors ? '**未通过**，没有可读的判断。' : '**等待**，还没有判断记录，暂不计为通过。')
} else {
  const elapsed = (until ?? latest) - first
  const waiting = elapsed < D
  const end = waiting ? first + elapsed : first + Math.floor(elapsed / H) * H
  const start = waiting ? first : end - D
  let missing = 0
  const rows = checks.map(({ symbol, layer, duration, closes }) => {
    const gaps = []
    let due = 0
    for (let t = (Math.floor(start / duration) + 1) * duration; t <= end; t += duration) {
      due++
      if (!closes.has(t)) gaps.push(jst(t))
    }
    missing += gaps.length
    return '| ' + [symbol, layers[layer] + '层', D / duration, due, due - gaps.length, gaps.join('、') || '无'].join(' | ') + ' |'
  })
  if (waiting) {
    console.log('**等待**，已覆盖 ' + Math.floor(elapsed / H) + ' 小时 ' + Math.floor(elapsed % H / M) +
      ' 分钟。到 ' + jst(first + D) + ' 才满 24 小时，暂不计为通过。')
  } else {
    console.log(missing || errors ? '**未通过**，缺 ' + missing + ' 根。' : '**通过**，两个币三层应收的 K 线都已记入日志。')
    if (missing) process.exitCode = 1
  }
  console.log('\n日本时间 ' + jst(start) + ' 之后至 ' + jst(end) + '，含终点。按 UTC 周期核对，重复记录只算一次。\n')
  console.log('| 币种 | 层级 | 全日应有 | 已到期 | 已记 | 缺少的收盘时刻（日本时间） |')
  console.log('| --- | --- | ---: | ---: | ---: | --- |')
  console.log(rows.join('\n'))
}
if (errors) {
  console.log('\n另发现 ' + errors + ' 行无法解析，或 K 线时间未对齐、尚未收盘。')
  process.exitCode = 1
}
