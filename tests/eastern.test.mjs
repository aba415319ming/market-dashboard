import test from 'node:test'
import assert from 'node:assert/strict'
import * as markets from '../jobs/markets.mjs'

test('纽约凌晨不回到前一天，夏令和冬令按当地墙上时间换算',()=>{
  const cases=[
    [[2027,0,1,2,0],'2027-01-01T07:00:00.000Z'],
    [[2027,6,1,0,15],'2027-07-01T04:15:00.000Z'],
    [[2027,2,14,1,30],'2027-03-14T06:30:00.000Z'],
    [[2027,2,14,3,30],'2027-03-14T07:30:00.000Z'],
    [[2027,10,7,2,0],'2027-11-07T07:00:00.000Z'],
    [[2027,10,7,20,0],'2027-11-08T01:00:00.000Z']
  ]
  for(const [args,iso] of cases)assert.equal(new Date(markets.eastern(...args)).toISOString(),iso)
})
