import { BadRequestException, Inject, Injectable } from '@nestjs/common'
import type { CrewRole, EmployeeStatus, Prisma } from '@prisma/client'
import type { CrewSyncApplyDto, CrewSyncBoardDto, CrewSyncPreview, CrewSyncPreviewDto, CrewSyncResult, CrewSyncSourceInfo } from '@nyx/schemas'
import type { AuthUser } from '@nyx/types'
import { PrismaService } from '../../../../prisma/prisma.service'
import { addDays, dayOf, localToday, toDbDate, type Day } from '../../timetabling/plan-validity'
import { assertNoConflict, assertSingleActive, closeOpenContract } from '../../../hr/contract/contract.rules'
import { CrewMemberShiftService } from '../crew-member/crew-member-shift.service'
import { renderCrewBoard } from './crew-board.renderer'
import { br, crewSyncDiff, type DiffEntry, type NyxCrew } from './crew-sync.diff'
import { preferredNameOf } from './crew-sync.normalize'
import { CREW_SOURCES, type CrewSource, type SourceCrewRecord } from './crew-sync.source'

type Tx = Prisma.TransactionClient
interface Ctx {
  label:    string
  shiftId:  Map<string, string>
  jobTitle: Map<string, { id: string; name: string; crewRole: { role: CrewRole } | null }>
}

// The crew sync: reads a source, compares it with nyx (crew-sync.diff) and applies, item by item,
// what the user confirmed. Rules: docs/integrations/globus/employee-sync.md
@Injectable()
export class CrewSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shifts: CrewMemberShiftService,
    @Inject(CREW_SOURCES) private readonly sources: CrewSource[],
  ) {}

  async listSources(user: AuthUser): Promise<CrewSyncSourceInfo[]> {
    const out: CrewSyncSourceInfo[] = []
    for (const s of this.sources) {
      const branches = await this.prisma.branch.findMany({
        where:   { name: { in: s.branchNames }, ...(user.role === 'admin' ? {} : { id: { in: user.branchIds } }) },
        orderBy: { name: 'asc' },
        select:  { id: true, name: true },
      })
      out.push({ key: s.key, label: s.label, branches, hasBoard: !!s.board })
    }
    return out
  }

  // the source's active crew as it is there today, whether or not in nyx
  async board(dto: CrewSyncBoardDto) {
    const { source, branches } = await this.resolve(dto)
    if (!source.board) throw new BadRequestException('A fonte não exporta o quadro')
    const names = branches.map(b => b.name)
    const day = localToday()
    return { workbook: renderCrewBoard(names, await source.board(names, day)), filename: `quadro-${source.key.toLowerCase()}-${day}.xlsx` }
  }

  async preview(dto: CrewSyncPreviewDto): Promise<CrewSyncPreview> {
    const { source, branches, entries, nyx, fetchedAt } = await this.compare(dto)
    const lastGen = await this.prisma.rosterGeneration.groupBy({
      by: ['branchId'], where: { branchId: { in: dto.branchIds }, role: 'DRIVER' }, _max: { toDate: true },
    })
    const today = localToday()
    const shiftFrom = (id: string) => {
      const last = lastGen.find(g => g.branchId === id)?._max.toDate
      const after = last ? addDays(dayOf(last), 1) : today
      return after > today ? after : today
    }
    const shiftCodes = await this.prisma.crewShift.findMany({
      where: { branches: { some: { branchId: { in: dto.branchIds } } } }, orderBy: { code: 'asc' }, select: { code: true },
    })
    return {
      source: source.key, sourceLabel: source.label, fetchedAt,
      branches: branches.map(b => ({ ...b, shiftFrom: shiftFrom(b.id) })),
      shifts:   shiftCodes.map(s => s.code),
      members:  Object.fromEntries(nyx.map(n => [n.code, { active: n.status === 'ACTIVE', shift: n.shift }])),
      items:    entries.map(e => e.item),
    }
  }

  // Reads the source again and applies the chosen items whose data didn't change since the preview,
  // each in its own transaction
  async apply(dto: CrewSyncApplyDto, user: AuthUser): Promise<CrewSyncResult> {
    const { entries, source } = await this.compare(dto)
    const byId = new Map(entries.map(e => [e.item.id, e]))
    const ctx = await this.applyContext(source.label)
    const result: CrewSyncResult = { applied: [], changed: [], failed: [] }

    for (const asked of dto.items) {
      const e = byId.get(asked.id)
      const [code] = asked.id.split(':')
      if (!e || e.item.signature !== asked.signature) { result.changed.push({ id: asked.id, code, name: e?.item.name ?? '' }); continue }
      const { item } = e
      const who = { id: item.id, code: item.code, name: item.name }
      if (item.blocked) { result.failed.push({ ...who, error: item.blocked }); continue }
      if (item.group === 'DECISION' && (asked.choice ?? item.choice) === 'keep') { result.applied.push({ ...who, text: 'Mantido' }); continue }
      const from = dto.shiftFrom[item.branchId]
      if (item.group === 'SHIFT' && !from) { result.failed.push({ ...who, error: 'Informe a data do turno da filial' }); continue }
      try {
        const text = await this.prisma.$transaction(tx => this.applyOne(tx, e, from, ctx, user.id))
        result.applied.push({ ...who, text })
      } catch (err) {
        result.failed.push({ ...who, error: err instanceof Error ? err.message : String(err) })
      }
    }
    return result
  }

  // ── reading ──

  private async resolve(dto: CrewSyncBoardDto) {
    const source = this.sources.find(s => s.key === dto.source)
    if (!source) throw new BadRequestException('Fonte desconhecida')
    const branches = await this.prisma.branch.findMany({ where: { id: { in: dto.branchIds }, name: { in: source.branchNames } }, orderBy: { name: 'asc' }, select: { id: true, name: true } })
    if (branches.length !== dto.branchIds.length) throw new BadRequestException('Filial fora da fonte')
    return { source, branches }
  }

  private async compare(dto: CrewSyncPreviewDto) {
    const { source, branches } = await this.resolve(dto)

    const [records, nyx, shiftLinks, jobTitles, employees] = await Promise.all([
      source.fetch(branches.map(b => b.name)),
      this.loadNyx(dto.branchIds),
      this.prisma.crewShiftBranch.findMany({ where: { branchId: { in: dto.branchIds } }, select: { branchId: true, shift: { select: { code: true } } } }),
      this.prisma.jobTitle.findMany({ select: { name: true } }),
      this.prisma.employee.findMany({ select: { code: true, taxId: true, crewMember: { select: { id: true } } } }),
    ])
    const shifts: Record<string, string[]> = {}
    for (const l of shiftLinks) (shifts[l.branchId] ??= []).push(l.shift.code)

    const entries = crewSyncDiff(records, nyx, {
      scopes:    dto.scopes,
      branches,
      shifts,
      jobTitles: new Set(jobTitles.map(j => j.name)),
      codes:     new Map(employees.map(e => [e.code, !!e.crewMember])),
      taxIds:    new Map(employees.map(e => [e.taxId, e.code])),
    })
    return { source, branches, entries, nyx, fetchedAt: new Date().toISOString() }
  }

  private async loadNyx(branchIds: string[]): Promise<NyxCrew[]> {
    const rows = await this.prisma.crewMember.findMany({
      where:  { employee: { branchId: { in: branchIds } } },
      select: {
        id: true,
        employee: {
          select: {
            id: true, code: true, fullName: true, branchId: true, status: true,
            contracts: { orderBy: { startDate: 'desc' }, take: 1, select: { startDate: true } },
          },
        },
        shifts: { where: { validTo: null }, select: { shift: { select: { code: true } } } },
      },
    })
    return rows.map(r => ({
      employeeId:        r.employee.id,
      crewMemberId:      r.id,
      code:              r.employee.code,
      name:              r.employee.fullName,
      branchId:          r.employee.branchId,
      status:            r.employee.status,
      lastContractStart: r.employee.contracts[0] ? dayOf(r.employee.contracts[0].startDate) : null,
      shift:             r.shifts[0]?.shift.code ?? null,
    }))
  }

  private async applyContext(label: string): Promise<Ctx> {
    const [shifts, jobTitles] = await Promise.all([
      this.prisma.crewShift.findMany({ select: { id: true, code: true } }),
      this.prisma.jobTitle.findMany({ select: { id: true, name: true, crewRole: { select: { role: true } } } }),
    ])
    return { label, shiftId: new Map(shifts.map(s => [s.code, s.id])), jobTitle: new Map(jobTitles.map(j => [j.name, j])) }
  }

  // ── writing ──

  private async applyOne(tx: Tx, e: DiffEntry, shiftFrom: Day | undefined, ctx: Ctx, userId: string): Promise<string> {
    const { item } = e
    const s = e.record!
    const n = e.nyx
    const today = localToday()

    switch (item.group) {
      case 'NEW':
        return this.create(tx, s, item.branchId, ctx, userId)
      case 'TERMINATED':
        return this.setStatus(tx, ctx, n!, 'TERMINATED', userId, `desligado em ${br(s.terminationDate)}${s.terminationReason ? `, motivo ${s.terminationReason}` : ''}`, s.terminationDate ?? today)
      case 'LEFT': {
        const since = s.functionSince && s.functionSince <= today ? s.functionSince : today
        return this.setStatus(tx, ctx, n!, 'TERMINATED', userId, `fora do quadro, função alterada para ${s.functionLabel} em ${br(since)}`, since)
      }
      case 'LEAVE':
        return this.setStatus(tx, ctx, n!, 'ON_LEAVE', userId, leaveText(s))
      case 'RETURN':
        return this.setStatus(tx, ctx, n!, 'ACTIVE', userId, 'retorno de afastamento')
      case 'REACTIVATE': {
        await this.addContract(tx, n!.employeeId, s, ctx)
        if (s.shiftCode && s.shiftCode !== n!.shift) await this.startShift(tx, n!, s.shiftCode, today, ctx, userId)
        return this.setStatus(tx, ctx, n!, s.status, userId, `reativado, nova admissão em ${br(s.hireDate)}`)
      }
      case 'DECISION': {
        if (n!.status === 'TERMINATED') return this.setStatus(tx, ctx, n!, s.status, userId, 'reativado, ativo na fonte com a mesma admissão')
        if (s.status === 'TERMINATED') return this.setStatus(tx, ctx, n!, 'TERMINATED', userId, `desligado em ${br(s.terminationDate)}${s.terminationReason ? `, motivo ${s.terminationReason}` : ''}`, s.terminationDate ?? today)
        if (!s.jobTitleName) return this.setStatus(tx, ctx, n!, 'TERMINATED', userId, `fora do quadro, função alterada para ${s.functionLabel}`, today)
        return this.setStatus(tx, ctx, n!, s.status, userId, s.status === 'ON_LEAVE' ? leaveText(s) : 'ativado, ativo na fonte')
      }
      case 'SHIFT':
        await this.startShift(tx, n!, s.shiftCode!, shiftFrom!, ctx, userId)
        return `Turno ${n!.shift ?? '—'} → ${s.shiftCode} a partir de ${br(shiftFrom)}`
      default:
        throw new BadRequestException('Item só informativo')
    }
  }

  // status + termination date + the note line (before the current notes) + the change log
  private async setStatus(tx: Tx, ctx: Ctx, n: NyxCrew, status: EmployeeStatus, userId: string, text: string, terminationDate?: string): Promise<string> {
    const current = await tx.employee.findUniqueOrThrow({ where: { id: n.employeeId }, select: { status: true, notes: true } })
    await tx.employee.update({
      where: { id: n.employeeId },
      data:  {
        status,
        terminationDate: status === 'TERMINATED' ? toDbDate(terminationDate ?? localToday()) : null,
        notes:           withNote(current.notes, ctx.label, text),
      },
    })
    await this.log(tx, n.employeeId, 'status', current.status, status, userId)
    return capitalize(text)
  }

  private async startShift(tx: Tx, n: NyxCrew, code: string, from: Day, ctx: Ctx, userId: string) {
    const shiftId = ctx.shiftId.get(code)
    if (!shiftId) throw new BadRequestException(`Turno ${code} não existe`)
    await this.shifts.startShift(n.crewMemberId, shiftId, from, tx)
    await this.log(tx, n.employeeId, 'shift', n.shift, code, userId)
  }

  private async create(tx: Tx, s: SourceCrewRecord, branchId: string, ctx: Ctx, userId: string): Promise<string> {
    const employee = await tx.employee.create({
      data: {
        branchId, code: s.code, fullName: s.fullName, preferredName: preferredNameOf(s.fullName), taxId: s.taxId!,
        dateOfBirth: s.dateOfBirth ? toDbDate(s.dateOfBirth) : null, gender: s.gender, status: s.status, hireDate: toDbDate(s.hireDate),
        notes: withNote(null, ctx.label, `cadastrado, admissão em ${br(s.hireDate)}`),
      },
    })
    await this.addContract(tx, employee.id, s, ctx)
    const role = ctx.jobTitle.get(s.jobTitleName!)?.crewRole?.role ?? 'DRIVER'
    const member = await tx.crewMember.create({ data: { employeeId: employee.id, role } })
    const shiftId = ctx.shiftId.get(s.shiftCode!)
    if (!shiftId) throw new BadRequestException(`Turno ${s.shiftCode} não existe`)
    await this.shifts.startShift(member.id, shiftId, localToday(), tx)
    await this.log(tx, employee.id, 'status', null, s.status, userId)
    return `Cadastrado · ${s.shiftCode}`
  }

  // a new contract from the source, closing the open one before it (contract rules)
  private async addContract(tx: Tx, employeeId: string, s: SourceCrewRecord, ctx: Ctx) {
    const jobTitle = ctx.jobTitle.get(s.jobTitleName!)
    if (!jobTitle || !s.contract.type || !s.contract.salary || !s.contract.weeklyHours) throw new BadRequestException('Contrato incompleto na fonte')
    const start = toDbDate(s.hireDate)
    await assertNoConflict(tx, employeeId, start, null)
    await closeOpenContract(tx, employeeId, start)
    await assertSingleActive(tx, employeeId, 'ACTIVE')
    await tx.contract.create({
      data: {
        employeeId, jobTitleId: jobTitle.id, type: s.contract.type, startDate: start, status: 'ACTIVE',
        salary: s.contract.salary, weeklyHours: s.contract.weeklyHours,
        // the 5x2 journey (2026-12-16 on): the source has no such field
        workDaysPerWeek: 5,
      },
    })
  }

  private log(tx: Tx, employeeId: string, field: string, oldValue: string | null, newValue: string | null, userId: string) {
    if (oldValue === newValue) return
    return tx.employeeChange.create({ data: { employeeId, field, oldValue, newValue, origin: 'SYNC', userId } })
  }
}

const leaveText = (s: SourceCrewRecord) =>
  `afastado desde ${br(s.leave?.start)}${s.leave?.reason ? ` (${s.leave.reason})` : ''}${s.leave?.expectedReturn ? `, previsão ${br(s.leave.expectedReturn)}` : ''}`

// "03/12/2026 Sync Globus: <text>" on top of the notes, separated by "--"
function withNote(notes: string | null, label: string, text: string): string {
  const line = `${br(localToday())} Sync ${label}: ${text}`
  return notes ? `${line}\n--\n${notes}` : line
}

const capitalize = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
