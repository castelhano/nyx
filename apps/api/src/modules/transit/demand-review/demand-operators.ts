// The operators the demand review reads, with their id in each source. Prodata: TRANSPORTPROVIDERS.TP_ID
// (docs/integrations/prodata/schema/domains.md); Cittati: nomeEmpresa in FT_ViagensBI.
export interface DemandOperator {
  key:            string
  label:          string
  prodataId:      number
  cittatiCompany: string
  // only these lines are reviewed and written: a company that isn't ours, on a line we share
  lines?:         string[]
}

export const DEMAND_OPERATORS: DemandOperator[] = [
  { key: 'RAPIDO', label: 'Rápido Cuiabá', prodataId: 22, cittatiCompany: 'Rápido Cuiabá Transporte Urbano' },
  { key: 'VPAR',   label: 'Vpar',          prodataId: 23, cittatiCompany: 'VPAR Transportes e Serviços SPE' },
  { key: 'INTEGRACAO', label: 'Integração', prodataId: 19, cittatiCompany: 'Integração Transporte', lines: ['409'] },
]

export function demandOperator(key: string): DemandOperator | undefined {
  return DEMAND_OPERATORS.find(o => o.key === key)
}
