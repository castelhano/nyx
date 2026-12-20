'use client'

import { useState }             from 'react'
import { useRouter }            from 'next/navigation'
import { AutoList }             from '@/core/AutoList'
import { AutoBreadcrumb }       from '@/core/AutoBreadcrumb'
import { usePageGuard }         from '@/core/usePageGuard'
import { useMetadata }          from '@/core/useMetadata'
import { useTopbarActions }     from '@/components/layout/topbar-actions-context'
import { useShortcut }          from '@/lib/keywatch'
import { Icons }                from '@/lib/icons'
import { apiFetch }             from '@/lib/auth'
import { downloadCsv }          from '@/lib/csv'
import { DemandImportModal }    from './DemandImportModal'
import { FuGeipotModal }        from './FuGeipotModal'
import { ImportModal }          from '@/core/ImportModal'

export default function TransitLineListPage() {
  const router              = useRouter()
  const { guardNode, meta } = usePageGuard('transit', 'transit-line')
  const [showDemandModal, setShowDemandModal] = useState(false)
  const [importing,       setImporting]       = useState(false)
  const [showFu,          setShowFu]          = useState(false)
  // the FU reads what DOP shows: same permission
  const { data: dopMeta } = useMetadata('transit', 'dop')
  const canFu = !!dopMeta?.permissions?.read

  async function handleDownloadCsv() {
    if (!meta) return
    const params = new URLSearchParams({ page: '1', pageSize: '9999' })
    const res = await apiFetch(`/transit/transit-line?${params}`)
    if (!res.ok) return
    const { data } = await res.json()
    downloadCsv(data, meta.fields, meta.labelPlural)
  }

  useTopbarActions([
    ...(meta?.permissions?.create !== false ? [{
      label:   'Nova',
      icon:    Icons.Plus,
      onClick: () => router.push('/transit/transit-line/new'),
      primary: true,
    }] : []),
    ...(meta?.import && meta.permissions?.update !== false ? [{
      label:   'Importar',
      icon:    Icons.Upload,
      onClick: () => setImporting(true),
      variant: 'ghost' as const,
      primary: false,
    }] : []),
    {
      label:   'Revisar Demanda',
      icon:    Icons.BarChart2,
      overflow: true,
      onClick: () => router.push('/transit/transit-line/demand-review'),
      variant: 'ghost' as const,
    },
    // the outside tool's JSON files — until the demand review is in use, then it goes
    {
      label:   'Importar demanda (arquivo)',
      icon:    Icons.Upload,
      overflow: true,
      onClick: () => setShowDemandModal(true),
      variant: 'ghost' as const,
    },
    {
      label:   'Revisar Ciclos',
      icon:    Icons.RefreshCw,
      overflow: true,
      onClick: () => router.push('/transit/transit-line/cycle-map'),
      variant: 'ghost' as const,
    },
    ...(canFu || meta?.allowCsv ? [{ separator: true, overflow: true }] : []),
    ...(canFu ? [{
      label:   'Calcular FU',
      icon:    Icons.Calculator,
      overflow: true,
      onClick: () => setShowFu(true),
      variant: 'ghost' as const,
    }] : []),
    ...(meta?.allowCsv ? [{
      label:   'CSV',
      icon:    Icons.Download,
      overflow: true,
      onClick: handleDownloadCsv,
      variant: 'ghost' as const,
    }] : []),
  ], [meta?.permissions?.create, meta?.permissions?.update, meta?.allowCsv, !!meta?.import, canFu])

  useShortcut('alt+n', () => {
    if (meta?.permissions?.create !== false) router.push('/transit/transit-line/new')
  }, { desc: 'Nova linha', icon: Icons.Plus })

  useShortcut('alt+v', () => router.push('/transit'), { desc: 'Voltar', display: false })

  useShortcut('alt+d', handleDownloadCsv, {
    desc:   'Baixar dados em CSV',
    icon:   Icons.Download,
    origin: 'apps/web/src/app/transit/transit-line/page',
  })

  if (guardNode) return guardNode

  return (
    <div className="p-6 space-y-4">
      <AutoBreadcrumb domain="transit" resource="transit-line" />
      <h1 className="text-xl font-semibold">{meta?.labelPlural ?? 'Linhas'}</h1>
      <AutoList
        domain="transit"
        resource="transit-line"
        onEdit={(id) => router.push(`/transit/transit-line/${id}`)}
      />
      {showDemandModal && (
        <DemandImportModal
          onClose={() => setShowDemandModal(false)}
          onApplied={() => setShowDemandModal(false)}
        />
      )}
      {showFu && <FuGeipotModal onClose={() => setShowFu(false)} />}
      {importing && <ImportModal domain="transit" resource="transit-line" onClose={() => setImporting(false)} />}
    </div>
  )
}
