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

// the same companies, named — what the Gantt tags their vehicles with
export async function uncontrolledOperators(db: any, vehiclePlanId: string): Promise<{ branchId: string; abbr: string; name: string }[]> {
  const rows: { branchId: string; abbr: string; branch: { name: string } }[] = await db.scopeOperator.findMany({
    where:  { isControlled: false, scope: { vehiclePlans: { some: { id: vehiclePlanId } } } },
    select: { branchId: true, abbr: true, branch: { select: { name: true } } },
  })
  return rows.map(r => ({ branchId: r.branchId, abbr: r.abbr, name: r.branch.name }))
}

// VehicleBlock filter: every vehicle but the uncontrolled companies' — the ones without a company
// stay (a plain notIn would drop them: SQL null)
export function controlledBlocks(uncontrolled: string[]) {
  return uncontrolled.length ? { OR: [{ branchId: null }, { branchId: { notIn: uncontrolled } }] } : {}
}

export const isUncontrolled = (uncontrolled: string[], block: { branchId: string | null }) =>
  !!block.branchId && uncontrolled.includes(block.branchId)
