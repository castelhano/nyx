// One-off: move every driver to the 5x2 journey on 2026-12-16.
// For each crew member with role DRIVER whose employee is not TERMINATED (nor in --exclude):
//   - the open contract ends on 2026-12-15, status EXPIRED, "Fim jornada 6x1" on top of its notes;
//   - a new ACTIVE contract starts on 2026-12-16, a copy of it with workDaysPerWeek = 5.
// Idempotent: an employee that already has a contract starting on/after 2026-12-16 is skipped.
//
// Usage (dry run by default):
//   NYX_API=… NYX_TOKEN=… node scripts/oneoff/contracts-5x2.mjs [--exclude 30037,30101] [--apply]

import { api, listAll, day, APPLY, excludedCodes } from './lib.mjs'

const START    = '2026-12-16'
const END_PREV = '2026-12-15'
const NOTE     = 'Fim jornada 6x1'

const exclude   = excludedCodes()
const employees = new Map((await listAll('/hr/employee')).map(e => [e.id, e]))
const drivers   = (await listAll('/transit/crew-member')).filter(c => c.role === 'DRIVER')
const contracts = await listAll('/hr/contract')

const byEmployee = new Map()
for (const c of contracts) {
  if (!byEmployee.has(c.employeeId)) byEmployee.set(c.employeeId, [])
  byEmployee.get(c.employeeId).push(c)
}

const todo = [], skipped = []
for (const cm of drivers) {
  const e = employees.get(cm.employeeId)
  if (!e) { skipped.push([cm.employeeId, 'employee not found']); continue }
  const tag = `${e.code} ${e.fullName}`
  if (e.status === 'TERMINATED') { skipped.push([tag, 'TERMINATED']); continue }
  if (exclude.has(e.code))       { skipped.push([tag, 'excluded']); continue }

  const list = byEmployee.get(e.id) ?? []
  if (list.some(c => day(c.startDate) >= START)) { skipped.push([tag, `already has a contract from ${START}`]); continue }
  const open = list.filter(c => !c.endDate)
  if (open.length !== 1)                       { skipped.push([tag, `${open.length} open contracts`]); continue }
  const cur = open[0]
  if (cur.status !== 'ACTIVE')                 { skipped.push([tag, `open contract is ${cur.status}`]); continue }
  if (cur.workDaysPerWeek === 5)               { skipped.push([tag, 'already 5 days']); continue }

  todo.push({ tag, cur })
}

console.log(`${APPLY ? 'APPLY' : 'DRY RUN'}: ${todo.length} to move, ${skipped.length} skipped`)
for (const [tag, why] of skipped) console.log(`  skip  ${tag}: ${why}`)

let done = 0
for (const { tag, cur } of todo) {
  const line = `${tag}: ${day(cur.startDate)}…${END_PREV} ${cur.weeklyHours}h/${cur.workDaysPerWeek}d → ${START} ${cur.weeklyHours}h/5d`
  if (!APPLY) { console.log(`  move  ${line}`); continue }
  try {
    await api('PATCH', `/hr/contract/${cur.id}`, {
      endDate: END_PREV,
      status:  'EXPIRED',
      notes:   cur.notes ? `${NOTE}\n--\n${cur.notes}` : NOTE,
    })
    await api('POST', '/hr/contract', {
      employeeId:      cur.employeeId,
      jobTitleId:      cur.jobTitleId,
      type:            cur.type,
      startDate:       START,
      salary:          Number(cur.salary),
      weeklyHours:     cur.weeklyHours,
      workDaysPerWeek: 5,
      status:          'ACTIVE',
    })
    done++
    console.log(`  done  ${line}`)
  } catch (err) {
    console.log(`  FAIL  ${line}\n        ${err.message}`)
  }
}
if (APPLY) console.log(`${done} of ${todo.length} moved`)
