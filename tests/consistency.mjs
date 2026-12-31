// node tests/consistency.mjs <已发布 site 目录或 Pages 网址>
// 用同一份快照模拟生成时刻。只替换启动行情推送的入口，保留原页面、样式和渲染模块。
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { browser, serve } from './chrome.mjs'
import { markdown } from '../jobs/report.mjs'
import { table } from '../site/rules.js'
import { selected, status } from '../site/engine.js'
import { coins, layers, jst, time, number, pct, duration, priceText, rowNames, sideLabel } from '../site/config.js'

const source = process.argv[2] || 'site'
const proof = process.env.PROOF
const remote = /^https?:\/\//.test(source)
async function load(file) {
  if (!remote) return readFile(join(source, file), 'utf8')
  const url = new URL(file, source.endsWith('/') ? source : source + '/')
  const result = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(30000) })
  if (!result.ok) throw Error(file + ' HTTP ' + result.status)
  return result.text()
}

const [raw, md] = await Promise.all([load('latest.json'), load('latest.md')])
const snapshot = JSON.parse(raw)
const fingerprint = createHash('sha256').update(await readFile('site/rules.js')).update(await readFile('site/config.js')).digest('hex')
const sameVersion = snapshot.fingerprint === fingerprint
assert.ok(markdown(snapshot) === md, 'latest.md 与 latest.json 复算的全文不同')
console.log('日本时间 ' + jst(snapshot.generated) + '，latest.md 与 latest.json 重新生成的 Markdown 逐字相同。')
console.log(sameVersion ? '快照与本地规则指纹相同，逐位核对。' : '快照规则指纹不同，存档数值仅容许浮点末位差。当前 Chrome 与 Node 仍逐位比对。')
const compact = text => text.replace(/\s/g, '')
function compareSaved(actual, recorded) {
  if (sameVersion) return assert.deepEqual(actual, recorded)
  if (typeof actual === 'number') {
    assert.ok(Number.isFinite(recorded) && Math.abs(actual - recorded) <= 16 * Number.EPSILON * Math.max(1, Math.abs(recorded)))
  } else if (actual && typeof actual === 'object') {
    assert.deepEqual(Object.keys(actual), Object.keys(recorded))
    for (const k of Object.keys(actual)) compareSaved(actual[k], recorded[k])
  } else assert.equal(actual, recorded)
}
function fields(row, i, d) {
  const label = (row.side > 0 ? '↑' : row.side < 0 ? '↓' : '') + rowNames[i]
  const p = row.side ? number(row.price) : priceText(row.price, d.symbol)
  const price = p + (row.end ? '至' + number(row.end) : '')
  const eta = (row.side ? duration(row.units, d.layer) : '现在') + (row.toUnits ? '至' + duration(row.toUnits, d.layer) : '')
  return [label, price, pct(row.change, row.side ? 1 : 0, true),
    ...(row.touched ? ['已碰到，等确认'] : [pct(row.probability), eta])]
}

if (proof) await mkdir(proof, { recursive: true })
const server = await serve('site', { '/app.js': '', '/latest.json': raw })
try {
  await browser(async ({ call, evaluate, until, errors }) => {
    await call('Page.navigate', { url: server.url })
    await until('document.readyState==="complete" && !!document.getElementById("forecast")')
    await evaluate(`(async () => {
      const {forecast, tabs, quote} = await import('./view.js')
      const {selected} = await import('./engine.js')
      const {table} = await import('./rules.js')
      const {generated,coins} = await (await fetch('./latest.json')).json()
      const el = selector => document.querySelector(selector)
      const all = selector => Array.from(document.querySelectorAll(selector))
      window.checkSnapshot = (symbol, layer) => {
        const m = coins[symbol], d = selected(m.book[layer])
        el('#coins').innerHTML = tabs(symbol)
        el('#quote').innerHTML = quote(m, generated, false)
        el('#forecast').innerHTML = forecast(m, layer, 'direction', generated)
        const routes = all('.routes b').map(e => e.textContent)
        el('#forecast').innerHTML = forecast(m, layer, null, generated)
        return {
          price: el('#quote strong').textContent, empty: el('.empty')?.textContent,
          direction: el('#direction')?.textContent, invalid: el('[data-open="invalid"]')?.textContent,
          history: el('[data-open="history"]')?.textContent, routes,
          cells: all('.level').map(e => Array.from(e.children, x => x.textContent)),
          model: d?.ok ? table(d).rows : null
        }
      }
    })()`)
    let count = 0
    for (const symbol of Object.keys(coins)) for (const [layer, name] of Object.entries(layers)) {
      const key = symbol + ' ' + name + '层'
      const m = snapshot.coins[symbol], record = m.book[layer], d = selected(record)
      const view = await evaluate('window.checkSnapshot(' + JSON.stringify(symbol) + ',' + JSON.stringify(layer) + ')')
      if (proof) await writeFile(join(proof, 'snapshot-' + symbol + '-' + layer + '.png'),
        Buffer.from((await call('Page.captureScreenshot')).data, 'base64'))
      assert.equal(view.price, priceText(m.price, symbol))
      if (!d?.ok || status(m, layer, snapshot.generated).reason) {
        assert.match(view.empty, /数据不够，不下结论/)
        assert.equal(view.cells.length, 0)
        console.log(key + ' 数据不足，仅核对现价及停用提示。')
        continue
      }
      const calc = table(d)
      compareSaved(calc.rows, d.rows)
      compareSaved(calc.routes, d.routes)
      compareSaved(calc.miss, d.miss)
      if (d.event === 'initial' || d.event === 'invalid') compareSaved(calc.invalid, d.invalid)
      assert.deepEqual(view.model, calc.rows, key + ' Chrome 与 Node 的规则计算不同')
      assert.deepEqual(view.cells.map(cells => cells.map(compact)), calc.rows.map((r, i) => fields(r, i, d)))
      const signal = (d.direction > 0 ? '↑' : '↓') + sideLabel(d.direction) + pct(d.probability)
      assert.equal(compact(view.direction), signal + time(d.at) + '算')
      assert.equal(compact(view.invalid), (d.direction > 0 ? '跌破' : '涨破') + number(d.invalid) + '，这次判断作废')
      const last = record.score?.selected?.last ?? []
      assert.ok(compact(view.history).includes('最近' + last.length + '次，对了' + last.reduce((a, b) => a + b, 0) + '次'))
      assert.equal(view.routes.length, 4)
      if (calc.routes.includes(null)) assert.deepEqual(view.routes, ['—', '—', '—', '—'])
      else {
        const values = view.routes.map(text => parseInt(text, 10))
        assert.equal(values.reduce((a, b) => a + b, 0), 100)
        values.forEach((v, i) => assert.ok(Math.abs(v - calc.routes[i] * 100) < 1))
      }
      console.log(key, d.version === 'A' ? '甲' : '乙', view.price, signal, '作废价', number(d.invalid),
        'Chrome 与 Node 九行原始结果相同，页面 9/9 行及方向、作废价、四条路和战绩核对通过。')
      count++
    }
    assert.deepEqual(errors, [])
    console.log('合计完整比对 ' + count + ' 张表，' + count * 9 + ' 行。')
  })
} finally {
  server.stop()
}
