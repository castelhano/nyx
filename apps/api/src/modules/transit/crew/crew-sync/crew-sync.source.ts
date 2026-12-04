import type { ContractType } from '@prisma/client'

// One person as a crew source sees it, already in nyx's formats (crew-sync.normalize). The
// comparison (crew-sync.diff) knows nothing else about the source.
export interface SourceCrewRecord {
  code:              string
  // the nyx branch (Branch.name) the source's company maps to
  branchName:        string
  taxId:             string | null
  fullName:          string
  dateOfBirth:       string | null
  gender:            'MALE' | 'FEMALE' | null
  status:            'ACTIVE' | 'ON_LEAVE' | 'TERMINATED'
  hireDate:          string
  terminationDate:   string | null
  terminationReason: string | null
  // the open leave (ON_LEAVE)
  leave:             { start: string; expectedReturn: string | null; reason: string } | null
  // the function as the source names it, since when, and its nyx job title (null: not crew)
  functionLabel:     string
  functionSince:     string | null
  jobTitleName:      string | null
  contract:          { type: ContractType | null; salary: number | null; weeklyHours: number | null }
  // nyx CrewShift.code
  shiftCode:         string | null
}

export interface CrewSource {
  key:         string
  label:       string
  // the nyx branches (Branch.name) it covers
  branchNames: string[]
  fetch(branchNames: string[]): Promise<SourceCrewRecord[]>
}

// Nest token for the registered sources (CrewSource[])
export const CREW_SOURCES = Symbol('CREW_SOURCES')
