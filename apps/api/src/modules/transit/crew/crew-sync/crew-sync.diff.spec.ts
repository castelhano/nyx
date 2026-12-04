import { describe, expect, it } from 'vitest'
import { crewSyncDiff, type DiffContext, type NyxCrew } from './crew-sync.diff'
import { maskCpf, normalizeName, preferredNameOf } from './crew-sync.normalize'
import type { SourceCrewRecord } from './crew-sync.source'

const B = { id: 'b1', name: 'RC' }

const rec = (code: string, over: Partial<SourceCrewRecord> = {}): SourceCrewRecord => ({
  code, branchName: 'RC', taxId: `000.000.000-${code.slice(-2)}`, fullName: `Pessoa ${code}`, dateOfBirth: null, gender: 'MALE',
  status: 'ACTIVE', hireDate: '2020-01-01', terminationDate: null, terminationReason: null, leave: null,
  functionLabel: 'MOTORISTA', functionSince: '2020-01-01', jobTitleName: 'Motorista',
  contract: { type: 'CLT', salary: 3710, weeklyHours: 42 }, shiftCode: '1P', ...over,
})
const crew = (code: string, over: Partial<NyxCrew> = {}): NyxCrew => ({
  employeeId: `e${code}`, crewMemberId: `c${code}`, code, name: `Pessoa ${code}`, branchId: B.id,
  status: 'ACTIVE', lastContractStart: '2020-01-01', shift: '1P', ...over,
})
const ctx = (nyx: NyxCrew[], over: Partial<DiffContext> = {}): DiffContext => ({
  scopes: ['NEW', 'STATUS', 'SHIFT'], branches: [B], shifts: { b1: ['1P', '2P', '3P'] }, jobTitles: new Set(['Motorista']),
  codes: new Map(nyx.map(n => [n.code, true])), taxIds: new Map(), ...over,
})
const run = (records: SourceCrewRecord[], nyx: NyxCrew[], over: Partial<DiffContext> = {}) =>
  crewSyncDiff(records, nyx, ctx(nyx, over)).map(e => e.item)

describe('crew sync diff', () => {
  it('finds nothing when both sides agree', () => {
    expect(run([rec('1')], [crew('1')])).toEqual([])
  })

  it('suggests status changes from the source', () => {
    const items = run(
      [rec('1', { status: 'TERMINATED', terminationDate: '2026-11-10', terminationReason: 'A PEDIDO' }),
       rec('2', { status: 'ON_LEAVE', leave: { start: '2026-10-01', expectedReturn: null, reason: 'I.N.S.S.' } }),
       rec('3'),
       rec('4', { jobTitleName: null, functionLabel: 'INSTRUTOR' })],
      [crew('1'), crew('2'), crew('3', { status: 'ON_LEAVE' }), crew('4')],
    )
    expect(items.map(i => [i.code, i.group, i.checked])).toEqual([['1', 'TERMINATED', true], ['2', 'LEAVE', true], ['3', 'RETURN', true], ['4', 'LEFT', true]])
    expect(items[0].note).toBe('Desligado em 10/11/2026 · A PEDIDO')
    expect(items[3].note).toContain('INSTRUTOR')
  })

  it('asks for every INACTIVE one, suggesting to keep unless the source terminated', () => {
    const items = run([rec('1'), rec('2', { status: 'TERMINATED' })], [crew('1', { status: 'INACTIVE' }), crew('2', { status: 'INACTIVE' })])
    expect(items.map(i => [i.group, i.choice])).toEqual([['DECISION', 'keep'], ['DECISION', 'apply']])
    expect(items[1].choices?.find(c => c.key === 'apply')?.label).toBe('Desligar')
  })

  it('reactivates on a newer admission, asks otherwise', () => {
    const items = run(
      [rec('1', { hireDate: '2026-11-01' }), rec('2')],
      [crew('1', { status: 'TERMINATED' }), crew('2', { status: 'TERMINATED' })],
    )
    expect(items.map(i => [i.code, i.group, i.choice])).toEqual([['1', 'REACTIVATE', undefined], ['2', 'DECISION', 'keep']])
  })

  it('changes the shift, blocked when the branch lacks it', () => {
    const items = run([rec('1', { shiftCode: '2P' }), rec('2', { shiftCode: '4P' })], [crew('1'), crew('2')])
    expect(items.map(i => [i.current, i.proposed, i.blocked, i.checked])).toEqual([
      ['1P', '2P', null, true],
      ['1P', '4P', 'Turno 4P não existe na filial', false],
    ])
  })

  it('creates new crew, blocking a known CPF (rehire) and missing mappings', () => {
    const items = run(
      [rec('5'), rec('6', { taxId: '111.111.111-11' }), rec('7', { contract: { type: null, salary: 1, weeklyHours: 42 } }), rec('8', { status: 'TERMINATED' })],
      [],
      { taxIds: new Map([['111.111.111-11', '30001']]) },
    )
    expect(items.map(i => [i.code, i.group, i.blocked])).toEqual([
      ['5', 'NEW', null],
      ['6', 'NEW', 'CPF já cadastrado na matrícula 30001: possível recontratação, atualize a matrícula antes'],
      ['7', 'NEW', 'Vínculo sem mapeamento'],
    ])
    expect(items[0].effect).toEqual({ active: true, shift: '1P' })
  })

  it('offers a new one on leave unselected', () => {
    const [item] = run([rec('5', { status: 'ON_LEAVE', leave: { start: '2020-02-01', expectedReturn: null, reason: 'I.N.S.S.' } })], [])
    expect([item.group, item.checked, item.note]).toEqual(['NEW', false, 'Admissão em 01/01/2020 · afastado desde 01/02/2020 · I.N.S.S.'])
  })

  it('keeps only the asked scopes and lists codes missing from the source', () => {
    const items = run([rec('1', { shiftCode: '2P', status: 'ON_LEAVE' })], [crew('1'), crew('9')], { scopes: ['SHIFT'] })
    expect(items.map(i => i.group)).toEqual(['SHIFT'])
    expect(run([], [crew('9')]).map(i => [i.group, i.checked])).toEqual([['NOT_FOUND', false]])
  })

  it('gives a stable id and signature', () => {
    const [a] = run([rec('1', { shiftCode: '2P' })], [crew('1')])
    const [b] = run([rec('1', { shiftCode: '2P' })], [crew('1')])
    expect(a.id).toBe('1:SHIFT')
    expect(a.signature).toBe(b.signature)
  })
})

describe('crew sync normalization', () => {
  it('normalizes names', () => {
    expect(normalizeName('  JOÃO  DA SILVA ')).toBe('Joao da Silva')
    expect(normalizeName("ANA D'AVILA E SOUZA")).toBe("Ana D'Avila e Souza")
    expect(normalizeName('DOS SANTOS')).toBe('Dos Santos')
    expect(preferredNameOf('Luiz Fernando Dias dos Santos')).toBe('Luiz Santos')
    expect(preferredNameOf('Ubaldo')).toBe('Ubaldo')
  })
  it('masks CPF', () => {
    expect(maskCpf('1234567890')).toBe('012.345.678-90')
    expect(maskCpf('')).toBeNull()
  })
})
