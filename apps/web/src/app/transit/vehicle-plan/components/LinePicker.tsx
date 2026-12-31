'use client'

import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/auth'
import { cn } from '@/lib/utils'

// Search + grid of lines to pick several of, shared by the modals that export by line.

export interface PickerLine {
  id:        string
  code:      string
  name:      string
  title?:    string
  disabled?: boolean
  badge?:    ReactNode
  // lines that come along with this one: found by the search and by the groups too
  variants?: { id: string; code: string; name: string }[]
}

interface Shortcut { id: string; name: string; title?: string; icon?: ReactNode; lineIds: string[] }

interface Props {
  lines:      PickerLine[]
  isLoading:  boolean
  selected:   Set<string>
  onChange:   (selected: Set<string>) => void
  // shown before the registered line groups
  shortcuts?: Shortcut[]
}

export function LinePicker({ lines, isLoading, selected, onChange, shortcuts = [] }: Props) {
  const [search, setSearch] = useState('')

  const { data: groups = [] } = useQuery<Shortcut[]>({
    queryKey: ['transit', 'line-group', 'all'],
    queryFn:  async () => {
      const res = await apiFetch('/transit/line-group?pageSize=999')
      if (!res.ok) return []
      const json = await res.json()
      return json.data ?? json
    },
  })

  // ';' splits the search into several terms ("206;a15") — a line is visible
  // when its code or name matches any of them
  const terms        = search.toLowerCase().split(';').map(t => t.trim()).filter(Boolean)
  const visibleLines = terms.length
    ? lines.filter(l => [l, ...(l.variants ?? [])].some(({ code, name }) =>
        terms.some(t => code.toLowerCase().includes(t) || name.toLowerCase().includes(t))))
    : lines
  const pickable = visibleLines.filter(l => !l.disabled).map(l => l.id)

  // Enter adds every visible pickable line to the selection
  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') onChange(new Set([...selected, ...pickable]))
  }

  function toggle(id: string) {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onChange(next)
  }

  function applyGroup(lineIds: string[]) {
    const ids = new Set(lineIds)
    onChange(new Set(lines.filter(l => !l.disabled && [l, ...(l.variants ?? [])].some(({ id }) => ids.has(id))).map(l => l.id)))
  }

  return (
    <>
      <input
        type="text"
        value={search}
        onChange={e => setSearch(e.target.value)}
        onKeyDown={handleSearchKeyDown}
        placeholder="Buscar linha… (ex: 206;a15)"
        autoFocus
        className="w-full text-sm rounded-sm border border-input bg-input-bg px-2 py-1 focus:outline-none focus:ring-1 focus:ring-ring"
      />

      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <div className="flex items-center gap-1">
          Selecionar:
          <button type="button" onClick={() => onChange(new Set(pickable))} className="hover:text-foreground underline">
            Todos
          </button>
          <span>·</span>
          <button type="button" onClick={() => onChange(new Set())} className="hover:text-foreground underline">
            Nenhum
          </button>
        </div>
        <span>{selected.size} selecionada{selected.size === 1 ? '' : 's'}</span>
      </div>

      {(groups.length > 0 || shortcuts.length > 0) && (
        <div className="flex items-center gap-2 flex-wrap">
          {[...shortcuts, ...groups].map(g => (
            <button key={g.id} type="button" onClick={() => applyGroup(g.lineIds)} title={g.title} className="inline-flex items-center gap-1.5 text-xs rounded-full border border-border px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground">
              {g.icon}
              {g.name}
            </button>
          ))}
        </div>
      )}

      {isLoading ? (
        <div className="text-sm text-muted-foreground py-6 text-center">Carregando…</div>
      ) : visibleLines.length === 0 ? (
        <div className="text-sm text-muted-foreground py-6 text-center">Nenhuma linha encontrada</div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(5rem,1fr))] gap-2">
          {visibleLines.map(l => (
            <button
              key={l.id}
              type="button"
              disabled={l.disabled}
              onClick={() => toggle(l.id)}
              title={l.title ?? l.name}
              className={cn(
                'relative px-2 py-1 rounded-sm border text-sm text-center truncate transition-colors cursor-pointer',
                selected.has(l.id)
                  ? 'bg-accent text-accent-foreground border-accent'
                  : 'bg-background text-muted-foreground hover:bg-muted',
                l.disabled && 'opacity-40 cursor-not-allowed hover:bg-background',
              )}
            >
              {l.code}
              {l.badge}
            </button>
          ))}
        </div>
      )}
    </>
  )
}
