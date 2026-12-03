// The contract in force on a day, for readers that need the journey of that day (hour bank,
// roster generator, console): load all of the employee's contracts, pick one per day.

// The one whose [startDate, endDate] holds `day` (YYYY-MM-DD; latest start wins). With none
// (a day before the first contract, or after the last one ended), the latest ACTIVE one, as
// before this existed — so nobody loses a journey.
export function contractOn<T extends { startDate: Date; endDate: Date | null; status: string }>(contracts: T[], day: string): T | undefined {
  const sorted = [...contracts].sort((a, b) => b.startDate.getTime() - a.startDate.getTime())
  return sorted.find(c => iso(c.startDate) <= day && (!c.endDate || iso(c.endDate) >= day))
    ?? sorted.find(c => c.status === 'ACTIVE')
}

const iso = (d: Date) => d.toISOString().slice(0, 10)
