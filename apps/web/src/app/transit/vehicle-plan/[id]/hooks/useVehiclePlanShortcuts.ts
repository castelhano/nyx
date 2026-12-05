'use client'

import { useEffect, type RefObject, type Dispatch, type SetStateAction } from 'react'
import { useRouter } from 'next/navigation'
import { Icons } from '@/lib/icons'
import { useShortcut } from '@/lib/keywatch'
import type { ShortcutSection } from '@/lib/keywatch'
import { useConfirm } from '@/lib/confirm-context'
import { isEditableTarget } from '@/lib/use-undo-history'
import { findAnchoredBreakIds, type TripPatch, type DeadrunPatch, type BlockFilter } from './useGanttEditor'
import type { GanttBoardHandle } from '../components/GanttBoard'
import type { GotoMode } from '../components/GotoBlockInput'
import type { PendingAddEntry } from '../components/AddTripModal'
import type { VehiclePlanGanttData } from '../views/vehicles.view'
import type { Selection, GanttActionSpec } from '../engine/gantt.types'
import type { ResolvedDeltaGroup } from '../views/line-freq.view'

// ── shortcut modal sections (see docs/TODO.md) ───────────────────────────────
const SEC_GERAL:   ShortcutSection = { label: 'Geral' } // no hint — same bucket as the "no section" fallback on any page
const SEC_PAINEIS: ShortcutSection = { label: 'Painéis', hint: 'Mostra/oculta painéis auxiliares do Gantt' }
const SEC_NAV_BLOCO:   ShortcutSection = { label: 'Navegação base', hint: 'Navegação entre viagens' }
const SEC_NAV_SENTIDO: ShortcutSection = { label: 'Navegação — sentido', hint: 'Navegação de viagens no mesmo sentido' }
const SEC_SELECAO: ShortcutSection = { label: 'Seleção de viagem', hint: 'Ações habilitadas quando existe seleção de viagens' }
const SEC_MOVER:   ShortcutSection = { label: 'Movimentação de bloco', hint: 'Só aparece com uma seleção de viagens ativa' }
const SEC_EDICAO:  ShortcutSection = {
  label: 'Edição de viagens',
  hint:  'Operações sob viagens e blocos',
}
const SEC_ACOES: ShortcutSection = { label: 'Ações rápidas', hint: 'Atalhos de contexto pra viagem focada' }

type NavItem  = { segId: string; dep: number }
type TripItem = { segId: string; dep: number; direction: string; lineId: string }

interface UseVehiclePlanShortcutsParams {
  // canEdit gates structural/bulk flows (Redistribuir, Finalizar Plano) — DRAFT-only.
  // canEditGantt gates punctual Gantt edits (add trip/block, timing, delete, headway
  // distribute) — allowed on DRAFT and ACTIVE plans. See page.tsx for the split.
  canEdit:            boolean
  canEditGantt:        boolean
  isNew:               boolean
  ganttBoardRef:        RefObject<GanttBoardHandle | null>
  shiftAnchorRef:       RefObject<string | null>

  selection:            Selection | null
  setSelection:         Dispatch<SetStateAction<Selection | null>>
  focusedSegId:         string | null
  setFocusedSegId:      Dispatch<SetStateAction<string | null>>
  tripSeqAnchor:        string | null
  setTripSeqAnchor:     Dispatch<SetStateAction<string | null>>
  moveTargetBlockId:    string | null
  setMoveTargetBlockId: Dispatch<SetStateAction<string | null>>
  editBarOpen:          boolean
  selectedLineIds:      Set<string>
  setSelectedLineIds:   Dispatch<SetStateAction<Set<string>>>
  linesPanelOpen:       boolean
  navBlocks:            NavItem[][]
  // Same shape as navBlocks, restricted to blocks visible under the active
  // block filter (filtered ∪ pinned) — see docs/proposal/
  // plan_vehicle_plan_block_filter_v1.md §4. Equal to navBlocks with no
  // filter active. Used for ↑/↓ block-to-block navigation; focus recovery (in
  // useGanttEditor) moves a focus the filter hides onto it.
  visibleNavBlocks:     NavItem[][]
  // Same restriction as visibleNavBlocks, but over allTrips (PageUp/PageDown
  // and shift+Home/End, same-direction nav) — without it those would walk
  // focus straight into a block hidden by the filter, since the unfiltered
  // allTrips ignores it entirely.
  visibleAllTrips:      TripItem[]
  mergedPlottedData:    VehiclePlanGanttData | null
  moveTargetBlocks:     { allBlockIds: string[]; sourceIndex: number } | null
  pendingAdds:          PendingAddEntry[]
  pendingDeletes:       Set<string>
  pendingDeadrunDeletes: Set<string>
  pendingIntervalDeletes: Set<string>
  setPendingAdds:        Dispatch<SetStateAction<PendingAddEntry[]>>
  setPendingDeletes:     Dispatch<SetStateAction<Set<string>>>
  setPendingChanges:     Dispatch<SetStateAction<Map<string, TripPatch>>>
  setPendingDeadrunDeletes: Dispatch<SetStateAction<Set<string>>>
  setPendingDeadrunChanges: Dispatch<SetStateAction<Map<string, DeadrunPatch>>>
  pendingCount:         number

  freqPanelOpen:        boolean
  setFreqPanelOpen:     Dispatch<SetStateAction<boolean>>
  setFreqDeltaView:     Dispatch<SetStateAction<boolean>>
  deltaGroups:          ResolvedDeltaGroup[]
  setAddTripOpen:       Dispatch<SetStateAction<boolean>>
  setLineFreqOpen:      Dispatch<SetStateAction<boolean>>
  setLinesPanelOpen:    Dispatch<SetStateAction<boolean>>
  setSummaryLineIds:    Dispatch<SetStateAction<string[] | null>>
  setRedistributeModal: Dispatch<SetStateAction<{ lineId: string } | null>>

  blockFilterOpen:      boolean
  setBlockFilterOpen:   Dispatch<SetStateAction<boolean>>
  setGotoMode:          (mode: GotoMode | null) => void
  setBlockFilter:       (next: BlockFilter | null) => void
  clearFilterPins:      () => void

  clearAllPending:            () => void
  handleSavePendingWithConfirm:    () => void
  handleDiscardPendingWithConfirm: () => void
  stepPendingHistory:         (dir: 'undo' | 'redo') => void
  handleToggleEditBar:        () => void
  handleSelectionChange:      (sel: Selection | null) => void
  vehiclesActionSpec:          GanttActionSpec<VehiclePlanGanttData>
  stepMoveTarget:              (prev: string | null, dir: 1 | -1) => string | null
  handleConfirmMove:           () => void
  handleDistributeHeadway:     () => void
  handleFinalizePlan:          () => void
  handleRenumberBlocks:        () => void
  handleTripTimingOp:          (op: 'grow' | 'shrink' | 'push' | 'pull' | 'growOnly' | 'shrinkOnly' | 'pushOnly' | 'pullOnly' | 'growStart' | 'shrinkStart' | 'extendToNext') => void
  discardBreaks:               (ids: string[]) => void
  handleCreateEmptyBlock:      () => void
}

export function useVehiclePlanShortcuts({
  canEdit, canEditGantt, isNew, ganttBoardRef, shiftAnchorRef,
  selection, setSelection, focusedSegId, setFocusedSegId, tripSeqAnchor, setTripSeqAnchor,
  moveTargetBlockId, setMoveTargetBlockId, editBarOpen, selectedLineIds, setSelectedLineIds, linesPanelOpen, navBlocks, visibleNavBlocks, visibleAllTrips,
  mergedPlottedData, moveTargetBlocks, pendingAdds, pendingDeletes, pendingDeadrunDeletes, pendingIntervalDeletes,
  setPendingAdds, setPendingDeletes, setPendingChanges, setPendingDeadrunDeletes, setPendingDeadrunChanges,
  pendingCount, freqPanelOpen, setFreqPanelOpen, setFreqDeltaView, deltaGroups,
  setAddTripOpen, setLineFreqOpen, setLinesPanelOpen,
  setSummaryLineIds, setRedistributeModal,
  blockFilterOpen, setBlockFilterOpen, setBlockFilter, clearFilterPins, setGotoMode,
  clearAllPending, handleSavePendingWithConfirm, handleDiscardPendingWithConfirm, stepPendingHistory, handleToggleEditBar,
  handleSelectionChange, vehiclesActionSpec, stepMoveTarget, handleConfirmMove, handleDistributeHeadway,
  handleFinalizePlan, handleRenumberBlocks, handleTripTimingOp, discardBreaks, handleCreateEmptyBlock,
}: UseVehiclePlanShortcutsParams) {
  const router  = useRouter()
  const confirm = useConfirm()

  // ── keyboard nav focus ────────────────────────────────────────────────────

  useEffect(() => {
    if (!editBarOpen) {
      setFocusedSegId(null)
      setSelection(null)
      shiftAnchorRef.current = null
      return
    }
    // Focus already placed by whoever opened the bar (goto block lands on its target).
    if (focusedSegId) return
    // visibleNavBlocks, not navBlocks — landing focus on a block hidden by an
    // active filter left it "stuck": that segId never appears in
    // visibleNavBlocks, so ↑/↓ (which walks visibleNavBlocks) never finds it.
    const first = visibleNavBlocks[0]
    if (first?.length) setFocusedSegId(first[0].segId)
  }, [editBarOpen]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── shortcuts ─────────────────────────────────────────────────────────────

  useShortcut('alt+v', () => {
    if (editBarOpen && pendingCount > 0) {
      confirm({
        title:        'Sair do modo de edição',
        description:  'Existem alterações pendentes que serão descartadas ao sair.',
        confirmLabel: 'Sair e descartar',
        variant:      'destructive',
      }).then(ok => {
        if (!ok) return
        clearAllPending()
        router.push('/transit/vehicle-plan')
      })
    } else {
      router.push('/transit/vehicle-plan')
    }
  }, {
    desc:    'Voltar',
    icon:    Icons.ArrowLeft,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    context: 'all',
    section: SEC_GERAL,
  })

  useShortcut('ctrl+;', () => setFreqPanelOpen(v => !v), {
    desc:   'Frequência de atendimento',
    icon:   Icons.BarChart2,
    origin: 'apps/web/src/app/transit/vehicle-plan/[id]/page',
    section: SEC_PAINEIS,
  })

  // Not ctrl+shift+; — keywatch matches on the literal ev.key, and Shift held on
  // a punctuation key changes what ev.key actually is (';' → ':' on a US layout,
  // something else on others), so that combo can never fire on a real keyboard —
  // unlike ctrl+shift+arrow elsewhere in this file, where the arrow's ev.key
  // ("ArrowLeft") doesn't change when Shift is held. Alt doesn't remap the base
  // character the way Shift does, so ctrl+alt+; stays ';' across layouts.
  useShortcut('ctrl+alt+;', () => setFreqDeltaView(v => !v), {
    desc:    'Alternar visão no delta',
    icon:    Icons.MapPin,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: freqPanelOpen && deltaGroups.length > 0,
    section: SEC_PAINEIS,
  })

  useShortcut('alt+g', () => handleSavePendingWithConfirm(), {
    desc:    'Salvar alterações pendentes',
    icon:    Icons.Save,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen,
    section: SEC_GERAL,
  })

  useShortcut('alt+l', () => {
    handleDiscardPendingWithConfirm()
    if (linesPanelOpen) setSelectedLineIds(new Set())
  }, {
    desc:    'Reverte alterações pendentes',
    icon:    Icons.Undo2,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen || linesPanelOpen,
    section: SEC_GERAL,
  })

  // preventDefault off: a focused form field keeps its native ctrl+z
  useShortcut('ctrl+z', (ev) => {
    if (isEditableTarget(ev)) return
    ev.preventDefault()
    stepPendingHistory('undo')
  }, {
    desc:           'Desfazer última alteração pendente',
    icon:           Icons.Undo2,
    origin:         'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled:        editBarOpen,
    preventDefault: false,
    section:        SEC_GERAL,
  })

  useShortcut('ctrl+shift+z', (ev) => {
    if (isEditableTarget(ev)) return
    ev.preventDefault()
    stepPendingHistory('redo')
  }, {
    desc:           'Refazer alteração desfeita',
    icon:           Icons.Redo2,
    origin:         'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled:        editBarOpen,
    preventDefault: false,
    section:        SEC_GERAL,
  })

  useShortcut('q+n', () => setAddTripOpen(true), {
    desc:    'Adicionar viagem',
    icon:    Icons.Plus,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && canEditGantt && selectedLineIds.size > 0,
    section: SEC_EDICAO,
  })

  useShortcut('q+w+n', () => handleCreateEmptyBlock(), {
    desc:    'Criar novo bloco (vazio)',
    icon:    Icons.Plus,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && canEditGantt,
    section: SEC_EDICAO,
  })

  useShortcut('q+w+r', () => setRedistributeModal({ lineId: [...selectedLineIds][0] }), {
    desc:    'Redistribuir viagens',
    icon:    Icons.Shuffle,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && canEdit && selectedLineIds.size === 1,
    section: SEC_EDICAO,
  })

  useShortcut('f9', () => handleToggleEditBar(), {
    desc:    'Exibir/ocultar barra de edição',
    icon:    Icons.SlidersHorizontal,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: !isNew,
    section: SEC_GERAL,
  })

  useShortcut('ctrl+.', () => setLineFreqOpen(v => !v), {
    desc:    'Painel de frequência da linha',
    icon:    Icons.LayoutList,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    section: SEC_PAINEIS,
  })

  useShortcut('ctrl+g', () => setGotoMode('block'), {
    desc:    'Ir para bloco',
    icon:    Icons.Search,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: !isNew,
    section: SEC_GERAL,
  })

  useShortcut('ctrl+shift+g', () => setGotoMode('line'), {
    desc:    'Ir para linha',
    icon:    Icons.Search,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: !isNew,
    section: SEC_GERAL,
  })

  useShortcut('f6', () => setLinesPanelOpen(v => !v), {
    desc:    'Painel de linhas',
    icon:    Icons.List,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: !isNew,
    section: SEC_PAINEIS,
  })

  // Closing the bar (F7 again, or Esc below) clears the filter and the pins made
  // for it — simpler than keeping an "invisible" filter running in the
  // background. Pins holding a block off the selected lines stay (see clearFilterPins).
  useShortcut('f7', () => {
    setBlockFilterOpen(v => {
      if (v) { setBlockFilter(null); clearFilterPins() }
      return !v
    })
  }, {
    desc:    'Filtro de blocos por horário',
    icon:    Icons.Filter,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: !isNew,
    section: SEC_PAINEIS,
  })

  useShortcut('esc', () => {
    setBlockFilterOpen(false)
    setBlockFilter(null)
    clearFilterPins()
  }, {
    desc:    'Fecha e limpa o filtro de blocos',
    icon:    Icons.X,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    // a selection (or sequence range) takes the first esc — the filter only goes on the next one
    enabled: blockFilterOpen && !(editBarOpen && (selection || tripSeqAnchor != null)),
    section: SEC_PAINEIS,
  })

  useShortcut('alt+;', () => setSummaryLineIds(v => v ? null : [...selectedLineIds]), {
    desc:    'Resumo comparativo do plano / linhas',
    icon:    Icons.BarChart2,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: !isNew,
    section: SEC_PAINEIS,
  })

  // Bound to ctrl+enter instead of the physical ContextMenu key: Firefox refuses
  // to let preventDefault() suppress its native menu when triggered via keyboard
  // (Menu key / Shift+F10) — deliberate accessibility restriction, not a bug, and
  // not something fixable from JS. ctrl+enter has no browser default action to
  // fight, so it works identically everywhere.
  useShortcut('ctrl+enter', () => {
    if (!focusedSegId) return
    const segs = ganttBoardRef.current?.getSegments() ?? []
    const seg  = segs.find(s => s.id === focusedSegId)
    if (!seg) return
    const rows = ganttBoardRef.current?.getRows() ?? []
    handleSelectionChange(vehiclesActionSpec.resolveSelection(seg, selection, { allSegments: segs, allRows: rows }))
  }, {
    desc:    'Selecionar viagem focada',
    icon:    Icons.CheckSquare,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection && !!focusedSegId,
    section: SEC_SELECAO,
  })

  useShortcut('←', () => {
    setSelection(null); shiftAnchorRef.current = null; setTripSeqAnchor(null)
    if (!focusedSegId) {
      const first = navBlocks.find(block => block.length > 0)?.[0]
      if (first) setFocusedSegId(first.segId)
      return
    }
    for (const block of navBlocks) {
      const idx = block.findIndex(i => i.segId === focusedSegId)
      if (idx > 0) { setFocusedSegId(block[idx - 1].segId); break }
      if (idx === 0) break
    }
  }, {
    desc:    'Viagem anterior',
    icon:    Icons.ArrowLeft,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_NAV_BLOCO,
  })

  useShortcut('→', () => {
    setSelection(null); shiftAnchorRef.current = null; setTripSeqAnchor(null)
    if (!focusedSegId) {
      const first = navBlocks.find(block => block.length > 0)?.[0]
      if (first) setFocusedSegId(first.segId)
      return
    }
    for (const block of navBlocks) {
      const idx = block.findIndex(i => i.segId === focusedSegId)
      if (idx !== -1 && idx < block.length - 1) { setFocusedSegId(block[idx + 1].segId); break }
      if (idx === block.length - 1) break
    }
  }, {
    desc:    'Próxima viagem',
    icon:    Icons.ArrowRight,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_NAV_BLOCO,
  })

  useShortcut('↑', () => {
    if (!focusedSegId) return
    setSelection(null); shiftAnchorRef.current = null; setTripSeqAnchor(null)
    for (let bi = 1; bi < visibleNavBlocks.length; bi++) {
      const idx = visibleNavBlocks[bi].findIndex(i => i.segId === focusedSegId)
      if (idx === -1) continue
      const curDep = visibleNavBlocks[bi][idx].dep
      const prev   = visibleNavBlocks[bi - 1]
      if (!prev.length) break
      const nearest = prev.reduce((best, item) =>
        Math.abs(item.dep - curDep) < Math.abs(best.dep - curDep) ? item : best
      )
      setFocusedSegId(nearest.segId)
      break
    }
  }, {
    desc:    'Bloco anterior',
    icon:    Icons.ArrowUp,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_NAV_BLOCO,
  })

  useShortcut('↓', () => {
    if (!focusedSegId) return
    setSelection(null); shiftAnchorRef.current = null; setTripSeqAnchor(null)
    for (let bi = 0; bi < visibleNavBlocks.length - 1; bi++) {
      const idx = visibleNavBlocks[bi].findIndex(i => i.segId === focusedSegId)
      if (idx === -1) continue
      const curDep = visibleNavBlocks[bi][idx].dep
      const next   = visibleNavBlocks[bi + 1]
      if (!next.length) break
      const nearest = next.reduce((best, item) =>
        Math.abs(item.dep - curDep) < Math.abs(best.dep - curDep) ? item : best
      )
      setFocusedSegId(nearest.segId)
      break
    }
  }, {
    desc:    'Próximo bloco',
    icon:    Icons.ArrowDown,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_NAV_BLOCO,
  })

  useShortcut('shift+←', () => {
    if (!focusedSegId) return
    if (!shiftAnchorRef.current) shiftAnchorRef.current = focusedSegId

    let nextFocus = focusedSegId
    for (const block of navBlocks) {
      const idx = block.findIndex(i => i.segId === focusedSegId)
      if (idx > 0)   { nextFocus = block[idx - 1].segId; break }
      if (idx === 0) break
    }
    setFocusedSegId(nextFocus)

    const segs   = ganttBoardRef.current?.getSegments() ?? []
    const anchor = segs.find(s => s.id === shiftAnchorRef.current!)
    const target = segs.find(s => s.id === nextFocus)
    if (!anchor || !target) return
    if (anchor.id === target.id) {
      setSelection({ type: 'trip', segment: anchor })
    } else if (anchor.rowId === target.rowId) {
      const rowId     = anchor.rowId
      const spanStart = Math.min(anchor.startMinute, target.startMinute)
      const spanEnd   = Math.max(anchor.endMinute,   target.endMinute)
      setSelection({
        type:     'interval',
        rowId,
        from:     anchor,
        to:       target,
        segments: segs.filter(s => s.rowId === rowId && s.endMinute > spanStart && s.startMinute < spanEnd),
      })
    }
  }, {
    desc:    'Estender seleção (bloco/intervalo)',
    icon:    Icons.ArrowLeft,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen,
    section: SEC_SELECAO,
  })

  useShortcut('shift+→', () => {
    if (!focusedSegId) return
    if (!shiftAnchorRef.current) shiftAnchorRef.current = focusedSegId

    let nextFocus = focusedSegId
    for (const block of navBlocks) {
      const idx = block.findIndex(i => i.segId === focusedSegId)
      if (idx !== -1 && idx < block.length - 1) { nextFocus = block[idx + 1].segId; break }
      if (idx === block.length - 1)              break
    }
    setFocusedSegId(nextFocus)

    const segs   = ganttBoardRef.current?.getSegments() ?? []
    const anchor = segs.find(s => s.id === shiftAnchorRef.current!)
    const target = segs.find(s => s.id === nextFocus)
    if (!anchor || !target) return
    if (anchor.id === target.id) {
      setSelection({ type: 'trip', segment: anchor })
    } else if (anchor.rowId === target.rowId) {
      const rowId     = anchor.rowId
      const spanStart = Math.min(anchor.startMinute, target.startMinute)
      const spanEnd   = Math.max(anchor.endMinute,   target.endMinute)
      setSelection({
        type:     'interval',
        rowId,
        from:     anchor,
        to:       target,
        segments: segs.filter(s => s.rowId === rowId && s.endMinute > spanStart && s.startMinute < spanEnd),
      })
    }
  }, {
    desc:    'Estender seleção (bloco/intervalo)',
    icon:    Icons.ArrowRight,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen,
    section: SEC_SELECAO,
  })

  // `selection` is already cleared by GanttActionBar's native Escape (only
  // mounted when there's a selection) — this only handles what nothing else
  // does: the trip-sequence range anchor (shift+pagedown/pageup), to avoid
  // duplicating the dismiss.
  useShortcut('esc', () => {
    setTripSeqAnchor(null)
  }, {
    desc:    'Limpa seleção de sequência',
    icon:    Icons.X,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && tripSeqAnchor != null,
    section: SEC_SELECAO,
  })

  // ── move-target navigation (Up/Down with active selection) ──────────────────

  const selectionHasTrips = selection
    ? (selection.type === 'trip'
        ? selection.segment.kind === 'trip'
        : selection.segments.some(s => s.kind === 'trip'))
    : false

  useShortcut('↑', () => {
    if (!moveTargetBlocks) return
    setTripSeqAnchor(null)
    setMoveTargetBlockId(prev => stepMoveTarget(prev, -1))
  }, {
    desc:    'Bloco alvo anterior',
    icon:    Icons.ArrowUp,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && selectionHasTrips,
    section: SEC_MOVER,
  })

  useShortcut('↓', () => {
    if (!moveTargetBlocks) return
    setTripSeqAnchor(null)
    setMoveTargetBlockId(prev => stepMoveTarget(prev, 1))
  }, {
    desc:    'Próximo bloco alvo',
    icon:    Icons.ArrowDown,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && selectionHasTrips,
    section: SEC_MOVER,
  })

  useShortcut('q+m', () => handleConfirmMove(), {
    desc:    'Mover viagens para bloco alvo',
    icon:    Icons.ArrowRightLeft,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && selectionHasTrips && !!moveTargetBlockId,
    section: SEC_MOVER,
  })

  useShortcut('q+w+g', () => handleFinalizePlan(), {
    desc:    'Validar e consolidar plano (linhas selecionadas)',
    icon:    Icons.CheckCircle,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && canEdit,
    section: SEC_GERAL,
  })

  useShortcut('q+w+o', () => handleRenumberBlocks(), {
    desc:    'Reordenar blocos por linha',
    icon:    Icons.ListOrdered,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && canEdit,
    section: SEC_GERAL,
  })

  useShortcut('pagedown', () => {
    if (!focusedSegId || focusedSegId.endsWith(':dr')) return
    setTripSeqAnchor(null)
    const curIdx = visibleAllTrips.findIndex(t => t.segId === focusedSegId)
    if (curIdx === -1) return
    const { direction, lineId } = visibleAllTrips[curIdx]
    for (let i = curIdx + 1; i < visibleAllTrips.length; i++) {
      const t = visibleAllTrips[i]
      if (t.direction === direction && t.lineId === lineId) { setFocusedSegId(t.segId); break }
    }
  }, {
    desc:    'Próxima viagem mesma linha/sentido',
    icon:    Icons.ArrowDown,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_NAV_SENTIDO,
  })

  useShortcut('shift+pagedown', () => {
    if (!focusedSegId || focusedSegId.endsWith(':dr')) return
    if (tripSeqAnchor == null) setTripSeqAnchor(focusedSegId)
    const curIdx = visibleAllTrips.findIndex(t => t.segId === focusedSegId)
    if (curIdx === -1) return
    const { direction, lineId } = visibleAllTrips[curIdx]
    for (let i = curIdx + 1; i < visibleAllTrips.length; i++) {
      const t = visibleAllTrips[i]
      if (t.direction === direction && t.lineId === lineId) { setFocusedSegId(t.segId); break }
    }
  }, {
    desc:    'Estende seleção até próxima viagem mesma linha/sentido',
    icon:    Icons.ArrowDown,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_SELECAO,
  })

  useShortcut('pageup', () => {
    if (!focusedSegId || focusedSegId.endsWith(':dr')) return
    setTripSeqAnchor(null)
    const curIdx = visibleAllTrips.findIndex(t => t.segId === focusedSegId)
    if (curIdx === -1) return
    const { direction, lineId } = visibleAllTrips[curIdx]
    for (let i = curIdx - 1; i >= 0; i--) {
      const t = visibleAllTrips[i]
      if (t.direction === direction && t.lineId === lineId) { setFocusedSegId(t.segId); break }
    }
  }, {
    desc:    'Viagem anterior mesma linha/sentido',
    icon:    Icons.ArrowUp,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_NAV_SENTIDO,
  })

  useShortcut('shift+pageup', () => {
    if (!focusedSegId || focusedSegId.endsWith(':dr')) return
    if (tripSeqAnchor == null) setTripSeqAnchor(focusedSegId)
    const curIdx = visibleAllTrips.findIndex(t => t.segId === focusedSegId)
    if (curIdx === -1) return
    const { direction, lineId } = visibleAllTrips[curIdx]
    for (let i = curIdx - 1; i >= 0; i--) {
      const t = visibleAllTrips[i]
      if (t.direction === direction && t.lineId === lineId) { setFocusedSegId(t.segId); break }
    }
  }, {
    desc:    'Estende seleção até viagem anterior mesma linha/sentido',
    icon:    Icons.ArrowUp,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_SELECAO,
  })

  useShortcut('q+ ', () => handleDistributeHeadway(), {
    desc:    'Distribuir frequência viagens',
    icon:    Icons.AlignHorizontalDistributeCenter,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && canEditGantt && !selection,
    preventDefault: true,
    section: SEC_SELECAO,
  })

  useShortcut('home', () => {
    // Earliest item across the whole day, not just block 0 — blocks aren't
    // ordered by the time range they cover, so the block first in the array
    // isn't necessarily the one starting earliest. visibleNavBlocks (not
    // navBlocks) — landing on an item from a block hidden by the filter would
    // leave focus stuck, same issue as the editBarOpen effect above.
    const first = visibleNavBlocks.flat().reduce<NavItem | null>((min, item) => (!min || item.dep < min.dep) ? item : min, null)
    if (first) { setFocusedSegId(first.segId); setSelection(null); shiftAnchorRef.current = null }
  }, {
    desc:    'Primeiro item do dia',
    icon:    Icons.ArrowLeft,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_NAV_BLOCO,
  })

  useShortcut('end', () => {
    // Same reasoning as 'home' above, mirrored for the latest item of the day.
    const last = visibleNavBlocks.flat().reduce<NavItem | null>((max, item) => (!max || item.dep > max.dep) ? item : max, null)
    if (last) { setFocusedSegId(last.segId); setSelection(null); shiftAnchorRef.current = null }
  }, {
    desc:    'Último item do dia',
    icon:    Icons.ArrowRight,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_NAV_BLOCO,
  })

  useShortcut('shift+home', () => {
    if (!focusedSegId || focusedSegId.endsWith(':dr')) return
    const curIdx = visibleAllTrips.findIndex(t => t.segId === focusedSegId)
    if (curIdx === -1) return
    const dir = visibleAllTrips[curIdx].direction
    const first = visibleAllTrips.find(t => t.direction === dir)
    if (first) setFocusedSegId(first.segId)
  }, {
    desc:    'Primeira viagem do sentido',
    icon:    Icons.ArrowLeft,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_NAV_SENTIDO,
  })

  useShortcut('shift+end', () => {
    if (!focusedSegId || focusedSegId.endsWith(':dr')) return
    const curIdx = visibleAllTrips.findIndex(t => t.segId === focusedSegId)
    if (curIdx === -1) return
    const dir = visibleAllTrips[curIdx].direction
    for (let i = visibleAllTrips.length - 1; i >= 0; i--) {
      if (visibleAllTrips[i].direction === dir) { setFocusedSegId(visibleAllTrips[i].segId); break }
    }
  }, {
    desc:    'Última viagem do sentido',
    icon:    Icons.ArrowRight,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && !selection,
    section: SEC_NAV_SENTIDO,
  })

  // ── trip timing shortcuts (edit bar, single-trip focus) ──────────────────
  const isTripFocused  = editBarOpen && !!focusedSegId && !focusedSegId.endsWith(':dr')
  const isBreakFocused = editBarOpen && !!focusedSegId && focusedSegId.endsWith(':bk')
  const isDeadrunFocused = editBarOpen && !!focusedSegId && focusedSegId.endsWith(':dr')
  // Deadruns and breaks can now be nudged the same way trips are (grow/shrink/
  // push/pull, see handleTripTimingOp) — so the timing shortcuts just need
  // something focused at all, not specifically a trip. Kept separate from
  // isTripFocused, which still gates the trip-only actions below (lock,
  // details, add access/return/interval — none of those apply to a deadrun).
  const isTimingFocused = editBarOpen && !!focusedSegId

  const editOrigin = 'apps/web/src/app/transit/vehicle-plan/[id]/page'
  useShortcut('+',              () => handleTripTimingOp('grow'),      { desc: 'Crescer viagem (propaga)',                      icon: Icons.Plus,               origin: editOrigin, enabled: isTimingFocused, section: SEC_EDICAO })
  useShortcut('-',              () => handleTripTimingOp('shrink'),    { desc: 'Encolher viagem  (propaga)',                    icon: Icons.MinusSquare,        origin: editOrigin, enabled: isTimingFocused, section: SEC_EDICAO })
  useShortcut(' ',              () => handleTripTimingOp('push'),      { desc: 'Empurrar viagem (propaga)',                     icon: Icons.ArrowRightFromLine, origin: editOrigin, enabled: isTimingFocused, preventDefault: true, section: SEC_EDICAO })
  useShortcut('backspace',      () => handleTripTimingOp('pull'),      { desc: 'Puxar viagem (propaga)',                        icon: Icons.ArrowLeft,          origin: editOrigin, enabled: isTimingFocused, preventDefault: true, section: SEC_EDICAO })
  useShortcut('shift++',        () => handleTripTimingOp('growOnly'),  { desc: 'Crescer viagem',                                icon: Icons.Plus,               origin: editOrigin, enabled: isTimingFocused, section: SEC_EDICAO })
  useShortcut('shift+-',        () => handleTripTimingOp('shrinkOnly'),{ desc: 'Encolher viagem',                               icon: Icons.MinusSquare,        origin: editOrigin, enabled: isTimingFocused, section: SEC_EDICAO })
  useShortcut('shift+ ',        () => handleTripTimingOp('pushOnly'),  { desc: 'Empurrar viagem',                               icon: Icons.ArrowRightFromLine, origin: editOrigin, enabled: isTimingFocused, preventDefault: true, section: SEC_EDICAO })
  useShortcut('shift+backspace',() => handleTripTimingOp('pullOnly'),  { desc: 'Puxar viagem',                                  icon: Icons.ArrowLeft,          origin: editOrigin, enabled: isTimingFocused, preventDefault: true, section: SEC_EDICAO })
  useShortcut('ctrl+shift+backspace', () => handleTripTimingOp('growStart'),   { desc: 'Antecipar início (mantém o fim)', icon: Icons.ArrowLeft,          origin: editOrigin, enabled: isTimingFocused, preventDefault: true, section: SEC_EDICAO })
  useShortcut('ctrl+shift+ ',         () => handleTripTimingOp('shrinkStart'), { desc: 'Atrasar início (mantém o fim)',   icon: Icons.ArrowRightFromLine, origin: editOrigin, enabled: isTimingFocused, preventDefault: true, section: SEC_EDICAO })

  // Extends the focused break up to the next item in the block (trip, deadrun or
  // another break), minus 1min, capped at its IntervalType.maxMinutes.
  useShortcut('q+ ', () => handleTripTimingOp('extendToNext'), { desc: 'Estender intervalo até o próximo item', icon: Icons.Coffee, origin: editOrigin, enabled: isBreakFocused, preventDefault: true, section: SEC_EDICAO })

  // Direct shortcuts for context-bar actions on the focused trip — resolves and
  // filters through the exact same vehiclesActionSpec the bar itself uses, so
  // eligibility (canAddAccess/canAddReturn/canAddInterval/canAddDisplacement) always matches what
  // would actually be shown; outside that eligibility it's a silent no-op.
  //
  // If a multi-trip interval selection is already active and covers the focused
  // segment, act on that whole selection instead of collapsing it back down to a
  // single trip — resolveSelection(seg, null, ...) always builds a fresh
  // single-segment selection, which would otherwise silently discard the rest of
  // the selection (e.g. q+j only marking the last-focused trip of a range).
  function triggerFocusedTripAction(actionId: string) {
    if (!focusedSegId || !mergedPlottedData) return
    const selectionCoversFocus = selection && (
      selection.type === 'trip'
        ? selection.segment.id === focusedSegId
        : selection.segments.some(s => s.id === focusedSegId)
    )
    let resolved = selectionCoversFocus ? selection : null
    if (!resolved) {
      const segs = ganttBoardRef.current?.getSegments() ?? []
      const seg  = segs.find(s => s.id === focusedSegId)
      if (!seg) return
      const rows = ganttBoardRef.current?.getRows() ?? []
      resolved   = vehiclesActionSpec.resolveSelection(seg, null, { allSegments: segs, allRows: rows })
    }
    if (!resolved) return
    const actions = vehiclesActionSpec.getActions(resolved, mergedPlottedData, () => {})
    actions.find(a => a.id === actionId)?.onClick()
  }

  useShortcut('q+l', () => triggerFocusedTripAction('lock'),         { desc: 'Bloquear/desbloquear viagem', icon: Icons.Lock,   origin: editOrigin, enabled: isTripFocused, section: SEC_ACOES })
  useShortcut('q+j', () => triggerFocusedTripAction('trip-details'), { desc: 'Detalhes da viagem',          icon: Icons.Tag,    origin: editOrigin, enabled: isTripFocused, section: SEC_ACOES })
  useShortcut('q+e', () => triggerFocusedTripAction('access'),       { desc: 'Adicionar acesso',            icon: Icons.MapPin, origin: editOrigin, enabled: isTripFocused, section: SEC_ACOES })
  useShortcut('q+r', () => triggerFocusedTripAction('return'),       { desc: 'Adicionar recolhida',         icon: Icons.Truck,  origin: editOrigin, enabled: isTripFocused, section: SEC_ACOES })
  useShortcut('q+i', () => triggerFocusedTripAction('add-interval'), { desc: 'Adicionar intervalo',         icon: Icons.Coffee, origin: editOrigin, enabled: isTripFocused || isDeadrunFocused, section: SEC_ACOES })
  useShortcut('q+d', () => triggerFocusedTripAction('add-displacement'), { desc: 'Adicionar deslocamento até a próxima viagem', icon: Icons.Route, origin: editOrigin, enabled: isTripFocused, section: SEC_ACOES })

  useShortcut('delete', () => {
    if (!canEditGantt || !mergedPlottedData) return

    // Build list of segment references: prefer active selection, fall back to focusedSegId
    type SegKind = 'trip' | 'deadrun' | 'break'
    type SegRef  = { id: string; kind: SegKind }
    let segRefs: SegRef[] = []
    if (selection) {
      const segs = selection.type === 'trip' ? [selection.segment] : selection.segments
      segRefs = segs.map(s => ({ id: s.id, kind: s.kind === 'deadhead' ? 'deadrun' : s.kind === 'break' ? 'break' : 'trip' }))
    } else if (focusedSegId) {
      const kind: SegKind = focusedSegId.endsWith(':dr') ? 'deadrun' : focusedSegId.endsWith(':bk') ? 'break' : 'trip'
      segRefs = [{ id: focusedSegId, kind }]
    }
    if (segRefs.length === 0) return

    const tripIds:    string[] = []
    const tempIds:    string[] = []
    const deadrunIds: string[] = []
    const breakIds:   string[] = []

    for (const { id, kind } of segRefs) {
      if (kind === 'deadrun') {
        deadrunIds.push(id.replace(/:dr$/, ''))
      } else if (kind === 'break') {
        breakIds.push(id.replace(/:bk$/, ''))
      } else {
        for (const block of mergedPlottedData.blocks) {
          const bt = block.blockTrips.find(bt => bt.id === id)
          if (bt) {
            const isTemp = pendingAdds.some(a => a._kind === 'trip' && a._tempId === bt.id)
            if (isTemp) tempIds.push(bt.id)
            else        tripIds.push(bt.trip.id)
            break
          }
        }
      }
    }

    // Trips being deleted take their attached interval (if any) along with them —
    // positional link, no FK, see docs/proposal/vehicle-plan-block-intervals.md §7.1.
    if (tripIds.length > 0) {
      for (const block of mergedPlottedData.blocks) {
        for (const bkId of findAnchoredBreakIds(block, tripIds)) {
          if (!breakIds.includes(bkId)) breakIds.push(bkId)
        }
      }
    }

    // Compute next focus before applying state
    let nextFocusId: string | null = null
    if (focusedSegId) {
      const deletedSegIds  = new Set(segRefs.map(r => r.id))
      const newTripDels    = new Set([...pendingDeletes,         ...tripIds])
      const newDrDels      = new Set([...pendingDeadrunDeletes,  ...deadrunIds])
      const newBkDels      = new Set([...pendingIntervalDeletes, ...breakIds])
      for (const t of tempIds) deletedSegIds.add(t)  // pending-add blockTrip IDs

      let foundBlock: typeof mergedPlottedData.blocks[0] | null = null
      let focusedDep = 0
      for (const block of mergedPlottedData.blocks) {
        const bt = block.blockTrips.find(bt => bt.id === focusedSegId)
        if (bt) { foundBlock = block; focusedDep = bt.trip.departureMinutes; break }
        const dr = block.blockDeadruns.find(dr => `${dr.id}:dr` === focusedSegId)
        if (dr) { foundBlock = block; focusedDep = dr.departureMinutes; break }
        const bi = block.blockIntervals.find(bi => `${bi.id}:bk` === focusedSegId)
        if (bi) { foundBlock = block; focusedDep = bi.departureMinutes; break }
      }

      if (foundBlock) {
        const remaining = [
          ...foundBlock.blockTrips
            .filter(bt => !deletedSegIds.has(bt.id) && !newTripDels.has(bt.trip.id))
            .map(bt => ({ id: bt.id, dep: bt.trip.departureMinutes })),
          ...foundBlock.blockDeadruns
            .filter(dr => !deletedSegIds.has(`${dr.id}:dr`) && !newDrDels.has(dr.id))
            .map(dr => ({ id: `${dr.id}:dr`, dep: dr.departureMinutes })),
          ...foundBlock.blockIntervals
            .filter(bi => !deletedSegIds.has(`${bi.id}:bk`) && !newBkDels.has(bi.id))
            .map(bi => ({ id: `${bi.id}:bk`, dep: bi.departureMinutes })),
        ]

        if (remaining.length > 0) {
          nextFocusId = remaining.reduce((best, cur) =>
            Math.abs(cur.dep - focusedDep) < Math.abs(best.dep - focusedDep) ? cur : best
          ).id
        } else {
          const allOther = mergedPlottedData.blocks
            .filter(b => b !== foundBlock)
            .flatMap(b => b.blockTrips
              .filter(bt => !newTripDels.has(bt.trip.id))
              .map(bt => ({ id: bt.id, dep: bt.trip.departureMinutes }))
            )
          if (allOther.length > 0) {
            nextFocusId = allOther.reduce((best, cur) =>
              Math.abs(cur.dep - focusedDep) < Math.abs(best.dep - focusedDep) ? cur : best
            ).id
          }
        }
      }
    }

    if (tempIds.length > 0)
      setPendingAdds(prev => prev.filter(a => !tempIds.includes(a._tempId)))

    if (tripIds.length > 0) {
      setPendingDeletes(prev => new Set([...prev, ...tripIds]))
      setPendingChanges(prev => {
        const next = new Map(prev)
        for (const tid of tripIds) next.delete(tid)
        return next
      })
    }

    if (deadrunIds.length > 0) {
      setPendingDeadrunDeletes(prev => new Set([...prev, ...deadrunIds]))
      setPendingDeadrunChanges(prev => {
        const next = new Map(prev)
        for (const did of deadrunIds) next.delete(did)
        return next
      })
    }

    discardBreaks(breakIds)

    setFocusedSegId(nextFocusId)
    setSelection(null)
  }, {
    desc:    'Excluir',
    icon:    Icons.Trash2,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/page',
    enabled: editBarOpen && (!!selection || !!focusedSegId),
    preventDefault: true,
    section: SEC_EDICAO,
  })
}
