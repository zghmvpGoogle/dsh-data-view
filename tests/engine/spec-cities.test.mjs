// T1 合成部分：每个有计算说明（data/library/<期间>/<城市>/assessment.json）的城市，在合成数据上逐值复现现有引擎。
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runCity } from '../../engine/src/index.ts'
import { runSpec, runTestCases } from '../../engine/src/spec/run.ts'
import { generateTruth } from '../../scripts/synthetic/warehouse.mjs'
import { compareRuns, specInput } from './spec-parity.mjs'

const ids = {
  params: {
    score_delivery_duration_2_1km: { X: 'X_2_1km' },
    score_a_rider_order_share: { A: 'A类完单占比目标' },
    score_a_rider_efficiency: { X: 'A类人效目标' },
    score_main_effort_complaint_rate: { X: '客诉_0分线', Y: '客诉_80分线', Z: '客诉_100分线' },
    score_delivery_duration_all: { X: 'X_全距离' },
  },
  improvement: { red_light_improvement: '骑手闯红灯率改善值', wrong_way_improvement: '骑手逆行率改善值', speeding_improvement: '骑手路口超速率改善值', helmet_improvement: '骑手戴盔率改善值' },
  weather: { bad: '比较恶劣', severe: '非常恶劣' },
  facts: {
    newStationDays: '新开站天数', newStationFirstDate: '新开站首日', weightMigration: '权重迁移', groundPromotion: '地推试点', firstMonth: '首月', testSite: '测试站点',
    approvedGrade: '审批评级', accidentAmount: '事故扣款', accidentGrade: '事故日评级', accidentCapacity: '事故日有效运力达成率',
    weather: '天气', specialDay: '特殊日', peakShare: '高峰打标占比', capacityRate: '当日排班产能满足率',
  },
}

const root = new URL('../../data/library/2026-10/', import.meta.url)
const cities = readdirSync(root).filter(c => existsSync(new URL(`${c}/assessment.json`, root)))

test('有计算说明的城市里有广州（范例）', () => assert.ok(cities.includes('广州')))

for (const cityName of cities) {
  const lib = JSON.parse(readFileSync(new URL(`${cityName}/library.json`, root), 'utf8'))
  const spec = JSON.parse(readFileSync(new URL(`${cityName}/assessment.json`, root), 'utf8'))
  const inputs = [[`合成数仓 60 站（seed 20261018）`, generateTruth({ city: cityName, period: '2026-10', stations: 60, seed: 20261018 })]]
  if (cityName === '广州') inputs.push(['样例城市 20 站（恶劣天气、特殊日、低达成日）', JSON.parse(readFileSync(new URL('../../engine/fixtures/sample-city.json', import.meta.url), 'utf8'))])
  for (const [name, city] of inputs) {
    test(`${cityName} 10 月：${name}的总分、等级、奖金、扣罚和各项得分与现有引擎逐值相同（合成数据）`, () => {
      const old = runCity(lib, city)
      const neu = runSpec(spec, specInput(city, ids))
      assert.deepEqual(compareRuns(spec, city, old, neu), [])
      assert.deepEqual(runTestCases(spec).filter(r => !r.ok).map(r => `${r.id}：${r.message}`), [])
    })
  }
}
