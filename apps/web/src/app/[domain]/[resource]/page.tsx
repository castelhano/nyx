'use client'

import { useSearchParams, useParams } from 'next/navigation'
import { SettingsPanel } from '@/core/SettingsPanel'
import { ResourceListContent } from '@/core/ResourceList'
import { usePageGuard } from '@/core/usePageGuard'


// Ponto de entrada. Só chama usePageGuard aqui — os demais hooks ficam nos
// componentes filhos para evitar conflito de topbar entre lista e singleton.
export default function ResourceListPage() {
  const { domain, resource } = useParams<{ domain: string; resource: string }>()
  const searchParams = useSearchParams()
  const { guardNode, meta } = usePageGuard(domain, resource)

  if (guardNode) return guardNode

  const filters: Record<string, string> = {}
  for (const [key, value] of searchParams.entries()) {
    if (!key.startsWith('_')) filters[key] = value
  }
  const contextQuery = Object.keys(filters).length
    ? `?${new URLSearchParams(filters)}`
    : ''

  if (meta?.isSingleton) {
    return <SettingsPanel domain={domain} resource={resource} />
  }

  return (
    <ResourceListContent
      domain={domain}
      resource={resource}
      meta={meta}
      filters={filters}
      contextQuery={contextQuery}
    />
  )
}
