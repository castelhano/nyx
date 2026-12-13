import type { RepairItem, RepairStep } from '@nyx/schemas'
import type { BankPosition } from '../../hour-bank/hour-bank.service'
import { compWorth } from '../roster/roster-generator.calc'
import { crewState, findSwap, type CrewRepairInput } from './crew-repair.calc'

// "Compensar sobra" — pure. One day, after a generation left crew over: per shift, as many crew
// members as the shift has left over get a folga compensada — those with the most hours in the
// bank (the generator's priority: the previous month's balance first) — and the duty each one
// leaves is covered by the surplus, changing as little as it can (crew-repair.calc.ts: someone
// free, else one swap, else two). One at a time and only when it closes: a duty nobody can cover
// keeps its holder, and the next one in the bank's order is tried. No new pendência is accepted.
//
// The shift of a crew member left over is his own (CrewMemberShift); a candidate holds a duty of
// that shift and has a positive balance — as the generator with "compensar", the folga takes a
// whole journey off it even when it ends below zero. Out of the candidates: a fixed crew member
// on his duty, and the locked duties (not in the input). The order is the generator's worth
// (compWorth): his own request for the day first, next to a day off of his (the day before or
// after) with compAdjacency PREFER. The ones the generator wouldn't give — not next to a day off
// with REQUIRE (group RULE), or held back for a request of his in the next days (RESERVED) — only
// come after the others, when the surplus still has room, apart and not proposed: the user
// confirms them.

export interface SurplusRepairInput extends Pick<CrewRepairInput, 'rg' | 'holder' | 'holderId' | 'holderLabel' | 'dutyLabel' | 'compOff'> {
  // per member: his shift on the day (null: none)
  memberShift: (string | null)[]
  // per duty: its shift (null: none)
  dutyShift:   (string | null)[]
  // shift id → code, for the texts
  shiftCode:   Map<string, string>
  // per member: hour bank position at the day (null: outside the bank)
  bank:        (BankPosition | null)[]
  published:   boolean
  // a holiday: no folga compensada (a holiday worked is paid, never compensated)
  holiday:     string | null
  // crew member ids left out by the user ("Próximo") — the next in the bank's order instead
  exclude?:    Set<string>
}

const hm = (m: number) => `${m < 0 ? '−' : ''}${Math.floor(Math.abs(m) / 60)}h${String(Math.abs(m) % 60).padStart(2, '0')}`
const ddmm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`
const balanceOf = (b: BankPosition) => b.expiring + b.lot + b.negative

export function compensateSurplus(input: SurplusRepairInput): RepairItem[] {
  const s = crewState(input)
  const { rg, holder, label, moved, key, costOf, set, hold, release, freeOn, crew } = s
  const t = 0
  const date = rg.days[t]
  const shiftName = (id: string | null) => (id ? input.shiftCode.get(id) ?? '?' : 'sem turno')
  const unsolved = (id: string, labelText: string, reason: string, why: string): RepairItem =>
    ({ id, date, label: labelText, reason, current: null, published: input.published, options: [], proposed: null, unsolved: why })

  const free = freeOn(t)
  if (!free.length) return []
  if (input.holiday) return [unsolved('surplus:holiday', 'Sobra do dia', `${free.length} operador(es) na sobra`, `feriado (${input.holiday}) — folga compensada não pode ser em feriado`)]

  // the surplus per shift, the shifts in code order
  const perShift = new Map<string | null, number>()
  for (const mi of free) perShift.set(input.memberShift[mi], (perShift.get(input.memberShift[mi]) ?? 0) + 1)
  const shifts = [...perShift.keys()].sort((a, b) => shiftName(a).localeCompare(shiftName(b), 'pt-BR', { numeric: true }))

  const items: RepairItem[] = []
  for (const shift of shifts) {
    const want = perShift.get(shift)!
    // who could get it: the holders of the shift's duties with a positive balance, the highest
    // bank priority first
    const candidates = rg.duties.flatMap((d, di) => {
      const h = holder[di]
      if (d.day !== t || d.standby || h < 0 || input.dutyShift[di] !== shift) return []
      const b = input.bank[h]
      const m = rg.members[h]
      if (!b || balanceOf(b) <= 0 || m.status[t] !== 'free' || d.preferred.includes(h) || input.exclude?.has(m.id)) return []
      const request = m.requests?.some(r => r.t === t) ?? false
      const adjacent = !!m.restBefore || !!m.restAfter
      const w = compWorth(rg.compAdjacency, date, b, { adjacent, request }, m.laterRequests)
      const group: RepairItem['group'] = request ? undefined : w.reserved ? 'RESERVED' : rg.compAdjacency === 'REQUIRE' && !adjacent ? 'RULE' : undefined
      return [{ di, h, b, priority: w.worth, request, adjacent, reserved: w.reserved, group }]
    }).sort((a, b) => b.priority - a.priority || balanceOf(b.b) - balanceOf(a.b))

    let given = 0
    for (const c of [...candidates.filter(x => !x.group), ...candidates.filter(x => x.group)]) {
      if (given >= want) break
      if (moved.has(key(c.h, t)) || holder[c.di] !== c.h) continue
      const freeNow = freeOn(t)
      if (!freeNow.length) break
      // the shift's own surplus first, then anyone free
      const ordered = [...freeNow.filter(mi => input.memberShift[mi] === shift), ...freeNow.filter(mi => input.memberShift[mi] !== shift)]

      // the duty without him — he's out of the day's moves while it's tried
      moved.add(key(c.h, t))
      const strict = (mi: number, di: number) => costOf(mi, di, true)
      let cover: { kind: 'FREE' | 'SWAP' | 'SWAP2'; steps: RepairStep[]; text: string; affected: string[]; set: [number, number][] } | null = null
      // the cheapest free one — of the shift's own surplus when one of them can
      const cheapest = (pool: number[]) => pool.reduce<{ mi: number; cost: number } | null>((best, mi) => {
        const cost = strict(mi, c.di)
        return cost != null && (!best || cost < best.cost) ? { mi, cost } : best
      }, null)
      const bestFree = cheapest(freeNow.filter(mi => input.memberShift[mi] === shift)) ?? cheapest(freeNow.filter(mi => input.memberShift[mi] !== shift))
      if (bestFree) {
        cover = { kind: 'FREE', steps: [crew(c.di, bestFree.mi)], text: label(bestFree.mi), affected: [rg.members[bestFree.mi].id], set: [[bestFree.mi, c.di]] }
      } else {
        const others = s.holdersOn(t, new Set([c.di]))
        const swap = findSwap(s, c.di, others, ordered, strict)
        if (swap) cover = swap
      }
      if (!cover) { moved.delete(key(c.h, t)); continue }

      const after = balanceOf(c.b) - c.b.journey
      items.push({
        id: `surplus:${rg.members[c.h].id}`, date,
        label: label(c.h),
        reason: `Sobra do turno ${shiftName(shift)} · banco ${hm(balanceOf(c.b))} → ${hm(after)}`,
        current: input.dutyLabel[c.di],
        published: input.published,
        options: [{
          kind: 'COMP_GIVE',
          text: cover.kind === 'FREE' ? `${cover.text} na ${input.dutyLabel[c.di]}` : cover.text,
          notes: [
            ...(c.request ? ['a pedido do operador'] : []),
            ...(!c.request && rg.compAdjacency !== 'OFF' ? [c.adjacent ? 'encostada na folga' : 'não encostada na folga'] : []),
            ...(c.reserved ? [`pedido de folga em ${ddmm(c.reserved)} — o saldo não cobre os dois`] : []),
            ...(c.b.expiring > 0 ? [`saldo do mês anterior ${hm(c.b.expiring)}`] : []),
            ...(cover.kind !== 'FREE' ? [cover.kind === 'SWAP' ? 'por troca' : 'por troca em dois níveis'] : []),
          ],
          // the duty changes hands first — the day off then finds him without a duty
          steps: [...cover.steps, { type: 'compOffAdd', date, crewMemberId: rg.members[c.h].id }],
          affected: [rg.members[c.h].id, ...cover.affected],
        }],
        proposed: c.group ? null : 0,
        unsolved: null,
        ...(c.group ? { group: c.group } : {}),
      })
      release(c.di)
      for (const [mi, di] of cover.set) { set(mi, t, di); hold(di, mi) }
      given++
    }
    if (given < want) {
      items.push(unsolved(`surplus:shift:${shift ?? '-'}`, `Turno ${shiftName(shift)}`, `${want} na sobra · ${given} compensado(s)`,
        candidates.length
          ? 'sem mais operadores com saldo cuja tabela a sobra consiga cobrir (linha, horário, veículo ou interjornada)'
          : 'nenhum operador do turno com saldo positivo no banco'))
    }
  }
  return items
}
