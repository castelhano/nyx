'use client'

import { useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { Icons } from '@/lib/icons'
import { AutoList } from '@/core/AutoList'
import { AutoBreadcrumb } from '@/core/AutoBreadcrumb'
import { ImportModal } from '@/core/ImportModal'
import { useTopbarActions, type TopbarMenuItem } from '@/components/layout/topbar-actions-context'
import { useShortcut } from '@/lib/keywatch'
import { apiFetch } from '@/lib/auth'
import { downloadCsv } from '@/lib/csv'
import type { ResourceMetadata } from '@nyx/types'


// Renderiza a lista padrão de um recurso. Componente separado para isolar hooks
// e permitir que [resource]/page.tsx delegue para SettingsPanel sem conflito.
// `importMenu` (extra items in Importar's dropdown, which becomes a split button) and `children`
// (rendered below the list, e.g. their modals): a static route that only adds actions to a
// resource's list (app/transit/crew-member/page.tsx).
export function ResourceListContent({ domain, resource, meta, filters, contextQuery, importMenu = [], importMenuKey = '', children }: {
  domain:         string
  resource:       string
  meta:           ResourceMetadata | undefined
  filters:        Record<string, string>
  contextQuery:   string
  importMenu?:    TopbarMenuItem[]
  // changes when importMenu does (the topbar's dependency)
  importMenuKey?: string
  children?:      ReactNode
}) {
  const router  = useRouter()
  const newPath = `/${domain}/${resource}/new${contextQuery}`
  // the resource's own import, plus its children's (e.g. a brand's list also imports models)
  const [importing, setImporting] = useState<{ domain: string; resource: string } | null>(null)
  const canImport      = !!meta?.import && meta.permissions?.update !== false
  const childImports   = (meta?.children ?? []).filter(c => c.importable && !c.privatePermissions)
  const childImportKey = childImports.map(c => c.resource).join(',')
  const menu: TopbarMenuItem[] = [
    ...childImports.map(c => ({
      label:   `Importar ${c.label}`,
      icon:    Icons.Upload,
      onClick: () => setImporting({ domain: c.domain ?? domain, resource: c.resource }),
    })),
    ...importMenu,
  ]

  const bc       = meta?.breadcrumb?.[meta.breadcrumb.length - 1]
  const parentId = bc ? filters[bc.contextField] : undefined
  const backPath = bc && parentId
    ? `/${bc.domain ?? domain}/${bc.resource}/${parentId}`
    : `/${domain}`

  async function handleDownloadCsv() {
    if (!meta) return
    const params = new URLSearchParams({ page: '1', pageSize: '9999' })
    const res = await apiFetch(`/${domain}/${resource}?${params}`)
    if (!res.ok) return
    const { data } = await res.json()
    downloadCsv(data, meta.fields, meta.labelPlural)
  }

  useTopbarActions([
    ...(meta?.permissions?.create !== false ? [{ label: 'Novo', icon: Icons.Plus, onClick: () => router.push(newPath), primary: true }] : []),
    ...(canImport || menu.length ? [{
      label:    'Importar',
      icon:     Icons.Upload,
      onClick:  () => setImporting({ domain, resource }),
      variant:  'ghost' as const,
      primary:  false,
      ...(menu.length ? { menu, menuOnly: !canImport } : {}),
    }] : []),
    ...(meta?.allowCsv ? [{ label: 'CSV', icon: Icons.Download, onClick: handleDownloadCsv, variant: 'ghost' as const, primary: false }] : []),
  ], [meta?.allowCsv, meta?.permissions?.create, newPath, canImport, childImportKey, importMenuKey])

  useShortcut('alt+n', () => { if (meta?.permissions?.create !== false) router.push(newPath) }, {
    desc:   'Novo registro',
    icon:   Icons.Plus,
    origin: 'apps/web/src/core/ResourceList',
  })

  useShortcut('alt+v', () => router.push(backPath), {
    desc:   'Voltar',
    icon:   Icons.ArrowLeft,
    origin: 'apps/web/src/core/ResourceList',
  })

  useShortcut('alt+d', () => handleDownloadCsv(), {
    desc:   'Baixar dados em CSV',
    icon:   Icons.Download,
    origin: 'apps/web/src/core/ResourceList',
  })

  return (
    <div className="p-6 space-y-4">
      <AutoBreadcrumb domain={domain} resource={resource} contextParams={filters} />
      <h1 className="text-xl font-semibold">{meta?.labelPlural ?? resource}</h1>
      <AutoList
        domain={domain}
        resource={resource}
        filters={Object.keys(filters).length ? filters : undefined}
        onEdit={(id) => router.push(`/${domain}/${resource}/${id}${contextQuery}`)}
      />
      {importing && (
        <ImportModal domain={importing.domain} resource={importing.resource} onClose={() => setImporting(null)} />
      )}
      {children}
    </div>
  )
}
