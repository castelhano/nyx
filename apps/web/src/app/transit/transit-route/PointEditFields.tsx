'use client'

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { apiPatch } from './api'
import type { RouteLocality } from './types'

interface Props {
  rl:            RouteLocality
  isOrigin:      boolean
  isDestination: boolean
}

// Inline edit surface for a stop's own editable fields, shown inside the point's
// popup/modal (map & régua views alike) — a waypoint (no localityId) has nothing
// here to edit. "Ponto de controle" (includeInOso) is hidden on the origin (marking
// it would duplicate the always-present departure column — see
// oso-layout.resolver.ts's buildColumns) and on the destination (that one's CHEGADA
// toggle lives in CreateRouteModal instead, so a single place owns it).
export function PointEditFields({ rl, isOrigin, isDestination }: Props) {
  const queryClient = useQueryClient()
  const [allowsCrewChange, setAllowsCrewChange] = useState(rl.allowsCrewChange)
  const [allowsMealBreak,  setAllowsMealBreak]  = useState(rl.allowsMealBreak)
  const [allowsVehicleStand, setAllowsVehicleStand] = useState(rl.allowsVehicleStand)
  const [allowsLineChange, setAllowsLineChange] = useState(rl.allowsLineChange)
  const [includeInOso,     setIncludeInOso]     = useState(rl.includeInOso)
  const [saving, setSaving] = useState(false)

  if (rl.localityId == null) return null

  const showControlPoint = !isOrigin && !isDestination
  const dirty = allowsCrewChange !== rl.allowsCrewChange || allowsMealBreak !== rl.allowsMealBreak
    || allowsVehicleStand !== rl.allowsVehicleStand
    || (isDestination && allowsLineChange !== rl.allowsLineChange)
    || (showControlPoint && includeInOso !== rl.includeInOso)

  async function handleSave() {
    setSaving(true)
    try {
      const body: Record<string, unknown> = { allowsCrewChange, allowsMealBreak, allowsVehicleStand }
      if (showControlPoint) body.includeInOso = includeInOso
      if (isDestination) body.allowsLineChange = allowsLineChange
      await apiPatch(`/transit/route-locality/${rl.id}`, body)
      await queryClient.invalidateQueries({ queryKey: ['transit', 'trajectory', rl.routeId] })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="pt-2 mt-2 border-t border-border space-y-1.5">
      <label className="flex items-center gap-2 text-xs cursor-pointer">
        <input
          type="checkbox"
          className="h-3.5 w-3.5 rounded-sm border-input"
          checked={allowsCrewChange}
          onChange={(e) => setAllowsCrewChange(e.target.checked)}
        />
        Troca de motorista
      </label>
      <label className="flex items-center gap-2 text-xs cursor-pointer" title="O condutor pode fazer a refeição aqui e, onde o carro pode parar, deixá-lo no ponto — sem isso, paradas a partir do mínimo do intervalo padrão recolhem à garagem">
        <input
          type="checkbox"
          className="h-3.5 w-3.5 rounded-sm border-input"
          checked={allowsMealBreak}
          onChange={(e) => setAllowsMealBreak(e.target.checked)}
        />
        Refeição / deixar carro
      </label>
      <label className="flex items-center gap-2 text-xs cursor-pointer" title="O carro pode esperar aqui com o condutor, ao chegar por este sentido — sem isso, esperas acima da máxima fora de ponto de parada recolhem à garagem">
        <input
          type="checkbox"
          className="h-3.5 w-3.5 rounded-sm border-input"
          checked={allowsVehicleStand}
          onChange={(e) => setAllowsVehicleStand(e.target.checked)}
        />
        Permite parada (carro)
      </label>
      {isDestination && (
        <label className="flex items-center gap-2 text-xs cursor-pointer" title="O carro que chega por este sentido pode seguir como outra linha — desligado onde o passageiro continua a bordo para a volta. Só o otimizador de veículos respeita: a troca manual continua permitida">
          <input
            type="checkbox"
            className="h-3.5 w-3.5 rounded-sm border-input"
            checked={allowsLineChange}
            onChange={(e) => setAllowsLineChange(e.target.checked)}
          />
          Troca de linha (carro)
        </label>
      )}
      {showControlPoint && (
        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            className="h-3.5 w-3.5 rounded-sm border-input"
            checked={includeInOso}
            onChange={(e) => setIncludeInOso(e.target.checked)}
          />
          Ponto de controle
        </label>
      )}
      <Button type="button" size="sm" onClick={handleSave} disabled={!dirty || saving} className="w-full mt-1">
        {saving ? 'Salvando…' : 'Salvar'}
      </Button>
    </div>
  )
}
