'use client'

import { useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { Icons } from '@/lib/icons'
import { ResourceListContent } from '@/core/ResourceList'
import { usePageGuard } from '@/core/usePageGuard'
import { CrewSyncModal } from './CrewSyncModal'

const DOMAIN   = 'transit'
const RESOURCE = 'crew-member'

// The generic crew list plus "Sincronizar" (compare with an external register — Globus — and apply
// what the user confirms). The detail page stays the generic one.
export default function CrewMemberListPage() {
  const searchParams = useSearchParams()
  const queryClient  = useQueryClient()
  const { guardNode, meta } = usePageGuard(DOMAIN, RESOURCE)
  const [syncing, setSyncing] = useState(false)

  if (guardNode) return guardNode

  const filters: Record<string, string> = {}
  for (const [key, value] of searchParams.entries()) {
    if (!key.startsWith('_')) filters[key] = value
  }
  const contextQuery = Object.keys(filters).length ? `?${new URLSearchParams(filters)}` : ''
  const canSync = meta?.permissions?.update !== false

  return (
    <ResourceListContent
      domain={DOMAIN}
      resource={RESOURCE}
      meta={meta}
      filters={filters}
      contextQuery={contextQuery}
      extraActions={canSync ? [{ label: 'Sincronizar', icon: Icons.RefreshCw, onClick: () => setSyncing(true), variant: 'ghost' as const, primary: false }] : []}
      extraKey={String(canSync)}
    >
      {syncing && (
        <CrewSyncModal
          onClose={() => setSyncing(false)}
          onApplied={() => {
            void queryClient.invalidateQueries({ queryKey: [DOMAIN, RESOURCE] })
            void queryClient.invalidateQueries({ queryKey: ['hr', 'employee'] })
          }}
        />
      )}
    </ResourceListContent>
  )
}
