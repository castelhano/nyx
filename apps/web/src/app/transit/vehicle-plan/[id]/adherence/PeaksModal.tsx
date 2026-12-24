'use client'

// The adherence's peak windows for one day type — kept in this browser (adherencePeaksKey), not on the
// server: only the adherence uses them.

import { useEffect, useState } from 'react'
import { hourToLabel, ADHERENCE_PEAK_HOURS } from '@nyx/schemas'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { Icons } from '@/lib/icons'
import { useShortcutContext } from '@/lib/keywatch'

type Peak = [number, number]

const HALF_HOURS = Array.from({ length: 49 }, (_, i) => i / 2)

export const adherencePeaksKey = (dayTypeCode: string) => `nyx:adherence-peaks:${dayTypeCode}`

/** The peaks stored for the day type, else the default. */
export function storedPeaks(dayTypeCode: string): Peak[] {
  try {
    const raw = JSON.parse(localStorage.getItem(adherencePeaksKey(dayTypeCode)) ?? 'null')
    if (Array.isArray(raw) && raw.every(p => Array.isArray(p) && p.length === 2 && p[0] < p[1])) return raw as Peak[]
  } catch { /* a broken entry falls back to the default */ }
  return ADHERENCE_PEAK_HOURS
}

/** "5-8,15-19" — the API's peaks parameter. */
export const peaksParam = (peaks: Peak[]) => peaks.map(([a, b]) => `${a}-${b}`).join(',')

const overlaps = (peaks: Peak[]) => {
  const sorted = [...peaks].sort((x, y) => x[0] - y[0])
  return sorted.some((p, i) => i > 0 && p[0] < sorted[i - 1][1])
}

interface Props {
  dayTypeName: string
  peaks:       Peak[]
  // null: back to the default
  onApply:     (peaks: Peak[] | null) => void
  onClose:     () => void
}

export function PeaksModal({ dayTypeName, peaks, onApply, onClose }: Props) {
  const [draft, setDraft] = useState<Peak[]>(peaks)
  useShortcutContext('adherence_peaks_md')

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  const set = (i: number, side: 0 | 1, value: number) =>
    setDraft(prev => prev.map((p, k) => (k === i ? (side === 0 ? [value, p[1]] : [p[0], value]) : p)))
  const invalid = draft.some(([a, b]) => b <= a) || overlaps(draft)

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!invalid) onApply([...draft].sort((x, y) => x[0] - y[0]))
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <form onSubmit={handleSubmit} className="relative z-10 bg-card border border-border rounded-lg shadow-xl w-full max-w-md mx-4 p-6 space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold">Picos — {dayTypeName}</h2>
          <p className="text-xs text-muted-foreground">
            Nos picos a oferta necessária usa a ocupação de pico da intensidade. Vale para todos os planos deste tipo de
            dia, neste navegador.
          </p>
        </div>

        <div className="space-y-2">
          {draft.length === 0 && <p className="text-sm text-muted-foreground">Sem pico: o dia todo usa a ocupação de fora do pico.</p>}
          {draft.map(([a, b], i) => (
            <div key={i} className="flex items-center gap-2">
              <Select size="sm" value={String(a)} onChange={e => set(i, 0, Number(e.target.value))} aria-label="Início do pico">
                {HALF_HOURS.slice(0, -1).map(h => <option key={h} value={h}>{hourToLabel(h)}</option>)}
              </Select>
              <span className="text-muted-foreground">–</span>
              <Select size="sm" value={String(b)} onChange={e => set(i, 1, Number(e.target.value))} aria-label="Fim do pico">
                {HALF_HOURS.slice(1).map(h => <option key={h} value={h}>{hourToLabel(h)}</option>)}
              </Select>
              <button
                type="button" onClick={() => setDraft(prev => prev.filter((_, k) => k !== i))}
                className="p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-accent" aria-label="Remover pico"
              >
                <Icons.Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
          <button
            type="button" onClick={() => setDraft(prev => [...prev, [12, 14]])}
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <Icons.Plus className="w-4 h-4" /> Adicionar pico
          </button>
          {invalid && <p className="text-xs text-destructive">Cada pico termina depois de começar, e os picos não se sobrepõem.</p>}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <Button type="button" variant="ghost" size="sm" onClick={() => onApply(null)}>
            <Icons.RotateCcw className="w-3.5 h-3.5" /> Padrão ({ADHERENCE_PEAK_HOURS.map(([x, y]) => `${hourToLabel(x)}–${hourToLabel(y)}`).join(', ')})
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="cancel" size="sm" tabIndex={-1} onClick={onClose}>Cancelar</Button>
            <Button type="submit" size="sm" disabled={invalid}>Aplicar</Button>
          </div>
        </div>
      </form>
    </div>
  )
}
