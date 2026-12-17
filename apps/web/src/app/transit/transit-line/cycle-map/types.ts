export type Direction = 'OUTBOUND' | 'INBOUND' | 'CIRCULAR'

export interface RawTrip {
  date:          string
  // `date` normalized to YYYY-MM-DD ('' when unparseable) — what the day filter matches
  day:           string
  lineCode:      string
  direction:     Direction
  departureHour: number
  departureTime: string
  cycleMinutes:  number
  vehicle:       string
  driver:        string
  edited:        boolean
}

export interface DotCluster {
  minutes:    number
  count:      number
  trips:      RawTrip[]
  isOutlier:  boolean
  isDisabled: boolean
  hasEdited:  boolean
}

export interface CsvData {
  lines:      string[]
  byLine:     Map<string, Map<Direction, RawTrip[]>>
  // line code (zero-stripped) → the code as the CSV spelled it ("31" → "031")
  rawCodes:   Map<string, string>
  // distinct trip days (YYYY-MM-DD), ascending
  days:       string[]
  // trips the source had but the review leaves out, by reason (shown on the page)
  discarded?: Array<{ label: string; count: number }>
}

export interface DotClickInfo {
  cluster:    DotCluster
  hour:       number
  clusterIdx: number
  canvasX:    number
  canvasY:    number
}

// a window's cycle label on the canvas, clicked
export interface PillClickInfo {
  from:       number
  to:         number
  minutes:    number          // what will be saved (the typed value when overridden)
  calculated: number
  saved:      number | null   // the line's current cycle over the same hours
  overridden: boolean
  canvasX:    number
  canvasY:    number
}

export interface MarqueeItem {
  hour:    number
  idx:     number
  cluster: DotCluster
}

export interface MarqueeSelection {
  items: MarqueeItem[]
  x:     number
  y:     number
}

export interface CycleEngineState {
  width:  number
  height: number
}
