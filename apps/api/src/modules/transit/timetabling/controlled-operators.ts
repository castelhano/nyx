// Companies of a shared line that are planned together but run by others (ScopeOperator.isControlled
// = false). Their vehicles are on the plan and the OSO; the solvers, the crew plans and the plan's
// own figures leave them out.

// `db`: PrismaService or a transaction client
export async function uncontrolledBranchIds(db: any, vehiclePlanId: string): Promise<string[]> {
  const rows: { branchId: string }[] = await db.scopeOperator.findMany({
    where:  { isControlled: false, scope: { vehiclePlans: { some: { id: vehiclePlanId } } } },
    select: { branchId: true },
  })
  return rows.map(r => r.branchId)
}

// VehicleBlock filter: every vehicle but the uncontrolled companies' — the ones without a company
// stay (a plain notIn would drop them: SQL null)
export function controlledBlocks(uncontrolled: string[]) {
  return uncontrolled.length ? { OR: [{ branchId: null }, { branchId: { notIn: uncontrolled } }] } : {}
}

export const isUncontrolled = (uncontrolled: string[], block: { branchId: string | null }) =>
  !!block.branchId && uncontrolled.includes(block.branchId)
