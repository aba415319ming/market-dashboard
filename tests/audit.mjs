import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {basename} from 'node:path'
import assert from 'node:assert/strict'
const files=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean)
const body=Object.fromEntries(files.map(f=>[f,readFileSync(f,'utf8')]))
const content=new Set()
for(const [name,text] of Object.entries(body)){
  assert.match(name,/^(README\.md|AGENTS\.md|jobs\/log\.md|(?:site|jobs|tests|\.github\/workflows)\/[\w./-]+\.(?:m?js|html|css|svg|webmanifest|txt|yml))$/)
  assert.doesNotMatch(name,/(?:old|temp|bak|backup|copy|draft|latest|node_modules|fixture)[-.\/]/i)
  assert.ok(!content.has(text),'重复文件 '+name)
  content.add(text)
  if(name.endsWith('.yml'))for(const [,action] of text.matchAll(/uses:\s*(\S+)/g))assert.match(action,/@[\da-f]{40}$/)
  if(name.endsWith('.js')||name.endsWith('.mjs'))execFileSync(process.execPath,['--check',name])
  if(/^(site|jobs)\//.test(name)&&!/(index.html|LICENSE.txt)/.test(name))
    assert.ok(Object.entries(body).some(([p,v])=>name!==p&&v.includes(basename(name))),'未被使用 '+name)
}
assert.doesNotMatch(body['site/rules.js'],/Date\.|new Date|Math\.random|fetch\(|WebSocket/)
console.log(files.length+' 个文件通过检查')
