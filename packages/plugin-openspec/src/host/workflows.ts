import type { Context } from '@deepseek-ai/cordis'

/** The official OpenSpec workflow skills the panel hands off to. */
export const OFFICIAL_WORKFLOWS = {
  explore: 'openspec-explore',
  propose: 'openspec-propose',
  applyChange: 'openspec-apply-change',
} as const

export type OfficialWorkflowName = keyof typeof OFFICIAL_WORKFLOWS
export type OfficialWorkflowState = 'available' | 'missing' | 'overridden' | 'unknown'

export interface OfficialWorkflowObservation {
  readonly state: OfficialWorkflowState
  readonly skill: string
  readonly source?: string
  readonly provider?: string
}

export interface WorkflowAvailability {
  readonly complete: boolean
  readonly workflows: Readonly<Record<OfficialWorkflowName, OfficialWorkflowObservation>>
}

interface SkillSummaryLike {
  readonly name: string
  readonly source: string
  readonly provider: string
}

interface SkillRegistryLike {
  snapshot(options: {
    readonly cwd: string
  }): Promise<{ readonly skills: readonly SkillSummaryLike[]; readonly complete: boolean }>
  get?(
    name: string,
    options: { readonly cwd: string },
  ): Promise<{ readonly metadata?: Readonly<Record<string, unknown>> } | undefined>
}

function isOfficial(summary: SkillSummaryLike): boolean {
  if (summary.source === 'bundled' || summary.source === 'runtime') return true
  return summary.provider.toLowerCase().includes('openspec')
}

/**
 * Observe the effective official workflow skills without installing or changing
 * anything. Local winners keep their precedence; a local skill is reported as an
 * override when its provider does not identify itself as OpenSpec-managed.
 */
export async function observeWorkflowAvailability(
  ctx: Context,
  workspace: string,
): Promise<WorkflowAvailability> {
  const registry = ctx.get('skills') as SkillRegistryLike | undefined
  const unknown = (name: OfficialWorkflowName): OfficialWorkflowObservation => ({
    state: 'unknown',
    skill: OFFICIAL_WORKFLOWS[name],
  })
  if (registry === undefined || typeof registry.snapshot !== 'function') {
    return {
      complete: false,
      workflows: {
        explore: unknown('explore'),
        propose: unknown('propose'),
        applyChange: unknown('applyChange'),
      },
    }
  }
  try {
    const snapshot = await registry.snapshot({ cwd: workspace })
    const byName = new Map(snapshot.skills.map((summary) => [summary.name, summary]))
    const observe = async (name: OfficialWorkflowName): Promise<OfficialWorkflowObservation> => {
      const skill = OFFICIAL_WORKFLOWS[name]
      const summary = byName.get(skill)
      if (summary === undefined) return { state: 'missing', skill }
      let metadata: Readonly<Record<string, unknown>> | undefined
      if (typeof registry.get === 'function') {
        try {
          metadata = (await registry.get(skill, { cwd: workspace }))?.metadata
        } catch {
          // Fall back to the catalog source and provider.
        }
      }
      const author =
        typeof metadata?.author === 'string' ? metadata.author.toLowerCase() : undefined
      return {
        state: author === 'openspec' || isOfficial(summary) ? 'available' : 'overridden',
        skill,
        source: summary.source,
        provider: summary.provider,
      }
    }
    const [explore, propose, applyChange] = await Promise.all([
      observe('explore'),
      observe('propose'),
      observe('applyChange'),
    ])
    return {
      complete: snapshot.complete,
      workflows: { explore, propose, applyChange },
    }
  } catch {
    return {
      complete: false,
      workflows: {
        explore: unknown('explore'),
        propose: unknown('propose'),
        applyChange: unknown('applyChange'),
      },
    }
  }
}
