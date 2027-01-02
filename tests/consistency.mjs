// node tests/consistency.mjs <已发布 site 目录或 Pages 网址>
// 用同一份快照模拟生成时刻。只替换启动行情推送的入口，保留原页面、样式和渲染模块。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {ruleFingerprint} from '../jobs/fingerprint.mjs'
import {mobile} from './mobile.mjs'
import { markdown } from '../jobs/report.mjs'
import {jst} from '../site/config.js'
const source = process.argv[2] || 'site'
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
const fingerprint=await ruleFingerprint()
assert.equal(snapshot.fingerprint,fingerprint,'线上与当前规则指纹必须相同')
assert.ok(markdown(snapshot) === md, 'latest.md 与 latest.json 复算的全文不同')
console.log('日本时间 ' + jst(snapshot.generated) + '，latest.md 与 latest.json 重新生成的 Markdown 逐字相同。')
await mobile(null,snapshot,md,true)
