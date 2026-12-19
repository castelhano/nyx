'use client'

import { useEffect, useMemo, useState } from 'react'
import { Icons }               from '@/lib/icons'
import { cn, extractError }    from '@/lib/utils'
import { Button }              from '@/components/ui/button'
import { Select }              from '@/components/ui/select'
import { Input }               from '@/components/ui/input'
import { Breadcrumb }          from '@/components/ui/breadcrumb'
import { useTopbarActions }    from '@/components/layout/topbar-actions-context'
import { useShortcut }         from '@/lib/keywatch'
import { apiFetch }            from '@/lib/auth'
import { useToast }            from '@/lib/toast-context'
import { useConfirm }          from '@/lib/confirm-context'
import {
  DIR_SHORT, dayLabel, hhmm, pct, tripLabel,
  type Block, type Decision, type Direction, type ReviewDetail, type ReviewTrip,
} from './types'

// What the person chose for a block: '' pending, 'S' the suggestion, 'T:<tripId>' another trip,
// 'L' a line + direction with no trip, 'D' discard
interface Choice { value: string; line?: string; direction?: Direction }

// trip chips: the same look in the vehicle header and in the legend
const CHIP        = 'px-1.5 py-0.5 rounded-sm text-[11px] font-mono border'
const CHIP_DONE   = 'border-border text-muted-foreground'
const CHIP_MISSED = 'border-red-400/60 text-red-600 dark:text-red-400 bg-red-500/5'
const CHIP_CUT    = 'border-amber-400 dark:border-amber-500/60 border-2'
const CHIP_EXTRA  = 'border-dashed'

const NEAR  = 90  // minutes around a block in which the vehicle's own trips are offered
const OTHER = 30  // minutes around a block in which other vehicles' trips of the block's line are offered

export function DayReview({ id, onBack }: { id: string; onBack: () => void }) {
  const { toast } = useToast()
  const confirm   = useConfirm()
  const [detail,   setDetail]   = useState<ReviewDetail | null>(null)
  const [blocks,   setBlocks]   = useState<Block[]>([])
  const [choices,  setChoices]  = useState<Map<string, Choice>>(new Map())
  const [onlyOpen, setOnlyOpen] = useState(true)
  const [search,   setSearch]   = useState('')
  const [minConf,  setMinConf]  = useState(70)
  const [saving,   setSaving]   = useState(false)
  const [dirty,    setDirty]    = useState(false)

  async function load() {
    const res  = await apiFetch(`/transit/demand-review/${id}`)
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(extractError(body, 'Erro ao carregar o dia')); return }
    const d = body as ReviewDetail
    const restored = restore(d)
    setDetail(d)
    setBlocks(restored.blocks)
    setChoices(restored.choices)
    setDirty(false)
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const trips     = useMemo(() => detail?.result.trips ?? [], [detail])
  const tripMap   = useMemo(() => new Map(trips.map(t => [t.id, t])), [trips])
  const byVehicle = useMemo(() => {
    const m = new Map<string, ReviewTrip[]>()
    for (const t of trips) { const l = m.get(t.vehicle) ?? []; l.push(t); m.set(t.vehicle, l) }
    return m
  }, [trips])
  const lineCodes = useMemo(
    () => [...new Set([...(detail?.result.lines ?? []).map(l => l.line), ...blocks.map(b => b.line)])].filter(Boolean).sort(),
    [detail, blocks],
  )

  function setChoice(blockId: string, c: Choice) {
    setChoices(prev => new Map(prev).set(blockId, c))
    setDirty(true)
  }

  function acceptSuggestions(filter: (b: Block) => boolean) {
    const next = new Map(choices)
    let n = 0
    for (const b of blocks) {
      if (!b.suggestion || (next.get(b.id)?.value ?? '') !== '' || !filter(b)) continue
      next.set(b.id, { value: 'S' })
      n++
    }
    setChoices(next)
    if (n > 0) setDirty(true)
    toast.success(n === 0 ? 'Nenhum bloco a aceitar' : `${n} ${n === 1 ? 'bloco aceito' : 'blocos aceitos'}`)
  }

  // splits a block at its widest gap; each part keeps the block's choice
  function split(b: Block) {
    if (b.validations.length < 2) return
    let at = 1, gap = -1
    for (let i = 1; i < b.validations.length; i++) {
      const g = b.validations[i][1] - b.validations[i - 1][1]
      if (g > gap) { gap = g; at = i }
    }
    const part = (vals: Block['validations']): Block => ({ ...b, id: vals[0][0], from: vals[0][1], to: vals[vals.length - 1][1], validations: vals })
    const a = part(b.validations.slice(0, at)), c = part(b.validations.slice(at))
    setBlocks(prev => prev.flatMap(x => (x.id === b.id ? [a, c] : [x])))
    const choice = choices.get(b.id)
    if (choice) setChoices(prev => { const m = new Map(prev); m.delete(b.id); m.set(a.id, choice); m.set(c.id, choice); return m })
    setDirty(true)
  }

  function decisionsOut(): Decision[] {
    const out: Decision[] = []
    for (const b of blocks) {
      const c = choices.get(b.id)
      if (!c || c.value === '') continue
      const ids  = b.validations.map(v => v[0])
      const none = { cittatiTripId: null, tripVehicle: null, tripPlannedAt: null }
      if (c.value === 'D') { out.push({ validationIds: ids, action: 'DISCARD', ...none, lineCode: null, direction: null }); continue }
      if (c.value === 'L') {
        if (c.line && c.direction) out.push({ validationIds: ids, action: 'LINE', ...none, lineCode: c.line, direction: c.direction })
        continue
      }
      const tripId = c.value === 'S' ? b.suggestion?.tripId : c.value.slice(2)
      const t = tripId ? tripMap.get(tripId) : undefined
      if (!t) continue
      out.push({ validationIds: ids, action: 'TRIP', cittatiTripId: t.id, tripVehicle: t.vehicle, tripPlannedAt: t.plannedStart, lineCode: t.line, direction: t.direction })
    }
    return out
  }

  async function save(): Promise<boolean> {
    if (saving) return false
    setSaving(true)
    try {
      const res  = await apiFetch(`/transit/demand-review/${id}/decisions`, { method: 'PUT', body: JSON.stringify({ decisions: decisionsOut() }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(extractError(body, 'Erro ao salvar as decisões')); return false }
      setDetail(body as ReviewDetail)
      setDirty(false)
      return true
    } finally {
      setSaving(false)
    }
  }

  async function handleSave() {
    if (await save()) toast.success('Decisões salvas')
  }

  async function handleConfirm() {
    if (!(await save())) return
    const res  = await apiFetch(`/transit/demand-review/${id}/confirm`, { method: 'POST' })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(extractError(body, 'Erro ao confirmar o dia')); return }
    const unknown = (body.unknownLines ?? []) as Array<{ code: string; n: number }>
    toast.success(
      `Dia confirmado: ${Number(body.boardings).toLocaleString('pt-BR')} embarques` +
      (body.pending ? ` · ${body.pending} sem decisão ficaram fora` : '') +
      (unknown.length ? ` · linhas fora do cadastro: ${unknown.map(u => `${u.code} (${u.n})`).join(', ')}` : ''),
    )
    load()
  }

  async function back() {
    if (dirty && !(await confirm({ title: 'Decisões não salvas', description: 'As decisões feitas desde o último salvamento serão perdidas.', confirmLabel: 'Voltar mesmo assim', variant: 'destructive' }))) return
    onBack()
  }

  async function reload() {
    if (dirty && !(await confirm({ title: 'Recarregar o dia?', description: 'As decisões não salvas serão descartadas e o dia volta como está no servidor.', confirmLabel: 'Recarregar', variant: 'destructive' }))) return
    load()
  }

  useTopbarActions([
    { label: saving ? 'Salvando…' : 'Salvar', icon: Icons.Save, onClick: handleSave, primary: true, disabled: saving || !detail, keybind: 'ALT+G' },
    { label: 'Confirmar dia', icon: Icons.CheckCircle, onClick: handleConfirm, disabled: saving || !detail },
    { label: 'Voltar', icon: Icons.ArrowLeft, onClick: back, variant: 'ghost' as const },
  ], [saving, detail, blocks, choices, dirty])

  useShortcut('alt+g', handleSave, { desc: 'Salvar decisões', icon: Icons.Save })
  useShortcut('alt+v', back,       { desc: 'Voltar aos dias', icon: Icons.ArrowLeft, order: 2 })
  useShortcut('alt+l', reload, { display: false })

  if (!detail) return <p className="p-6 text-sm text-muted-foreground">Carregando…</p>

  const s        = detail.result.summary
  const auto     = s.stageA + s.stageB + s.noGps
  const isOpen   = (b: Block) => (choices.get(b.id)?.value ?? '') === ''
  const open     = blocks.filter(isOpen)
  const openN    = open.reduce((n, b) => n + b.validations.length, 0)
  const stale    = detail.decisions.filter(d => d.stale).length
  const q        = search.trim().toUpperCase()
  const shown    = blocks.filter(b => (!onlyOpen || isOpen(b)) && (!q || b.vehicle.includes(q) || b.line.includes(q)))
  const vehicles = [...new Set(shown.map(b => b.vehicle))]

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="px-6 pt-4 pb-2 shrink-0">
        <Breadcrumb segments={[
          { label: 'Transit',         href: '/transit' },
          { label: 'Linhas',          href: '/transit/transit-line' },
          { label: 'Revisar Demanda', href: '/transit/transit-line/demand-review' },
          { label: dayLabel(detail.day) },
        ]} />
      </div>

      <div className="flex-1 overflow-y-auto px-6 pb-6 space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2 text-center">
          <Stat label="Embarques"           value={s.total.toLocaleString('pt-BR')} />
          <Stat label="Na viagem (GPS)"     value={pct(s.stageA, s.total)} hint={`${s.stageA.toLocaleString('pt-BR')} dentro da viagem`} />
          <Stat label="Tolerância terminal" value={pct(s.stageB, s.total)} hint={`${s.stageB.toLocaleString('pt-BR')} até 20 min antes / depois`} />
          <Stat label="Linhas sem GPS"      value={s.noGps.toLocaleString('pt-BR')} />
          <Stat label="Linha divergente"    value={s.divergentLine.toLocaleString('pt-BR')} hint="Prodata em outra linha; vale a do GPS" />
          <Stat label="Sem decisão"         value={openN.toLocaleString('pt-BR')} warn={openN > 0} hint={`${open.length} blocos · automático ${pct(auto, s.total)}`} />
        </div>

        {stale > 0 && (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            {stale} {stale === 1 ? 'decisão aponta' : 'decisões apontam'} para viagens que não estão mais na Cittati: os embarques voltaram a ficar sem decisão.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant="outline" onClick={() => acceptSuggestions(b => !!b.suggestion?.premarked)}>
            Aceitar pré-marcadas ({open.filter(b => b.suggestion?.premarked).length})
          </Button>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => acceptSuggestions(b => (b.suggestion?.confidence ?? 0) >= minConf)}>
              Aceitar sugestões com confiança ≥
            </Button>
            <input
              type="number" min={50} max={100} value={minConf}
              onChange={e => setMinConf(Math.max(50, Math.min(100, Number(e.target.value))))}
              className="w-16 px-2 py-1 text-sm border border-input rounded-sm bg-input-bg focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </div>
          <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
            <input type="checkbox" checked={onlyOpen} onChange={e => setOnlyOpen(e.target.checked)} />
            Só sem decisão
          </label>
          <Input size="sm" placeholder="Carro ou linha" value={search} onChange={e => setSearch(e.target.value)} className="w-40" />
          <span className="text-xs text-muted-foreground ml-auto">
            {detail.status === 'CONFIRMED' ? 'Confirmado' : 'Rascunho'}{dirty ? ' · alterações não salvas' : ''}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span>Viagens da Cittati:</span>
          <span className="flex items-center gap-1.5"><span className={cn(CHIP, CHIP_DONE)}>LEG</span> realizada</span>
          <span className="flex items-center gap-1.5"><span className={cn(CHIP, CHIP_MISSED)}>LEG</span> omitida (sem GPS ou não feita)</span>
          <span className="flex items-center gap-1.5"><span className={cn(CHIP, CHIP_DONE, CHIP_CUT)}>LEG</span> cortada (terminou fora do ponto final da rota)</span>
          <span className="flex items-center gap-1.5"><span className={cn(CHIP, CHIP_DONE, CHIP_EXTRA)}>LEG</span> extra</span>
          <span>· I ida, V volta · passe o mouse para ver motivo e embarques</span>
        </div>

        {vehicles.length === 0 && (
          <p className="text-sm text-muted-foreground py-12 text-center">
            {blocks.length === 0 ? 'Nada a revisar: todos os embarques foram atribuídos automaticamente.' : 'Nenhum bloco com esse filtro.'}
          </p>
        )}

        {vehicles.map(vehicle => (
          <VehicleSection
            key={vehicle}
            vehicle={vehicle}
            trips={byVehicle.get(vehicle) ?? []}
            blocks={shown.filter(b => b.vehicle === vehicle)}
            allTrips={trips}
            tripMap={tripMap}
            lineCodes={lineCodes}
            choices={choices}
            onChoice={setChoice}
            onSplit={split}
          />
        ))}
      </div>
    </div>
  )
}

function Stat({ label, value, hint, warn }: { label: string; value: string; hint?: string; warn?: boolean }) {
  return (
    <div className="rounded-sm p-3 bg-muted" title={hint}>
      <div className={cn('text-xl font-bold tabular-nums', warn && 'text-amber-600 dark:text-amber-400')}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
      {hint && <div className="text-[11px] text-muted-foreground/80 truncate">{hint}</div>}
    </div>
  )
}

function VehicleSection({ vehicle, trips, blocks, allTrips, tripMap, lineCodes, choices, onChoice, onSplit }: {
  vehicle:   string
  trips:     ReviewTrip[]
  blocks:    Block[]
  allTrips:  ReviewTrip[]
  tripMap:   Map<string, ReviewTrip>
  lineCodes: string[]
  choices:   Map<string, Choice>
  onChoice:  (blockId: string, c: Choice) => void
  onSplit:   (b: Block) => void
}) {
  return (
    <div className="border border-border rounded-lg">
      <div className="px-3 py-2 bg-muted/50 border-b border-border space-y-1">
        <div className="text-sm font-semibold">
          Carro {vehicle || '(sem número)'}
          {trips.length === 0 && <span className="ml-2 text-xs font-normal text-amber-600 dark:text-amber-400">sem viagens na Cittati neste dia</span>}
        </div>
        {trips.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {trips.map(t => (
              <span
                key={t.id}
                title={`${tripLabel(t)}${t.reason ? ` — ${t.reason}` : ''} · ${t.boardings} embarques automáticos`}
                className={cn(CHIP, t.done ? CHIP_DONE : CHIP_MISSED, t.cut && CHIP_CUT, t.extra && CHIP_EXTRA)}
              >
                {t.line} {DIR_SHORT[t.direction][0]} {hhmm(t.from)}{t.done ? '' : ' ✕'}
              </span>
            ))}
          </div>
        )}
      </div>
      <table className="w-full text-sm">
        <tbody>
          {blocks.map(b => (
            <BlockRow
              key={b.id}
              block={b}
              own={trips.filter(t => t.to >= b.from - NEAR && t.from <= b.to + NEAR)}
              others={allTrips.filter(t => t.vehicle !== vehicle && t.line === b.line && t.to >= b.from - OTHER && t.from <= b.to + OTHER).slice(0, 20)}
              suggested={b.suggestion ? tripMap.get(b.suggestion.tripId) ?? null : null}
              lineCodes={lineCodes}
              choice={choices.get(b.id) ?? { value: '' }}
              onChoice={c => onChoice(b.id, c)}
              onSplit={() => onSplit(b)}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function BlockRow({ block: b, own, others, suggested, lineCodes, choice, onChoice, onSplit }: {
  block:     Block
  own:       ReviewTrip[]
  others:    ReviewTrip[]
  suggested: ReviewTrip | null
  lineCodes: string[]
  choice:    Choice
  onChoice:  (c: Choice) => void
  onSplit:   () => void
}) {
  const n = b.validations.length
  return (
    <tr className={cn('border-t border-border first:border-t-0', choice.value !== '' && 'bg-emerald-500/5')}>
      <td className="px-3 py-1.5 font-mono whitespace-nowrap w-32">{hhmm(b.from)}–{hhmm(b.to)}</td>
      <td className="px-3 py-1.5 text-right tabular-nums w-16">{n}</td>
      <td className="px-3 py-1.5 text-xs text-muted-foreground whitespace-nowrap w-40" title="Linha e sentido registrados na Prodata">
        Prodata: {b.line} {b.direction ? DIR_SHORT[b.direction] : ''}
      </td>
      <td className="px-3 py-1.5 text-xs whitespace-nowrap">
        {suggested
          ? (
            <span className={cn(b.suggestion?.premarked && 'font-medium')}>
              Sugestão: {tripLabel(suggested)} · {b.suggestion?.confidence}%{b.suggestion?.premarked ? ' ✓' : ''}
              {b.suggestion?.swapFor !== undefined && (
                <span className="ml-1 text-sky-600 dark:text-sky-400" title="A viagem foi programada para outro carro, que não embarcou ninguém nela: este carro fez no lugar">
                  · troca {b.suggestion.swapFor ? `do ${b.suggestion.swapFor}` : 'de carro'}
                </span>
              )}
            </span>
          )
          : <span className="text-muted-foreground">Sem sugestão</span>}
      </td>
      <td className="px-3 py-1.5 w-[28rem]">
        <div className="flex items-center gap-2">
          <Select
            value={choice.value}
            onChange={e => onChoice({ value: e.target.value, line: choice.line ?? b.line, direction: choice.direction ?? b.direction ?? 'OUTBOUND' })}
            size="sm"
            className="flex-1 min-w-0"
          >
            <option value="">Sem decisão</option>
            {suggested && <option value="S">Aceitar sugestão</option>}
            {own.length > 0 && (
              <optgroup label="Viagens deste carro">
                {own.map(t => <option key={t.id} value={`T:${t.id}`}>{tripLabel(t)}</option>)}
              </optgroup>
            )}
            {others.length > 0 && (
              <optgroup label={`Outros carros da linha ${b.line}`}>
                {others.map(t => <option key={t.id} value={`T:${t.id}`}>{tripLabel(t)}</option>)}
              </optgroup>
            )}
            <option value="L">Linha e sentido, sem viagem…</option>
            <option value="D">Descartar</option>
          </Select>
          {choice.value === 'L' && (
            <>
              <Select value={choice.line ?? ''} onChange={e => onChoice({ ...choice, line: e.target.value })} size="sm" className="w-24">
                {lineCodes.map(c => <option key={c} value={c}>{c}</option>)}
              </Select>
              <Select value={choice.direction ?? 'OUTBOUND'} onChange={e => onChoice({ ...choice, direction: e.target.value as Direction })} size="sm" className="w-24">
                <option value="OUTBOUND">Ida</option>
                <option value="INBOUND">Volta</option>
              </Select>
            </>
          )}
          <Button size="icon" variant="ghost" onClick={onSplit} disabled={n < 2} title="Dividir no maior intervalo">
            <Icons.Scissors className="w-4 h-4" />
          </Button>
        </div>
      </td>
    </tr>
  )
}

// the saved decisions back onto the blocks. A block split before saving comes back as one from
// the server: it is split again wherever consecutive boardings carry different decisions
function restore(d: ReviewDetail): { blocks: Block[]; choices: Map<string, Choice> } {
  const byValidation = new Map<string, Decision>()
  for (const dec of d.decisions) if (!dec.stale) for (const v of dec.validationIds) byValidation.set(v, dec)

  const blocks: Block[] = []
  const choices = new Map<string, Choice>()
  for (const b of d.result.blocks) {
    let run: Block['validations'] = []
    let runDec: Decision | undefined
    const flush = () => {
      if (run.length === 0) return
      const part: Block = run.length === b.validations.length ? b : { ...b, id: run[0][0], from: run[0][1], to: run[run.length - 1][1], validations: run }
      blocks.push(part)
      const c = runDec ? choiceOf(runDec, part, d) : null
      if (c) choices.set(part.id, c)
      run = []
    }
    for (const v of b.validations) {
      const dec = byValidation.get(v[0])
      if (run.length > 0 && dec !== runDec) flush()
      runDec = dec
      run.push(v)
    }
    flush()
  }
  return { blocks, choices }
}

function choiceOf(dec: Decision, b: Block, d: ReviewDetail): Choice | null {
  if (dec.action === 'DISCARD') return { value: 'D' }
  if (dec.action === 'LINE') return { value: 'L', line: dec.lineCode ?? b.line, direction: dec.direction ?? 'OUTBOUND' }
  const trip = d.result.trips.find(t => t.id === dec.cittatiTripId)
    ?? d.result.trips.find(t => t.vehicle === dec.tripVehicle && t.line === dec.lineCode && t.direction === dec.direction && t.plannedStart === dec.tripPlannedAt)
  if (!trip) return null
  return { value: trip.id === b.suggestion?.tripId ? 'S' : `T:${trip.id}` }
}
