import { describe, expect, it } from 'vitest'
import { buildOperationBands, type BandTrip } from './line-bands'

// real Saturday schedules, one string per car: direction, departure-arrival in minutes
const SCHEDULES = {
  '308': [
    'O348-420 I423-497 O500-572 I575-649 O652-724 I727-801 O804-876 I879-947 O950-1022 I1025-1097 O1100-1172 I1175-1247 O1250-1322 I1325-1385',
    'I348-421 O424-496 I499-573 O576-648 I651-725 O728-800 I803-897 O900-972 I975-1047 O1050-1122 I1125-1197 O1200-1272 I1275-1347 O1350-1410',
    'I386-459 O462-534 I537-611 O614-686 I689-763 O766-838 I841-922 O925-997 I1000-1077',
    'O386-458 I461-535 O538-610 I613-680',
    'O367-439 I442-516 O519-591 I594-671',
  ],
  '308B': [
    'O300-340 O377-416 O443-482 O509-548 O575-614 O641-676 I681-720 I747-786 I813-852 I880-918 I945-984 I1011-1050 I1077-1116',
    'O328-368 O405-444 O482-521 O550-589 O620-659 O686-721 I726-766 I792-831 I858-897 I924-963 I990-1029 I1056-1095',
  ],
  '309': [
    'O300-360 I363-413 O424-484 I487-537 O548-608 I609-666 O676-736 I737-794 O801-856 I858-911 O921-976 I978-1031',
    'O331-391 I394-444 O455-515 I518-568 O580-640 I641-698 O708-768 I769-826 O831-886 I888-941 O951-1006 I1007-1060 O1109-1164 I1165-1224 O1279-1334 I1335-1386',
    'O362-422 I425-475 O486-546 I549-606 O612-672 I673-730 O740-795 I797-850 O861-916 I918-971',
    'O393-453 I456-506 O517-577 I580-637 O644-704 I705-762 O771-826 I828-881 O891-946 I948-1001 O1016-1071 I1072-1125',
  ],
}

function tripsOf(cars: string[]): BandTrip[] {
  return cars.flatMap((car, i) => car.split(' ').map(trip => {
    const [departureMinutes, arrivalMinutes] = trip.slice(1).split('-').map(Number)
    return { carId: String(i), direction: trip[0] === 'O' ? 'OUTBOUND' : 'INBOUND', departureMinutes, arrivalMinutes }
  }))
}

const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
// from–to, fleet, idas, voltas, cycle, interval
const read = (cars: string[]) => buildOperationBands(tripsOf(cars))
  .map(b => [`${clock(b.from)}-${clock(b.to)}`, b.fleet, b.outbound, b.inbound, b.cycleMinutes, b.intervalMinutes])

describe('buildOperationBands', () => {
  it('joins small variations and splits when the interval really changes', () => {
    expect(read(SCHEDULES['309'])).toEqual([
      ['05:00-15:51', 4, 22, 22, 124, 31],
      ['16:56-16:56', 2, 1, 1, 109, 65],
      ['18:29-18:29', 1, 1, 1, 115, 93],
      ['21:19-21:19', 1, 1, 1, 107, 170],
    ])
  })

  it('keeps cars running bunched in one band, split when the fleet changes', () => {
    expect(read(SCHEDULES['308'])).toEqual([
      ['05:48-10:52', 5, 11, 13, 152, 30],
      ['12:08-17:30', 3, 7, 7, 155, 57],
      ['18:20-22:30', 2, 4, 3, 150, 75],
    ])
  })

  it('reads each direction on its own when cars return empty', () => {
    expect(read(SCHEDULES['308B'])).toEqual([
      ['05:00-11:26', 2, 12, 0, 65, 35],
      ['11:21-17:57', 2, 0, 13, 66, 33],
    ])
  })

  it('keeps a meal break inside the band', () => {
    const departures = [300, 346, 392, 458, 504, 550]
    const bands = read([departures.map(d => `O${d}-${d + 20} I${d + 23}-${d + 43}`).join(' ')])
    expect(bands).toEqual([['05:00-09:10', 1, 6, 6, 50, 50]])
  })

  it('has no interval on a single trip, and no bands without trips', () => {
    expect(read(['O300-340'])).toEqual([['05:00-05:00', 1, 1, 0, 40, null]])
    expect(buildOperationBands([])).toEqual([])
  })
})
