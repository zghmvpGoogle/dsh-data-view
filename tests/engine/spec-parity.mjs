// T1 (合成部分): the old engine's city input as a spec run input, and a value-by-value comparison of the two results.
// The input mapping here stands in for the data layer until A3 reads inputs from the spec itself; it knows the
// old engine's field names only, and maps them to the ids a given spec declares (`ids`).

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

/**
 * ids: { params: { <rule id>: { <old param>: <spec param id> } }, improvement: { <old improvement metric>: <spec node> },
 *        weather: { bad, severe }, facts: { newStationDays, newStationFirstDate, weightMigration, groundPromotion, firstMonth,
 *        testSite, approvedGrade, accidentAmount, accidentGrade, accidentCapacity, weather, specialDay, peakShare, capacityRate } }
 */
export function specInput(city, ids) {
  const f = ids.facts
  const accidents = new Map((city.facts?.accidentDeductions ?? []).map(a => [a.station, a]))
  return {
    versionId: city.versionId,
    objects: city.stations.map(st => {
      const params = {}
      for (const [rule, names] of Object.entries(ids.params)) for (const [k, id] of Object.entries(names)) {
        const v = st.params?.[rule]?.[k] ?? st.params?.['*']?.[k]
        if (v !== undefined) params[id] = v
      }
      const sf = st.facts ?? {}
      const facts = {}
      if (sf.newStationDays != null) {
        facts[f.newStationDays] = sf.newStationDays
        const last = (st.days ?? []).map(d => d.date).sort().at(-1)
        const first = sf.newStationFirstDate ?? (last ? addDays(last, -(sf.newStationDays - 1)) : null)
        if (first) facts[f.newStationFirstDate] = first
      }
      if (sf.weightMigration != null) facts[f.weightMigration] = sf.weightMigration
      if (sf.groundPromotion != null) facts[f.groundPromotion] = sf.groundPromotion
      if (sf.firstMonth != null) facts[f.firstMonth] = sf.firstMonth
      if (sf.testSite != null) facts[f.testSite] = sf.testSite
      const grade = (sf.approvedAdjustments ?? []).find(a => typeof a.grade === 'string')?.grade
      if (grade) facts[f.approvedGrade] = grade
      const acc = accidents.get(st.id)
      if (acc) Object.assign(facts, { [f.accidentAmount]: acc.amount, [f.accidentGrade]: acc.specialDayGrade, [f.accidentCapacity]: acc.capacityRate })
      const previous = {}
      if (st.previous?.measures) previous.measures = st.previous.measures
      if (st.previous?.improvement) previous.nodes = Object.fromEntries(Object.entries(st.previous.improvement).map(([k, v]) => [ids.improvement[k], v]))
      return {
        id: st.id, name: st.name, attributes: { ...st.group }, measures: { ...st.measures }, params, facts,
        days: (st.days ?? []).map(d => {
          const df = {}
          if (d.flags?.badWeather) df[f.weather] = ids.weather[d.flags.badWeather]
          if (d.flags?.specialDay) df[f.specialDay] = true
          if (d.peakBadOrderShare != null) df[f.peakShare] = d.peakBadOrderShare
          if (d.capacityRate != null) df[f.capacityRate] = d.capacityRate
          return { date: d.date, measures: d.measures, facts: df }
        }),
        ...(Object.keys(previous).length ? { previous } : {}),
      }
    }),
  }
}

/** Differences between an old CityResult and a spec run, by role: total, grade, money, item scores (assessed items only). */
export function compareRuns(spec, city, old, neu) {
  const close = (a, b) => typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6 : (a ?? null) === (b ?? null)
  const money = Object.fromEntries(spec.roles.money.map(m => [m.label, m.node]))
  const diffs = []
  const oldOut = new Set((old.excluded ?? []).map(e => e.station))
  const newOut = new Set(neu.excluded.map(e => e.id))
  for (const id of new Set([...oldOut, ...newOut])) if (oldOut.has(id) !== newOut.has(id)) diffs.push(`${id} 不参加：旧 ${oldOut.has(id)}，新 ${newOut.has(id)}`)
  for (const st of city.stations.filter(s => !oldOut.has(s.id) && !newOut.has(s.id))) {
    const sc = old.scores.find(s => s.station === st.id)
    const g = old.grades.find(x => x.station === st.id)
    const p = old.payout.stations.find(x => x.station === st.id)
    const v = neu.values[st.id] ?? {}
    const pairs = [['总得分', sc?.total.value ?? null, v[spec.roles.total]], ['等级', g?.grade ?? null, v[spec.roles.grade]], ['奖金', p?.bonus ?? 0, v[money['奖金']]], ['扣罚', p?.penalty ?? 0, v[money['扣罚']]]]
    for (const it of sc?.items ?? []) {
      const node = spec.roles.items.find(r => r.label === it.item)?.score
      if (node && it.assessed) pairs.push([it.item, it.score.value, v[node]])
    }
    for (const [what, a, b] of pairs) if (!close(a, b)) diffs.push(`${st.id} ${what}：旧 ${JSON.stringify(a)}，新 ${JSON.stringify(b)}`)
  }
  return diffs
}
