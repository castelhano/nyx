'use client'

import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Icons } from '@/lib/icons'
import { apiFetch } from '@/lib/auth'
import { extractError } from '@/lib/utils'
import { useToast } from '@/lib/toast-context'
import { useShortcutContext } from '@/lib/keywatch'
import { cn } from '@/lib/utils'

interface OsoLine {
  id:       string
  code:     string
  name:     string
  hasTrips: boolean
  // special plans (Férias, Especial): the line, or a variant printed on its sheet, runs on an
  // OSO of the plan's own day type instead of the base's
  isSpecial: boolean
  // the OSO pinned to the line in this plan — names the file when the line is exported alone
  approvalRef: string | null
}

interface LineGroup {
  id:      string
  name:    string
  lineIds: string[]
}

interface Props {
  planId:  string
  dayType: { name: string; color: string | null } | null
  onClose: () => void
}

export function ExportOsoModal({ planId, dayType, onClose }: Props) {
  useShortcutContext('export_oso_md')
  const { toast } = useToast()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [format, setFormat] = useState<'xlsx' | 'pdf'>('pdf')
  const [exporting, setExporting] = useState(false)
  const [search, setSearch] = useState('')

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const { data: lines = [], isLoading } = useQuery<OsoLine[]>({
    queryKey: ['transit', 'vehicle-plan', planId, 'oso', 'lines'],
    queryFn:  async () => {
      const res = await apiFetch(`/transit/vehicle-plan/${planId}/oso/lines`)
      if (!res.ok) throw new Error('Falha ao carregar linhas')
      return res.json()
    },
  })

  const { data: groups = [] } = useQuery<LineGroup[]>({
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
    ? lines.filter(l => terms.some(t => l.code.toLowerCase().includes(t) || l.name.toLowerCase().includes(t)))
    : lines

  // Enter adds every visible exportable line to the selection
  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return
    setSelected(prev => new Set([...prev, ...visibleLines.filter(l => l.hasTrips).map(l => l.id)]))
  }

  function toggle(id: string) {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function applyGroup(lineIds: string[]) {
    const exportable = new Set(lines.filter(l => l.hasTrips).map(l => l.id))
    setSelected(new Set(lineIds.filter(id => exportable.has(id))))
  }

  const specialLineIds = lines.filter(l => l.isSpecial && l.hasTrips).map(l => l.id)
  const specialDot     = (className?: string) => (
    <span className={cn('w-1.5 h-1.5 rounded-full bg-primary', className)} style={dayType?.color ? { background: dayType.color } : undefined} />
  )

  async function handleExport() {
    if (selected.size === 0) return
    setExporting(true)
    try {
      const res = await apiFetch(`/transit/vehicle-plan/${planId}/oso/export`, {
        method: 'POST',
        body:   JSON.stringify({ lineIds: [...selected], format }),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(extractError(json))
      }
      const blob = await res.blob()
      const url  = URL.createObjectURL(blob)
      const only = selected.size === 1 ? lines.find(l => selected.has(l.id)) : undefined
      const name = only ? (only.approvalRef ?? only.code) : 'oso'
      const a    = Object.assign(document.createElement('a'), { href: url, download: `${name}.${format}` })
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Falha ao exportar OSO')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative z-10 bg-card border border-border rounded-lg shadow-xl w-full max-w-2xl mx-4 max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <h2 className="text-base font-semibold">Exportar OSO</h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-accent-foreground">
            <Icons.X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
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
              <button onClick={() => setSelected(new Set(visibleLines.filter(l => l.hasTrips).map(l => l.id)))} className="hover:text-foreground underline">
                Todos
              </button>
              <span>·</span>
              <button onClick={() => setSelected(new Set())} className="hover:text-foreground underline">
                Nenhum
              </button>
            </div>
            <span>{selected.size} selecionada{selected.size === 1 ? '' : 's'}</span>
          </div>

          {(groups.length > 0 || specialLineIds.length > 0) && (
            <div className="flex items-center gap-2 flex-wrap">
              {specialLineIds.length > 0 && (
                <button onClick={() => applyGroup(specialLineIds)} title={`Linhas com OSO de ${dayType?.name}`} className="inline-flex items-center gap-1.5 text-xs rounded-full border border-border px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground">
                  {specialDot()}
                  {dayType?.name} ({specialLineIds.length})
                </button>
              )}
              {groups.map(g => (
                <button key={g.id} onClick={() => applyGroup(g.lineIds)} className="text-xs rounded-full border border-border px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground">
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
              {visibleLines.map(l => {
                const isSelected = selected.has(l.id)
                return (
                  <button
                    key={l.id}
                    type="button"
                    disabled={!l.hasTrips}
                    onClick={() => toggle(l.id)}
                    title={!l.hasTrips ? `${l.name} — sem viagens neste plano` : l.isSpecial ? `${l.name} — OSO de ${dayType?.name}` : l.name}
                    className={cn(
                      'relative px-2 py-1 rounded-sm border text-sm text-center truncate transition-colors cursor-pointer',
                      isSelected
                        ? 'bg-accent text-accent-foreground border-accent'
                        : 'bg-background text-muted-foreground hover:bg-muted',
                      !l.hasTrips && 'opacity-40 cursor-not-allowed hover:bg-background',
                    )}
                  >
                    {l.code}
                    {l.isSpecial && l.hasTrips && specialDot('absolute top-1 right-1')}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-6 py-4 border-t border-border">
          <div className="flex items-center rounded-sm border border-border overflow-hidden text-sm">
            {(['xlsx', 'pdf'] as const).map(f => (
              <button
                key={f}
                type="button"
                onClick={() => setFormat(f)}
                className={cn(
                  'px-3 py-1 uppercase',
                  format === f
                    ? 'bg-accent text-accent-foreground'
                    : 'bg-background text-muted-foreground hover:bg-muted',
                )}
              >
                {f}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>Cancelar</Button>
            <Button onClick={handleExport} disabled={selected.size === 0 || exporting}>
              {exporting ? 'Gerando…' : 'Exportar'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
