import { z } from 'zod'

// Crew sync: compares an external staff register (Globus) with nyx's crew and applies what the user
// confirms. Rules: docs/integrations/globus/employee-sync.md

export const CREW_SYNC_SCOPES = ['NEW', 'STATUS', 'SHIFT'] as const
export type CrewSyncScope = typeof CREW_SYNC_SCOPES[number]
export const CREW_SYNC_SCOPE_LABEL: Record<CrewSyncScope, string> = { NEW: 'Novos', STATUS: 'Status', SHIFT: 'Turno' }

export const CREW_SYNC_GROUPS = ['DECISION', 'NEW', 'TERMINATED', 'LEFT', 'LEAVE', 'RETURN', 'REACTIVATE', 'SHIFT', 'NOT_FOUND'] as const
export type CrewSyncGroup = typeof CREW_SYNC_GROUPS[number]
export const CREW_SYNC_GROUP_LABEL: Record<CrewSyncGroup, string> = {
  DECISION:   'Decisão',
  NEW:        'Novos',
  TERMINATED: 'Desligados',
  LEFT:       'Saíram do quadro',
  LEAVE:      'Afastados',
  RETURN:     'Retornos',
  REACTIVATE: 'Reativação',
  SHIFT:      'Turno',
  NOT_FOUND:  'Não encontrados',
}
// the scope that brings each group
export const CREW_SYNC_GROUP_SCOPE: Record<CrewSyncGroup, CrewSyncScope> = {
  DECISION: 'STATUS', NEW: 'NEW', TERMINATED: 'STATUS', LEFT: 'STATUS', LEAVE: 'STATUS', RETURN: 'STATUS',
  REACTIVATE: 'STATUS', SHIFT: 'SHIFT', NOT_FOUND: 'STATUS',
}

// what an item does to the crew board (active crew members by shift) when applied
export interface CrewSyncEffect {
  active?: boolean
  shift?:  string | null
}

// DECISION items: keep nyx as it is, or apply the source's state
export type CrewSyncChoiceKey = 'keep' | 'apply'
export interface CrewSyncChoice {
  key:    CrewSyncChoiceKey
  label:  string
  effect: CrewSyncEffect
}

export interface CrewSyncItem {
  // `<code>:<group>` — stable between preview and apply
  id:        string
  group:     CrewSyncGroup
  code:      string
  name:      string
  branchId:  string
  // as shown: nyx today → what the source says
  current:   string | null
  proposed:  string | null
  // context: leave reason and expected return, termination date and reason, hire date…
  note:      string | null
  // why it can't be applied (no mapping, possible rehire…); null = applicable
  blocked:   string | null
  // selected by default (DECISION items are always confirmed, through `choice`)
  checked:   boolean
  effect:    CrewSyncEffect
  choices?:  CrewSyncChoice[]
  choice?:   CrewSyncChoiceKey
  // what the item was computed from — apply refuses it if the data changed since the preview
  signature: string
}

export interface CrewSyncBranch {
  id:        string
  name:      string
  // default "a partir de" for shift changes: the later of today and the day after the last roster
  shiftFrom: string
}

export interface CrewSyncPreview {
  source:      string
  sourceLabel: string
  fetchedAt:   string
  branches:    CrewSyncBranch[]
  // shift codes, in board order
  shifts:      string[]
  // every crew member before the sync, by code: what the board counts
  members:     Record<string, { active: boolean; shift: string | null }>
  items:       CrewSyncItem[]
}

export interface CrewSyncSourceInfo {
  key:      string
  label:    string
  // the branches the source covers that the user can reach
  branches: { id: string; name: string }[]
  // it can export its current crew board ("Quadro atual")
  hasBoard: boolean
}

export interface CrewSyncResult {
  applied: { id: string; code: string; name: string; text: string }[]
  // changed since the preview: not applied
  changed: { id: string; code: string; name: string }[]
  failed:  { id: string; code: string; name: string; error: string }[]
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export const crewSyncBoardSchema = z.object({
  source:    z.string().min(1),
  branchIds: z.array(z.uuid()).min(1),
})
export type CrewSyncBoardDto = z.infer<typeof crewSyncBoardSchema>

export const crewSyncPreviewSchema = crewSyncBoardSchema.extend({
  scopes: z.array(z.enum(CREW_SYNC_SCOPES)).min(1),
})
export type CrewSyncPreviewDto = z.infer<typeof crewSyncPreviewSchema>

export const crewSyncApplySchema = crewSyncPreviewSchema.extend({
  // per branch id
  shiftFrom: z.record(z.string(), day),
  items:     z.array(z.object({
    id:        z.string(),
    signature: z.string(),
    choice:    z.enum(['keep', 'apply']).optional(),
  })).min(1),
})
export type CrewSyncApplyDto = z.infer<typeof crewSyncApplySchema>
