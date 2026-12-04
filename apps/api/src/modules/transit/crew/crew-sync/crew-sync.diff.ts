import type { EmployeeStatus } from '@prisma/client'
import { CREW_SYNC_GROUP_SCOPE, type CrewSyncChoice, type CrewSyncGroup, type CrewSyncItem, type CrewSyncScope } from '@nyx/schemas'
import type { SourceCrewRecord } from './crew-sync.source'

// The comparison of a crew source with nyx: which differences there are and what each would do.
// Pure — the service loads both sides and applies the confirmed items. Rules:
// docs/integrations/globus/employee-sync.md ("Differences and suggestions").

// a crew member of nyx (an Employee with a CrewMember) in a selected branch
export interface NyxCrew {
  employeeId:        string
  crewMemberId:      string
  code:              string
  name:              string
  branchId:          string
  status:            EmployeeStatus
  // the latest contract's start (a newer admission in the source = rehire)
  lastContractStart: string | null
  // the open CrewMemberShift (validTo null): the shift going forward
  shift:             string | null
}

export interface DiffContext {
  scopes:      CrewSyncScope[]
  // the selected branches, by name (SourceCrewRecord.branchName)
  branches:    { id: string; name: string }[]
  // CrewShift codes each branch may use
  shifts:      Record<string, string[]>
  // JobTitle names that exist in nyx
  jobTitles:   Set<string>
  // every employee of nyx, any branch: code → has a crew member; taxId → code
  codes:       Map<string, boolean>
  taxIds:      Map<string, string>
}

export interface DiffEntry {
  item:    CrewSyncItem
  record?: SourceCrewRecord
  nyx?:    NyxCrew
}

const STATUS_LABEL: Record<EmployeeStatus, string> = { ACTIVE: 'Ativo', ON_LEAVE: 'Afastado', TERMINATED: 'Desligado', INACTIVE: 'Inativo' }
export const br = (d: string | null | undefined) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '')

export function crewSyncDiff(records: SourceCrewRecord[], nyx: NyxCrew[], ctx: DiffContext): DiffEntry[] {
  const branchId = new Map(ctx.branches.map(b => [b.name, b.id]))
  const source = new Map(records.filter(r => branchId.has(r.branchName)).map(r => [r.code, r]))
  const out: DiffEntry[] = []

  const push = (group: CrewSyncGroup, base: Omit<CrewSyncItem, 'id' | 'group' | 'signature' | 'checked' | 'effect' | 'blocked' | 'note'> & Partial<CrewSyncItem>, record?: SourceCrewRecord, n?: NyxCrew) => {
    const item: CrewSyncItem = {
      note: null, blocked: null, effect: {}, checked: !base.blocked, ...base,
      id: `${base.code}:${group}`, group, signature: '',
    }
    item.signature = [item.current, item.proposed, item.note, item.blocked, item.choice ?? ''].join('|')
    out.push({ item, record, nyx: n })
  }

  // ── crew members nyx already has ──
  for (const n of nyx) {
    const s = source.get(n.code)
    const who = { code: n.code, name: n.name, branchId: n.branchId, current: STATUS_LABEL[n.status] }
    if (!s) {
      if (n.status !== 'TERMINATED') push('NOT_FOUND', { ...who, proposed: null, note: 'Matrícula não encontrada na fonte', blocked: 'Só informativo', checked: false }, undefined, n)
      continue
    }
    const crew = !!s.jobTitleName
    const gone = s.status === 'TERMINATED' || !crew
    const goneNote = s.status === 'TERMINATED'
      ? `Desligado em ${br(s.terminationDate)}${s.terminationReason ? ` · ${s.terminationReason}` : ''}`
      : `Função alterada para ${s.functionLabel || '?'}${s.functionSince ? ` em ${br(s.functionSince)}` : ''}`
    const leaveNote = s.leave ? `Desde ${br(s.leave.start)} · ${s.leave.reason}${s.leave.expectedReturn ? ` · previsão ${br(s.leave.expectedReturn)}` : ''}` : null

    if (n.status === 'INACTIVE') {
      // never applied silently: confirmed on every sync, the suggestion follows the source
      const target = gone ? 'TERMINATED' : s.status
      const apply: CrewSyncChoice = { key: 'apply', label: { TERMINATED: 'Desligar', ON_LEAVE: 'Afastar', ACTIVE: 'Ativar' }[target], effect: { active: target === 'ACTIVE' } }
      push('DECISION', {
        ...who, proposed: gone ? 'Desligado' : STATUS_LABEL[s.status],
        note: gone ? goneNote : s.status === 'ON_LEAVE' ? leaveNote : 'Ativo na fonte',
        choices: [{ key: 'keep', label: 'Manter inativo', effect: {} }, apply], choice: gone ? 'apply' : 'keep', checked: true,
      }, s, n)
    } else if (n.status === 'TERMINATED') {
      if (!gone) {
        const rehired = !n.lastContractStart || s.hireDate > n.lastContractStart
        const effect = { active: s.status === 'ACTIVE', shift: s.shiftCode ?? n.shift }
        if (rehired) {
          push('REACTIVATE', {
            ...who, proposed: [STATUS_LABEL[s.status], s.shiftCode].filter(Boolean).join(' · '),
            note: `Nova admissão em ${br(s.hireDate)}`, blocked: contractBlock(s, ctx) ?? shiftBlock(s, n.branchId, ctx), effect,
          }, s, n)
        } else {
          push('DECISION', {
            ...who, proposed: STATUS_LABEL[s.status],
            note: `${STATUS_LABEL[s.status]} na fonte, com a mesma admissão (${br(s.hireDate)})`,
            choices: [{ key: 'keep', label: 'Manter desligado', effect: {} }, { key: 'apply', label: 'Reativar', effect }], choice: 'keep', checked: true,
          }, s, n)
        }
      }
    } else if (gone) {
      push(s.status === 'TERMINATED' ? 'TERMINATED' : 'LEFT', { ...who, proposed: 'Desligado', note: goneNote, effect: { active: false } }, s, n)
    } else if (s.status === 'ON_LEAVE' && n.status === 'ACTIVE') {
      push('LEAVE', { ...who, proposed: 'Afastado', note: leaveNote, effect: { active: false } }, s, n)
    } else if (s.status === 'ACTIVE' && n.status === 'ON_LEAVE') {
      push('RETURN', { ...who, proposed: 'Ativo', effect: { active: true } }, s, n)
    }

    if (n.status !== 'TERMINATED' && !gone && s.shiftCode && s.shiftCode !== n.shift) {
      push('SHIFT', { ...who, current: n.shift ?? 'sem turno', proposed: s.shiftCode, blocked: shiftBlock(s, n.branchId, ctx), effect: { shift: s.shiftCode } }, s, n)
    }
  }

  // ── crew members only the source has ──
  const mine = new Set(nyx.map(n => n.code))
  for (const s of source.values()) {
    if (s.status === 'TERMINATED' || !s.jobTitleName || mine.has(s.code)) continue
    const bId = branchId.get(s.branchName)!
    const known = ctx.codes.get(s.code)
    const owner = s.taxId ? ctx.taxIds.get(s.taxId) : undefined
    const blocked =
      known === false ? 'Funcionário já cadastrado, sem perfil de operador'
      : known ? 'Operador já cadastrado em outra filial'
      : !s.taxId ? 'Sem CPF na fonte'
      : owner ? `CPF já cadastrado na matrícula ${owner}: possível recontratação, atualize a matrícula antes`
      : contractBlock(s, ctx) ?? (s.shiftCode ? shiftBlock(s, bId, ctx) : 'Sem turno na fonte')
    push('NEW', {
      code: s.code, name: s.fullName, branchId: bId, current: null,
      proposed: [STATUS_LABEL[s.status], s.shiftCode].filter(Boolean).join(' · '),
      note: [`Admissão em ${br(s.hireDate)}`, s.leave && `afastado desde ${br(s.leave.start)} · ${s.leave.reason}`].filter(Boolean).join(' · '), blocked,
      // one on leave was likely left out on purpose: offered, not selected
      checked: !blocked && s.status === 'ACTIVE',
      effect: { active: s.status === 'ACTIVE', shift: s.shiftCode },
    }, s)
  }

  return out.filter(e => ctx.scopes.includes(CREW_SYNC_GROUP_SCOPE[e.item.group]))
}

// what a new contract needs from the source
function contractBlock(s: SourceCrewRecord, ctx: DiffContext): string | null {
  if (!s.jobTitleName || !ctx.jobTitles.has(s.jobTitleName)) return `Cargo "${s.jobTitleName ?? s.functionLabel}" não existe no nyx`
  if (!s.contract.type) return 'Vínculo sem mapeamento'
  if (!s.contract.salary || !s.contract.weeklyHours) return 'Sem salário ou carga horária na fonte'
  return null
}

function shiftBlock(s: SourceCrewRecord, branchId: string, ctx: DiffContext): string | null {
  return s.shiftCode && !(ctx.shifts[branchId] ?? []).includes(s.shiftCode) ? `Turno ${s.shiftCode} não existe na filial` : null
}
