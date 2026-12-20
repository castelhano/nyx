'use client'

import { Icons } from '@/lib/icons'
import { vehicleBlockIssueText } from '@nyx/schemas'
import type { LayoutRow } from '../engine/layout/layout.types'
import { uncontrolledOperatorOf, type GanttBlock, type UncontrolledOperator } from '../views/vehicles.view'

interface Props {
  rows:              LayoutRow[]
  scrollY:           number
  height:            number
  focusedRowId?:     string | null
  onInfoClick?:      (row: LayoutRow) => void
  // Pin toggle (docs/proposal/plan_vehicle_plan_block_filter_v1.md §2) — only
  // rendered while the block filter bar is open, otherwise it has no function
  // and is just visual noise.
  showPinToggle?:    boolean
  pinnedBlockIds?:   Set<string>
  onTogglePin?:      (blockId: string) => void
  // their vehicles get the company's tag
  uncontrolledOperators?: UncontrolledOperator[]
}

function fmtMinutes(m: number): string {
  const h = Math.floor(m / 60)
  const r = m % 60
  return r > 0 ? `${h}h${String(r).padStart(2, '0')}` : `${h}h`
}

export function RowList({ rows, scrollY, height, focusedRowId, onInfoClick, showPinToggle, pinnedBlockIds, onTogglePin, uncontrolledOperators }: Props) {
  return (
    <div
      className="overflow-hidden select-none shrink-0"
      style={{ height, width: 160 }}
    >
      <div style={{ position: 'relative', transform: `translateY(-${scrollY}px)`, height: rows.length > 0 ? rows[rows.length - 1].y + rows[rows.length - 1].height : 0 }}>
        {rows.map((row) => {
          const block   = row.data as GanttBlock
          const summary = block?.summary ?? null
          const trips   = block?.blockTrips?.length ?? 0
          const locked  = block?.constraints?.locked === true
          const issues  = block?.issues ?? []
          const other   = block ? uncontrolledOperatorOf(block, uncontrolledOperators) : null

          return (
            <div
              key={row.id}
              className={[
                'absolute left-0 right-0 flex items-center px-2 border-b border-border/40',
                other ? 'bg-slate-500/10 dark:bg-slate-400/[0.12]' : '',
                row.id === focusedRowId ? 'bg-primary/10 dark:bg-primary/15 shadow-[inset_3px_0_0_var(--color-primary)]' : '',
              ].join(' ')}
              style={{ top: row.y, height: row.height }}
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1 min-w-0">
                  <span className="text-xs font-medium text-foreground truncate">{row.label}</span>
                  {other && (
                    <span
                      className="shrink-0 max-w-[3.5rem] truncate px-1 rounded-sm border border-slate-400/60 text-[9px] leading-[14px] font-semibold text-slate-600 dark:text-slate-300"
                      title={`${other.name}: empresa não controlada. Fora do solver, da escala e dos totais do plano.`}
                    >
                      {other.abbr}
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-muted-foreground mt-0.5 truncate">
                  {trips}v{summary ? ` · ${fmtMinutes(summary.totalMinutes)}` : ''}
                </div>
              </div>

              {/* icon column: pin, info, lock — side by side */}
              <div className="flex flex-row items-center gap-0.5 shrink-0 ml-1">
                {onTogglePin && (() => {
                  // a pinned block shows its eye even with the filter bar closed — it may be on
                  // the board only because of the pin (off the selected lines)
                  const pinned = pinnedBlockIds?.has(block.id) ?? false
                  if (!showPinToggle && !pinned) return null
                  return (
                    <button
                      onClick={() => onTogglePin(block.id)}
                      title={pinned ? 'Desafixar bloco (some se não atender ao filtro ou às linhas selecionadas)' : 'Fixar bloco (sempre visível, mesmo filtrado)'}
                      className={[
                        'p-1 rounded',
                        pinned ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
                      ].join(' ')}
                    >
                      {pinned ? <Icons.Eye className="w-3.5 h-3.5" /> : <Icons.EyeOff className="w-3.5 h-3.5" />}
                    </button>
                  )
                })()}
                {onInfoClick && (
                  <button
                    onClick={() => onInfoClick(row)}
                    className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-accent-foreground"
                  >
                    <Icons.Info className="w-3.5 h-3.5" />
                  </button>
                )}
                {issues.length > 0 && (
                  <span
                    className="p-1 text-amber-600 dark:text-amber-400"
                    title={`Lançamento a revisar:\n${issues.map(vehicleBlockIssueText).join('\n')}`}
                  >
                    <Icons.AlertTriangle className="w-3.5 h-3.5" />
                  </span>
                )}
                {locked && (
                  <span className="p-1 text-amber-500">
                    <Icons.Lock className="w-3.5 h-3.5" />
                  </span>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
