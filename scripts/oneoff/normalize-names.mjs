// One-off: bring every employee's fullName / preferredName to the name rule of the Globus sync
// (docs/integrations/globus/employee-sync.md, "Normalization"): no accents, title case, particles
// in lower case — "JOÃO DOS SANTOS" → "Joao dos Santos".
//
// With --globus <file> ("code;full name" per line, from FLP_FUNCIONARIOS.NOMECOMPLETOFUNC), a fullName
// that is a cut of the Globus full name (nyx got NOMEFUNC, 30 chars) is completed from it. Other
// differences from Globus are only listed, never applied.
//
// Usage (dry run by default):
//   NYX_API=… NYX_TOKEN=… node scripts/oneoff/normalize-names.mjs [--globus names.csv] [--apply]

import { readFileSync } from 'node:fs'
import { api, listAll, APPLY } from './lib.mjs'
import { normalizeName } from './normalize-name.mjs'

const gi = process.argv.indexOf('--globus')
const globus = new Map(gi > 0
  ? readFileSync(process.argv[gi + 1], 'utf8').trim().split('\n').map(l => {
      const i = l.indexOf(';')
      return [l.slice(0, i).trim(), normalizeName(l.slice(i + 1))]
    })
  : [])

const employees = await listAll('/hr/employee')
const differ = []

const todo = []
for (const e of employees) {
  const patch = {}
  for (const f of ['fullName', 'preferredName']) {
    if (!e[f]) continue
    let n = normalizeName(e[f])
    const full = f === 'fullName' ? globus.get(e.code) : undefined
    if (full && full !== n) {
      if (full.startsWith(n)) n = full
      else differ.push(`${e.code}  nyx: ${n} | Globus: ${full}`)
    }
    if (n !== e[f]) patch[f] = n
  }
  if (Object.keys(patch).length) todo.push({ e, patch })
}

console.log(`${APPLY ? 'APPLY' : 'DRY RUN'}: ${todo.length} of ${employees.length} employees change`)
let done = 0
for (const { e, patch } of todo) {
  const line = Object.entries(patch).map(([f, v]) => `${e[f]} → ${v}`).join(' | ')
  if (!APPLY) { console.log(`  ${e.code}  ${line}`); continue }
  try {
    await api('PATCH', `/hr/employee/${e.id}`, patch)
    done++
    console.log(`  done  ${e.code}  ${line}`)
  } catch (err) {
    console.log(`  FAIL  ${e.code}  ${line}\n        ${err.message}`)
  }
}
if (APPLY) console.log(`${done} of ${todo.length} updated`)
if (differ.length) console.log(`\nDiffer from Globus, not changed (${differ.length}):\n  ${differ.join('\n  ')}`)
