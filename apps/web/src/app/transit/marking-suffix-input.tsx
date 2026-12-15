import { TRIP_MARKING_SUFFIX_MAX } from '@nyx/schemas'
import { cn } from '@/lib/utils'

// A marking's suffix (TripMarking.suffix) — what can't go in it is dropped as it's typed
export function MarkingSuffixInput({ value, onChange, className }: {
  value: string | undefined; onChange: (suffix: string | undefined) => void; className?: string
}) {
  return (
    <input
      value={value ?? ''}
      onChange={e => onChange(e.target.value.replace(/[^0-9A-Za-z_]/g, '').slice(0, TRIP_MARKING_SUFFIX_MAX) || undefined)}
      placeholder="Sufixo"
      aria-label="Sufixo"
      title="Código da variação de trajeto no Globus (SUFIXO) — até 8 letras, números ou _"
      className={cn('w-22 border border-input rounded-sm text-xs font-mono bg-input-bg px-2 py-1 focus:outline-none focus:ring-1 focus:ring-ring', className)}
    />
  )
}
