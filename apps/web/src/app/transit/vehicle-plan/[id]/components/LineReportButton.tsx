'use client'

import { useState } from 'react'
import { apiFetch } from '@/lib/auth'
import { useToast } from '@/lib/toast-context'
import { extractError } from '@/lib/utils'
import { Icons } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'

interface Props {
  planId: string
  lineId: string
  // a draft, with the line running in the plan in force
  canCompare:         boolean
  // the report reads the saved plan: unsaved edits would be left out of it
  hasPendingChanges?: boolean
}

export function LineReportButton({ planId, lineId, canCompare, hasPendingChanges }: Props) {
  const { toast } = useToast()
  const [compare, setCompare] = useState(true)
  const [busy, setBusy]       = useState(false)

  async function download() {
    setBusy(true)
    try {
      const res = await apiFetch(`/transit/vehicle-plan/${planId}/lines/${lineId}/report${canCompare && compare ? '?compare=1' : ''}`)
      if (!res.ok) throw new Error(extractError(await res.json().catch(() => ({}))))
      const name = /filename="(.+?)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'plano.pdf'
      const url  = URL.createObjectURL(await res.blob())
      Object.assign(document.createElement('a'), { href: url, download: name }).click()
      URL.revokeObjectURL(url)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Falha ao gerar o PDF')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ml-auto flex items-center gap-3">
      {hasPendingChanges ? (
        <span className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
          <Icons.Info className="w-3 h-3" />
          Salve ou descarte as edições para gerar o PDF
        </span>
      ) : canCompare && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
          <Switch checked={compare} onToggle={() => setCompare(v => !v)} disabled={busy} />
          Incluir comparativo
        </label>
      )}
      <Button size="sm" variant="outline" disabled={busy || hasPendingChanges} onClick={() => void download()}>
        {busy ? <Icons.Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icons.FileText className="w-3.5 h-3.5" />}
        {busy ? 'Gerando…' : 'PDF'}
      </Button>
    </div>
  )
}
