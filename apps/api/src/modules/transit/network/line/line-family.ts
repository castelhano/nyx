import type { Prisma } from '@prisma/client'
import type { PrismaService } from '../../../../prisma/prisma.service'

// A line's family for the crew rules — access, preferred and priority lines (CrewMemberLine): a
// child line (TransitLine.parentLineId) counts as its parent, and only parents are listed to choose
// from. The trips keep their own line everywhere else (labels, vehicle types).
export async function lineFamilyRoot(db: PrismaService | Prisma.TransactionClient, lineIds: Iterable<string>): Promise<(lineId: string) => string> {
  const ids = [...new Set(lineIds)]
  const children = ids.length
    ? await db.transitLine.findMany({ where: { id: { in: ids }, parentLineId: { not: null } }, select: { id: true, parentLineId: true } })
    : []
  const parent = new Map(children.map(c => [c.id, c.parentLineId!]))
  return lineId => parent.get(lineId) ?? lineId
}
