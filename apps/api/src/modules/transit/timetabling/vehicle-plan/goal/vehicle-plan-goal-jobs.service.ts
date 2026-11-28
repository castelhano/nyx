import { BadRequestException, Injectable, Logger } from '@nestjs/common'
import { Observable, Subject } from 'rxjs'
import { VehiclePlanGoalService, type GoalGenerationEvent } from './vehicle-plan-goal.service'

interface GoalJob {
  planId: string
  events: GoalGenerationEvent[]
  live$:  Subject<GoalGenerationEvent>
  ended:  boolean
}

// a finished job stays this long for a stream that (re)connects late
const KEEP_FINISHED_MS = 10 * 60_000

// "Gerar tabelas" as a job (docs/architecture/transit/goal-planning.md, Progress): the generation runs in the
// background and its progress goes out over SSE — the roster generator's start + stream pattern.
// In memory: one API instance, a job lost on restart.
@Injectable()
export class VehiclePlanGoalJobsService {
  private readonly logger = new Logger(VehiclePlanGoalJobsService.name)
  private readonly jobs   = new Map<string, GoalJob>()

  constructor(private readonly goals: VehiclePlanGoalService) {}

  async start(planId: string, jobId: string, body: unknown, userId: string | undefined): Promise<void> {
    if (!jobId) throw new BadRequestException('jobId obrigatório')
    if (this.jobs.has(jobId)) throw new BadRequestException('jobId já usado')
    if ([...this.jobs.values()].some(j => j.planId === planId && !j.ended)) {
      throw new BadRequestException('Já há uma geração em andamento neste plano')
    }
    await this.goals.checkGenerate(planId, body)

    const job: GoalJob = { planId, events: [], live$: new Subject(), ended: false }
    this.jobs.set(jobId, job)
    const emit = (event: GoalGenerationEvent) => {
      job.events.push(event)
      job.live$.next(event)
    }
    void this.goals.generate(planId, body, userId, emit)
      .then(result => emit({ type: 'done', result }))
      .catch((err: unknown) => {
        this.logger.warn(`Goal generation ${jobId} failed: ${err instanceof Error ? err.message : String(err)}`)
        emit({ type: 'error', message: errorMessage(err) })
      })
      .finally(() => {
        job.ended = true
        job.live$.complete()
        setTimeout(() => this.jobs.delete(jobId), KEEP_FINISHED_MS).unref()
      })
  }

  // what happened so far, then what comes next
  stream(jobId: string): Observable<{ data: string }> {
    const job = this.jobs.get(jobId)
    if (!job) return new Observable(s => s.complete())
    const out = (event: GoalGenerationEvent) => ({ data: JSON.stringify(event) })
    return new Observable(subscriber => {
      for (const event of job.events) subscriber.next(out(event))
      if (job.ended) { subscriber.complete(); return }
      const sub = job.live$.subscribe({
        next:     event => subscriber.next(out(event)),
        complete: () => subscriber.complete(),
      })
      return () => sub.unsubscribe()
    })
  }
}

// a Nest HTTP exception carries the user-facing text in its response
function errorMessage(err: unknown): string {
  const response = (err as { getResponse?: () => unknown }).getResponse?.()
  const message  = (response as { message?: string | string[] } | undefined)?.message
  if (Array.isArray(message)) return message.join('; ')
  if (typeof message === 'string') return message
  return 'Erro ao gerar as tabelas'
}
