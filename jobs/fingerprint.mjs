import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
export async function ruleFingerprint(){
  const hash=createHash('sha256')
  for(const file of ['rules.js','config.js','engine.js'])hash.update(await readFile(new URL('../site/'+file,import.meta.url)))
  return hash.digest('hex')
}
