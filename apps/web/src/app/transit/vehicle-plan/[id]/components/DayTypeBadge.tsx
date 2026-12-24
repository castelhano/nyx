import { Badge } from '@/components/ui/badge'

// A day type's badge, tinted with its own color (DayType.color) — the default badge when it has none
export function DayTypeBadge({ name, color }: { name: string; color: string | null }) {
  if (!color) return <Badge label={name.toUpperCase()} />
  return (
    <span
      className="inline-flex items-center justify-center rounded-sm px-2 py-0.5 text-xs font-medium"
      style={{ background: `${color}26`, color }}
    >
      {name.toUpperCase()}
    </span>
  )
}
