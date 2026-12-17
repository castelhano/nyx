import { Injectable, ServiceUnavailableException } from '@nestjs/common'

// Read access to the Cittati Power BI report through the viewer's own query endpoint
// (docs/integrations/cittati/README.md). Not a supported API: any field the report stops
// exposing fails the call with a clear error instead of loading wrong data.

export type Select = { column: string } | { measure: string }
export type Filter =
  | { column: string; op: '=' | '>=' | '<'; value: string | number | Date }
  | { column: string; in: string[] }

export type BiRow = Record<string, string | number | null>

const OPS = { '=': 0, '>=': 2, '<': 3 } as const
const PAGE = 30_000

interface Report { reportId: string; modelId: number; viewerApi: string }

@Injectable()
export class CittatiBiService {
  private report: Promise<Report> | null = null

  // one row per distinct combination of the selected columns (measures aggregate over it)
  async query(entity: string, select: Record<string, Select>, where: Filter[] = []): Promise<BiRow[]> {
    const { reportId, modelId, viewerApi } = await this.resolve()
    const names = Object.keys(select)
    const src   = { SourceRef: { Source: 'f' } }
    const body  = (restart: unknown) => ({
      version: '1.0.0',
      queries: [{
        Query: { Commands: [{ SemanticQueryDataShapeCommand: {
          Query: {
            Version: 2,
            From:    [{ Name: 'f', Entity: entity, Type: 0 }],
            Select:  names.map(n => {
              const s = select[n]
              return 'column' in s
                ? { Column:  { Expression: src, Property: s.column },  Name: n }
                : { Measure: { Expression: src, Property: s.measure }, Name: n }
            }),
            Where: where.map(f => ({ Condition: condition(src, f) })),
          },
          Binding: {
            Primary:       { Groupings: [{ Projections: names.map((_, i) => i) }] },
            DataReduction: { DataVolume: 3, Primary: { Window: { Count: PAGE, ...(restart ? { RestartTokens: restart } : {}) } } },
            Version:       1,
          },
        } }] },
        QueryId: '',
        ApplicationContext: { DatasetId: String(modelId), Sources: [{ ReportId: reportId }] },
      }],
      cancelQueries: [],
      modelId,
    })

    const rows: BiRow[] = []
    let restart: unknown = null
    do {
      const res = await this.call(`${viewerApi}/reports/${reportId}/querydata?synchronous=true`, 'POST', body(restart))
      const ds  = dataset(res)
      const page = decode(ds, names)
      // each page after the first opens with the previous page's last row
      const fresh = restart ? page.slice(1) : page
      rows.push(...fresh)
      // RT is only sent when the window didn't hold every row
      restart = ds.RT && fresh.length > 0 ? ds.RT : null
    } while (restart)
    return rows
  }

  // report and model ids, from the report path — survives Cittati republishing the report
  private resolve(): Promise<Report> {
    this.report ??= (async () => {
      const base = process.env.CITTATI_BI_URL
      const path = process.env.CITTATI_BI_REPORT_PATH
      if (!base || !path) throw new ServiceUnavailableException('Cittati BI indisponível: conexão não configurada (CITTATI_BI_*)')
      const viewerApi = `${new URL(base).origin}/powerbi/api/explore`
      const meta = await this.call(`${base}/api/v2.0/PowerBIReports(Path='${path.replace(/'/g, "''")}')`, 'GET') as { Id?: string }
      if (!meta.Id) throw new ServiceUnavailableException(`Cittati BI: relatório ${path} não encontrado`)
      const expl = await this.call(`${viewerApi}/reports/${meta.Id}/modelsAndExploration?preferReadOnlySession=true`, 'GET') as { models?: Array<{ id?: number }> }
      const modelId = expl.models?.[0]?.id
      if (!modelId) throw new ServiceUnavailableException('Cittati BI: modelo de dados do relatório não encontrado')
      return { reportId: meta.Id, modelId, viewerApi }
    })()
    // a failed resolve is retried on the next call
    this.report.catch(() => { this.report = null })
    return this.report
  }

  private async call(url: string, method: 'GET' | 'POST', body?: unknown): Promise<unknown> {
    const { CITTATI_BI_USER: user, CITTATI_BI_PASSWORD: password } = process.env
    if (!user || !password) throw new ServiceUnavailableException('Cittati BI indisponível: conexão não configurada (CITTATI_BI_*)')
    let res: Response
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body:   body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(120_000),
      })
    } catch (e) {
      throw new ServiceUnavailableException(`Cittati BI indisponível: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (!res.ok) throw new ServiceUnavailableException(`Cittati BI respondeu ${res.status} em ${new URL(url).pathname}`)
    return res.json()
  }
}

function condition(src: object, f: Filter): object {
  const left = { Column: { Expression: src, Property: f.column } }
  if ('in' in f) return { In: { Expressions: [left], Values: f.in.map(v => [{ Literal: { Value: literal(v) } }]) } }
  return { Comparison: { ComparisonKind: OPS[f.op], Left: left, Right: { Literal: { Value: literal(f.value) } } } }
}

// typed literals: integer 17L, text '...', datetime'YYYY-MM-DDT00:00:00'
function literal(v: string | number | Date): string {
  if (typeof v === 'number') return `${v}L`
  if (v instanceof Date) return `datetime'${v.toISOString().slice(0, 19)}'`
  return `'${v.replace(/'/g, "''")}'`
}

interface Dsr {
  PH?:        Array<{ DM0?: DsrRow[] }>
  ValueDicts?: Record<string, unknown[]>
  RT?:        unknown
  IC?:        boolean
}
interface DsrRow { S?: Array<{ DN?: string }>; C?: unknown[]; R?: number; 'Ø'?: number }

function dataset(res: unknown): Dsr {
  const r   = res as { results?: Array<{ result?: { data?: { dsr?: { DS?: Dsr[]; DataShapes?: Array<Record<string, unknown>> } } } }> }
  const dsr = r.results?.[0]?.result?.data?.dsr
  const err = dsr?.DataShapes?.[0]?.['odata.error'] as { message?: { value?: string } } | undefined
  if (err) throw new ServiceUnavailableException(`Cittati BI recusou a consulta: ${err.message?.value ?? 'erro sem mensagem'}`)
  const ds = dsr?.DS?.[0]
  if (!ds) throw new ServiceUnavailableException('Cittati BI: resposta sem dados (formato inesperado)')
  return ds
}

// Power BI's compressed rows: R flags values repeated from the previous row, Ø nulls; both are
// left out of C. Text columns send an index into their value dictionary (DN).
function decode(ds: Dsr, names: string[]): BiRow[] {
  const rows: BiRow[] = []
  const dn: Record<number, string | undefined> = {}
  let prev: Array<string | number | null> = names.map(() => null)
  for (const r of ds.PH?.[0]?.DM0 ?? []) {
    if (r.S) {
      if (r.S.length !== names.length) throw new ServiceUnavailableException('Cittati BI: colunas da resposta não batem com a consulta')
      r.S.forEach((s, i) => { dn[i] = s.DN })
    }
    const vals = (r.C ?? [])[Symbol.iterator]()
    const out  = names.map((_, i) => {
      if ((r.R ?? 0) >> i & 1)   return prev[i]
      if ((r['Ø'] ?? 0) >> i & 1) return null
      let v = vals.next().value as string | number | null
      const dict = dn[i]
      if (dict && typeof v === 'number') v = (ds.ValueDicts?.[dict]?.[v] ?? null) as string | null
      return v
    })
    prev = out
    rows.push(Object.fromEntries(names.map((n, i) => [n, out[i]])))
  }
  return rows
}
