import {serve} from '../tests/chrome.mjs'
import {resolve} from 'node:path'
import {readFile} from 'node:fs/promises'
const root=process.env.OUTPUT
const extra={}
if(root)for(const f of ['latest.json','latest.md'])extra['/'+f]=await readFile(resolve(root,f))
console.log((await serve('site',extra)).url)
