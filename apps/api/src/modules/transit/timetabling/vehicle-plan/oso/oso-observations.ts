import type { OsoAssembled } from './oso-assembler'
import type { TripMarkingFontStyle, TripMarkingBgColor } from '@nyx/schemas'

// Layer 5 of the OSO export pipeline (docs/proposal/plan_oso_export_v1.md) — the
// "Observações estruturadas" layer the original doc described but never built. Builds the
// OBSERVAÇÃO cell's lines from every marking actually present in the exported recorte
// (manual TransitTrip.markings + the inferred DISPLACEMENT constant, both carried on
// OsoTripEvent/OsoDeadrunEvent by the assembler) — condition and dedupe by exact legendText
// string (docs/proposal/plan_trip_markings_v1.md, regra 9): no shared id to key off, so two
// labels typed with different spacing/capitalization produce two lines.
//
// Each line also carries the style of its first occurrence, so the renderer can draw a small
// "LEG" swatch next to the text (same font/fill as the marked cells) instead of coloring the
// whole sentence — see oso-workbook.renderer.ts's obsLine/obsSlots.

export interface OsoObservationLine {
  legendText: string
  // a variant's line code, with the same swatch as its trips on the grid (OsoTripEvent.variantRank)
  variant?:   number
  fontStyle?: TripMarkingFontStyle
  bgColor?:   TripMarkingBgColor
}

export interface OsoObservations {
  lines: OsoObservationLine[]
}

export function computeOsoObservations(assembled: OsoAssembled): OsoObservations {
  const seen  = new Set<string>()
  const lines: OsoObservationLine[] = []

  const variantOf = new Map<string, number>()
  for (const e of assembled.carros.flatMap(c => c.events)) {
    if (e.kind === 'trip' && e.childLineCode !== undefined && e.variantRank !== undefined) variantOf.set(e.childLineCode, e.variantRank)
  }
  for (const member of assembled.family) {
    const variant = variantOf.get(member.code)
    // the sheet's own legends print in uppercase; a user's marking keeps the text as typed
    if (variant !== undefined) lines.push({ legendText: `${member.code} - ${member.name}`.toUpperCase(), variant })
  }

  for (const carro of assembled.carros) {
    for (const e of carro.events) {
      if (e.kind !== 'trip' && e.kind !== 'deadrun') continue
      for (const marking of e.markings ?? []) {
        if (seen.has(marking.legendText)) continue
        seen.add(marking.legendText)
        lines.push({ legendText: marking.legendText, fontStyle: marking.fontStyle, bgColor: marking.bgColor })
      }
    }
  }

  return { lines }
}
