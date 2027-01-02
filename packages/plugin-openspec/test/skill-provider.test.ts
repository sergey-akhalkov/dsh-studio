import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { loadExploreContextGuidance } from '../src/host/explore-guidance.ts'
import { formatReviewerRouting, REVIEWER_IDS } from '../src/host/reviewers.ts'
import { OPENSPEC_SKILL_NAMES, OpenSpecSkills, registerOpenSpecSkills } from '../src/host/skills.ts'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const guidancePath = join(packageDir, 'assets', 'guidance', 'delivery-guidance.md')
const guidance = readFileSync(guidancePath, 'utf8')
const archiveGuidancePath = join(packageDir, 'assets', 'guidance', 'archive-guidance.md')
const archiveGuidance = readFileSync(archiveGuidancePath, 'utf8')
const exploreGuidancePath = join(packageDir, 'assets', 'guidance', 'explore-context.md')
const exploreGuidance = readFileSync(exploreGuidancePath, 'utf8')
const updateGuidancePath = join(packageDir, 'assets', 'guidance', 'update-polish.md')
const updateGuidance = readFileSync(updateGuidancePath, 'utf8')
const guidanceSkills = new Set([
  'openspec-apply-change',
  'openspec-propose',
  'openspec-update-change',
])
const exploreSkill = 'openspec-explore'
const archiveSkill = 'openspec-archive-change'
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempCache(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-openspec-skills-'))
  tempDirs.push(dir)
  return dir
}

function selection(version = '2.4.2') {
  return {
    executable: join(tempCache(), 'openspec.exe'),
    version,
    source: 'managed' as const,
    generation: 1,
  }
}

type Runner = NonNullable<ConstructorParameters<typeof OpenSpecSkills>[0]['runner']>

function writeMockSkills(cwd: string, version: string): void {
  for (const name of OPENSPEC_SKILL_NAMES) {
    const directory = join(cwd, '.agents', 'skills', name)
    mkdirSync(directory, { recursive: true })
    writeFileSync(
      join(directory, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name} description for ${version}\n---\n\nBody for ${name} at ${version}.\n`,
    )
  }
  mkdirSync(join(cwd, 'openspec'), { recursive: true })
  writeFileSync(join(cwd, 'openspec', 'config.yaml'), 'schema: spec-driven\n')
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function makeRunner(
  calls: Array<{ args: readonly string[]; cwd?: string; env?: NodeJS.ProcessEnv }>,
  options: { fail?: () => boolean; version?: () => string } = {},
): Runner {
  return async (_executable, args, processOptions) => {
    calls.push({ args, cwd: processOptions.cwd, env: processOptions.env })
    if (options.fail?.() === true) {
      return {
        exitCode: 1,
        stdout: Buffer.from(''),
        stderr: Buffer.from('failed'),
        timedOut: false,
        overflowed: false,
      }
    }
    const cwd = processOptions.cwd
    if (cwd === undefined) throw new Error('missing cwd')
    const version = options.version?.() ?? '2.4.2'
    writeMockSkills(cwd, version)
    return {
      exitCode: 0,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      timedOut: false,
      overflowed: false,
    }
  }
}

interface CandidateShape {
  name: string
  description: string
  provider: string
  source: string
  rank: number
  resourceBase?: { kind: string; path: string }
  locator?: unknown
}

interface DefinitionShape {
  name: string
  description: string
  content: string
}

interface SectionShape {
  name: string
  order: number
  text: string
}

describe('openspec plugin skills', () => {
  it('registers the provider and change-delegation section only when services exist', () => {
    const cacheDir = tempCache()
    const runtime = {
      status: () => ({ cacheDir }),
      config: { cacheDir },
    } as never
    const providers: Array<() => unknown> = []
    const sections: SectionShape[] = []
    const ctx = {
      skills: {
        registerProvider(create: () => unknown) {
          providers.push(create)
        },
      },
      systemPrompt: {
        section(section: SectionShape) {
          sections.push(section)
        },
      },
      get: () => undefined,
    } as never
    const handle = registerOpenSpecSkills(ctx, runtime, () => {})
    expect(providers).toHaveLength(1)
    expect(sections).toHaveLength(1)
    expect(sections[0]).toMatchObject({ name: 'dsh-studio:change-delegation', order: 130 })
    expect(sections[0]?.text).toContain(
      'OpenSpec change work follows the packaged delivery guidance',
    )
    handle.dispose()

    const hiddenSections: SectionShape[] = []
    const hiddenCtx = {
      skills: { registerProvider() {} },
      systemPrompt: {
        section(section: SectionShape) {
          hiddenSections.push(section)
        },
      },
      get: () => undefined,
    } as never
    registerOpenSpecSkills(hiddenCtx, runtime, () => {}, { alwaysOn: false }).dispose()
    expect(hiddenSections).toHaveLength(0)
  })

  it('resolves optional services through ctx.get when direct access requires injection', () => {
    const cacheDir = tempCache()
    const runtime = {
      status: () => ({ cacheDir }),
      config: { cacheDir },
    } as never
    const providers: Array<() => unknown> = []
    const sections: SectionShape[] = []
    const services: Record<string, unknown> = {
      skills: {
        registerProvider(create: () => unknown) {
          providers.push(create)
        },
      },
      systemPrompt: {
        section(section: SectionShape) {
          sections.push(section)
        },
      },
    }
    const ctx = {
      get(name: string) {
        return services[name]
      },
    }
    Object.defineProperty(ctx, 'skills', {
      get() {
        throw new Error('cannot get property "skills" without inject')
      },
    })
    Object.defineProperty(ctx, 'systemPrompt', {
      get() {
        throw new Error('cannot get property "systemPrompt" without inject')
      },
    })
    registerOpenSpecSkills(ctx as never, runtime, () => {}).dispose()
    expect(providers).toHaveLength(1)
    expect(sections).toHaveLength(1)
  })

  it('materializes the six official skills from the selected managed CLI', async () => {
    const cacheDir = tempCache()
    const calls: Array<{ args: readonly string[]; cwd?: string; env?: NodeJS.ProcessEnv }> = []
    const logs: string[] = []
    const skills = new OpenSpecSkills({
      cacheDir,
      log: (message) => logs.push(message),
      runner: makeRunner(calls),
    })
    const provider = skills.provider()
    expect(await provider.list({} as never)).toEqual([])
    await skills.sync(selection('2.4.2'))
    const candidates = (await provider.list({} as never)) as unknown as CandidateShape[]
    expect(candidates.map((candidate) => candidate.name)).toEqual([...OPENSPEC_SKILL_NAMES])
    for (const candidate of candidates) {
      expect(candidate).toMatchObject({
        provider: 'dsh-studio-openspec',
        source: 'bundled',
        rank: 600,
        resourceBase: { kind: 'directory' },
      })
      expect(candidate.resourceBase?.path.replaceAll('\\', '/')).toContain('skill-cache')
      expect(String(candidate.locator).replaceAll('\\', '/')).toMatch(
        /skill-cache\/2\.4\.2\/\.agents\/skills\/openspec-[a-z-]+\/SKILL\.md$/,
      )
    }
    expect(calls).toHaveLength(1)
    expect(calls[0]?.args).toEqual([
      'init',
      '--tools',
      'dsh',
      '--scope',
      'project',
      '--no-animation',
      '--no-copilot-cloud',
    ])
    expect(calls[0]?.env).toMatchObject({ OPENSPEC_TELEMETRY: '0' })
    expect(calls[0]?.env?.HOME).not.toBe(process.env.HOME ?? process.env.USERPROFILE)
    expect(logs).toEqual([])
    expect(existsSync(join(cacheDir, 'skill-cache', '2.4.2', '.agents', 'skills'))).toBe(true)
  })

  it('appends guidance only to the task-skills and explore handoff only to explore', async () => {
    const cacheDir = tempCache()
    const deliveredExploreGuidance = loadExploreContextGuidance()
    const calls: Array<{ args: readonly string[]; cwd?: string; env?: NodeJS.ProcessEnv }> = []
    const skills = new OpenSpecSkills({
      cacheDir,
      log: () => {},
      runner: makeRunner(calls),
    })
    await skills.sync(selection('2.4.2'))
    const provider = skills.provider()
    const candidates = (await provider.list({} as never)) as unknown as CandidateShape[]
    for (const candidate of candidates) {
      const definition = (await provider.get(candidate as never, {})) as DefinitionShape
      expect(definition.name).toBe(candidate.name)
      expect(definition.content.startsWith('---')).toBe(false)
      expect(definition.content).toContain(`managed OpenSpec 2.4.2 CLI`)
      expect(definition.content).toContain('openspec init --tools none')
      if (guidanceSkills.has(candidate.name)) {
        expect(definition.content).toContain('## OpenSpec delivery guidance (dsh-studio)')
        expect(definition.content).toContain(guidance.trim())
        expect(
          definition.content.indexOf('## OpenSpec delivery guidance (dsh-studio)'),
        ).toBeLessThan(definition.content.indexOf('DeepSeek Harness adapter:'))
      } else {
        expect(definition.content).not.toContain('## OpenSpec delivery guidance (dsh-studio)')
      }
      if (candidate.name === exploreSkill) {
        expect(definition.content).toContain('## DSH Explore collaboration')
        expect(definition.content).toContain(exploreGuidance.trim())
        expect(definition.content).toContain(deliveredExploreGuidance)
        expect(definition.content).toContain('Design diff theme asset: `')
        expect(definition.content.indexOf('Design diff theme asset:')).toBeLessThan(
          definition.content.indexOf('DeepSeek Harness adapter:'),
        )
        expect(definition.content.indexOf('## DSH Explore collaboration')).toBeLessThan(
          definition.content.indexOf('DeepSeek Harness adapter:'),
        )
      } else {
        expect(definition.content).not.toContain('## DSH Explore collaboration')
        expect(definition.content).not.toContain('Design diff theme asset:')
      }
      if (candidate.name === archiveSkill) {
        expect(definition.content).toContain('## OpenSpec archive completion guidance (dsh-studio)')
        expect(definition.content).toContain(archiveGuidance.trim())
        expect(
          definition.content.indexOf('## OpenSpec archive completion guidance (dsh-studio)'),
        ).toBeGreaterThan(definition.content.indexOf('Body for openspec-archive-change'))
        expect(
          definition.content.indexOf('## OpenSpec archive completion guidance (dsh-studio)'),
        ).toBeLessThan(definition.content.indexOf('DeepSeek Harness adapter:'))
        expect(definition.content).not.toContain('## OpenSpec delivery guidance (dsh-studio)')
      } else {
        expect(definition.content).not.toContain(
          '## OpenSpec archive completion guidance (dsh-studio)',
        )
      }
    }
  })

  it('loads generated reviewer routing after static guidance and before the adapter note', async () => {
    const skills = new OpenSpecSkills({
      cacheDir: tempCache(),
      log: () => {},
      runner: makeRunner([]),
    })
    await skills.sync(selection('2.4.2'))
    const provider = skills.provider()
    const candidates = (await provider.list({} as never)) as unknown as CandidateShape[]
    const propose = (await provider.get(
      candidates.find((candidate) => candidate.name === 'openspec-propose') as never,
      {},
    )) as DefinitionShape
    const heading = '## OpenSpec delivery guidance (dsh-studio)'
    const routing = '### Reviewer routing (dsh-studio)'
    expect(propose.content.indexOf(heading)).toBeGreaterThan(-1)
    expect(propose.content.indexOf(routing)).toBeGreaterThan(propose.content.indexOf(heading))
    expect(propose.content.indexOf('DeepSeek Harness adapter:')).toBeGreaterThan(
      propose.content.indexOf(routing),
    )
    expect(propose.content).toContain(
      '- **Spec review**: preferred Codex (`subagent_codex`); fallback order: Codex (`subagent_codex`), Claude (`subagent_claude_code`), Subagent (`subagent`).',
    )
    expect(propose.content).toContain(
      '- **Lane review**: preferred Codex (`subagent_codex`); fallback order: Codex (`subagent_codex`), Claude (`subagent_claude_code`), Subagent (`subagent`).',
    )
    expect(propose.content).toContain(
      '- **Integration review**: preferred Codex (`subagent_codex`); fallback order: Codex (`subagent_codex`), Claude (`subagent_claude_code`), Subagent (`subagent`).',
    )
    expect(propose.content).toContain(
      'Host registration alone does not prove a tool is callable in this session.',
    )
    expect(propose.content).toContain(
      'If no reviewer tool is callable, report the review as not completed',
    )
    expect(propose.content).toContain('never self-review or write PASS for an incomplete review')
    expect(propose.content).toContain('including findings, keeps the same reviewer')
    expect(propose.content).toContain(
      'preferred reviewer, the actual reviewer and the reason in the result and review record',
    )
    expect(propose.content).toContain(
      'including Claude, Subagent, a fallback and a repeated round, replace credentials, tokens, keys and secret values',
    )
    expect(propose.content.replace(/\s+/gu, ' ')).toContain(
      'Before any Codex call and before every reviewer call, including Claude, Subagent, a fallback and a repeated round, replace credentials, tokens, keys and secret values with synthetic markers and name the redacted categories without exposing values.',
    )
    for (const excluded of ['openspec-explore', 'openspec-archive-change']) {
      const definition = (await provider.get(
        candidates.find((candidate) => candidate.name === excluded) as never,
        {},
      )) as DefinitionShape
      expect(definition.content).not.toContain(routing)
    }
  })

  it('uses a changed reviewer preference on the next load without rewriting the old body', async () => {
    let preferences: unknown = { spec: 'codex', lane: 'codex', integration: 'codex' }
    const skills = new OpenSpecSkills({
      cacheDir: tempCache(),
      log: () => {},
      runner: makeRunner([]),
      reviewers: () => preferences,
    })
    await skills.sync(selection('2.4.2'))
    const provider = skills.provider()
    const candidate = ((await provider.list({} as never)) as unknown as CandidateShape[]).find(
      (entry) => entry.name === 'openspec-apply-change',
    )
    const first = (await provider.get(candidate as never, {})) as DefinitionShape
    expect(first.content).toContain('preferred Codex (`subagent_codex`)')
    expect(first.content).not.toContain('preferred Claude (`subagent_claude_code`)')

    preferences = { spec: 'codex', lane: 'codex', integration: 'claude' }
    const second = (await provider.get(candidate as never, {})) as DefinitionShape
    expect(second.content).toContain(
      '**Integration review**: preferred Claude (`subagent_claude_code`)',
    )
    expect(second.content).toContain(
      'Claude (`subagent_claude_code`), Codex (`subagent_codex`), Subagent (`subagent`)',
    )
    expect(second.content).toContain('**Spec review**: preferred Codex (`subagent_codex`)')
    expect(first.content).toContain('**Integration review**: preferred Codex (`subagent_codex`)')
  })

  it('appends update polish guidance only to update-change after routing and before the adapter note', async () => {
    const skills = new OpenSpecSkills({
      cacheDir: tempCache(),
      log: () => {},
      runner: makeRunner([]),
    })
    await skills.sync(selection('2.4.2'))
    const provider = skills.provider()
    const candidates = (await provider.list({} as never)) as unknown as CandidateShape[]
    for (const candidate of candidates) {
      const definition = (await provider.get(candidate as never, {})) as DefinitionShape
      if (candidate.name === 'openspec-update-change') {
        const upstream = definition.content.indexOf('Body for openspec-update-change at 2.4.2.')
        const delivery = definition.content.indexOf('## OpenSpec delivery guidance (dsh-studio)')
        const routing = definition.content.indexOf('### Reviewer routing (dsh-studio)')
        const polish = definition.content.indexOf('## OpenSpec update polish (dsh-studio)')
        const adapter = definition.content.indexOf('DeepSeek Harness adapter:')
        expect(upstream).toBeGreaterThan(-1)
        expect(delivery).toBeGreaterThan(upstream)
        expect(routing).toBeGreaterThan(delivery)
        expect(polish).toBeGreaterThan(routing)
        expect(adapter).toBeGreaterThan(polish)
        expect(definition.content).toContain(updateGuidance.trim())
      } else {
        expect(definition.content).not.toContain('## OpenSpec update polish (dsh-studio)')
      }
    }
  })

  it('keeps every generated routing block within 2,048 UTF-8 bytes', () => {
    for (const spec of REVIEWER_IDS) {
      for (const lane of REVIEWER_IDS) {
        for (const integration of REVIEWER_IDS) {
          expect(
            Buffer.byteLength(formatReviewerRouting({ spec, lane, integration }), 'utf8'),
          ).toBeLessThanOrEqual(2048)
        }
      }
    }
  })

  it('reuses the cached skills and refreshes them when the runtime version changes', async () => {
    const cacheDir = tempCache()
    const calls: Array<{ args: readonly string[]; cwd?: string; env?: NodeJS.ProcessEnv }> = []
    let version = '2.4.2'
    const skills = new OpenSpecSkills({
      cacheDir,
      log: () => {},
      runner: makeRunner(calls, { version: () => version }),
    })
    await skills.sync(selection('2.4.2'))
    await skills.sync(selection('2.4.2'))
    expect(calls).toHaveLength(1)

    version = '2.4.3'
    await skills.sync(selection('2.4.3'))
    expect(calls).toHaveLength(2)
    const candidates = (await skills.provider().list({} as never)) as unknown as CandidateShape[]
    expect(candidates[0]?.description).toContain('2.4.3')
    const definition = (await skills.provider().get(candidates[0] as never, {})) as DefinitionShape
    expect(definition.content).toContain('managed OpenSpec 2.4.3 CLI')

    const cachedCalls: Array<{ args: readonly string[]; cwd?: string; env?: NodeJS.ProcessEnv }> =
      []
    const cached = new OpenSpecSkills({
      cacheDir,
      log: () => {},
      runner: makeRunner(cachedCalls),
    })
    await cached.sync(selection('2.4.3'))
    expect(cachedCalls).toHaveLength(0)
    expect(
      ((await cached.provider().list({} as never)) as unknown as CandidateShape[]).map(
        (item) => item.name,
      ),
    ).toEqual([...OPENSPEC_SKILL_NAMES])
  })

  it('keeps the previous catalog and logs a warning when materialization fails', async () => {
    const cacheDir = tempCache()
    let fail = false
    const calls: Array<{ args: readonly string[]; cwd?: string; env?: NodeJS.ProcessEnv }> = []
    const logs: string[] = []
    const skills = new OpenSpecSkills({
      cacheDir,
      log: (message) => logs.push(message),
      runner: makeRunner(calls, { fail: () => fail }),
    })
    await skills.sync(selection('2.4.2'))
    fail = true
    await skills.sync(selection('2.4.3'))
    const candidates = (await skills.provider().list({} as never)) as unknown as CandidateShape[]
    expect(candidates).toHaveLength(6)
    expect(candidates[0]?.description).toContain('2.4.2')
    expect(logs.join(' ')).toContain('OpenSpec skill sync failed')
  })

  it('publishes only the latest requested runtime version during concurrent syncs', async () => {
    const cacheDir = tempCache()
    const gates = new Map<string, { promise: Promise<void>; resolve: () => void }>()
    gates.set('2.4.2', deferred())
    gates.set('2.4.3', deferred())
    const runner: Runner = async (_executable, _args, options) => {
      const cwd = options.cwd
      if (cwd === undefined) throw new Error('missing cwd')
      const version = cwd.includes('2.4.2-') ? '2.4.2' : '2.4.3'
      await gates.get(version)?.promise
      writeMockSkills(cwd, version)
      return {
        exitCode: 0,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        timedOut: false,
        overflowed: false,
      }
    }
    const skills = new OpenSpecSkills({ cacheDir, log: () => {}, runner })
    const older = skills.sync(selection('2.4.2'))
    const newer = skills.sync(selection('2.4.3'))
    gates.get('2.4.3')?.resolve()
    await newer
    gates.get('2.4.2')?.resolve()
    await older
    const candidates = (await skills.provider().list({} as never)) as unknown as CandidateShape[]
    expect(candidates[0]?.description).toContain('2.4.3')
  })

  it('keeps a cached selection when a superseded materialization finishes later', async () => {
    const cacheDir = tempCache()
    const initialCalls: Array<{ args: readonly string[]; cwd?: string; env?: NodeJS.ProcessEnv }> =
      []
    await new OpenSpecSkills({
      cacheDir,
      log: () => {},
      runner: makeRunner(initialCalls),
    }).sync(selection('2.4.2'))
    const gate = deferred()
    const runner: Runner = async (_executable, _args, options) => {
      const cwd = options.cwd
      if (cwd === undefined) throw new Error('missing cwd')
      await gate.promise
      writeMockSkills(cwd, '2.4.3')
      return {
        exitCode: 0,
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
        timedOut: false,
        overflowed: false,
      }
    }
    const skills = new OpenSpecSkills({ cacheDir, log: () => {}, runner })
    const newer = skills.sync(selection('2.4.3'))
    await skills.sync(selection('2.4.2'))
    gate.resolve()
    await newer
    const candidates = (await skills.provider().list({} as never)) as unknown as CandidateShape[]
    expect(candidates[0]?.description).toContain('2.4.2')
  })

  it('keeps delivery guidance within the documented budget and includes the PR rule', () => {
    expect(Buffer.byteLength(guidance, 'utf8')).toBeLessThanOrEqual(11776)
    expect(guidance).not.toContain('\r')
    expect(guidance.endsWith('\n')).toBe(true)
    const text = guidance.replace(/\s+/gu, ' ')
    expect(text).toContain('fetch the target branch')
    expect(text).toContain('merge or rebase it into the working branch')
    expect(text).toContain('confirm the PR is mergeable with no merge conflicts')
    expect(text).toContain(
      'final serial group MUST include this branch-update and mergeability task',
    )
    expect(text).toContain('Before any code work')
    expect(text).toContain('fetch the latest `main` from `origin`')
    expect(text).toContain('never from a stale `main`')
    expect(text).toContain('creating it is not entering')
    expect(text).toContain('verify session cwd/branch')
    expect(text).toContain('The code is the only source of truth')
    expect(text).toContain('only the owner merges it')
    expect(text).toContain('Agents MUST NOT merge any PR')
    expect(text).toContain('enable auto-merge')
    expect(text).toContain('report PR links')
    expect(text).toContain('disjoint paths, state and environment')
    expect(text).toContain(
      'Use Git diffs against reviewed commit, not external services/JSON/portable approvals.',
    )
    expect(text).toContain('Complete plan: proposal, design, delta specs and tasks')
    expect(text).toContain(
      'No handoff or implementation without current independent spec-review PASS',
    )
    expect(text).toContain('Apply and `openspec-apply-change` MUST refuse without it')
    expect(text).toContain('Reviewer-neutral routing: use the configured route and fallback order')
    expect(text).toContain(
      'use the next callable candidate and record preferred, actual reviewer and reason',
    )
    expect(text).toContain('review-incomplete, never self-review or PASS')
    expect(text).toContain(
      'Explicit draft discussion carries the leading «Ревью не завершено» notice',
    )
    expect(text).toContain('draft/cancelled persist until explicit retry starts a fresh review')
    expect(text).toContain('reviews/delivery.json')
    expect(text).toContain('planPr.mergeCommit')
    expect(text).toContain('not-required')
    expect(text).toContain('owner-confirmed plan merge')
    expect(text).toContain('/openspec-archive-change <name>')
    expect(text).toContain('third (archive) PR')
    expect(text).not.toContain('records-only')
    expect(text).not.toContain('human-owned')
    expect(text).toContain('Confirmed milestones/Done-Done')
    expect(text).toContain("project's documented release policy")
    expect(text).toContain(
      "alpha releases under the project's documented release policy are optional internal test builds and do not count as delivery release",
    )
    expect(text).toContain(
      "a verified RC release completes the agent's delivery work and counts as the delivery release",
    )
  })

  it('keeps archive completion guidance within budget and owns the archive rules', () => {
    expect(Buffer.byteLength(archiveGuidance, 'utf8')).toBeLessThanOrEqual(4096)
    expect(archiveGuidance).not.toContain('\r')
    expect(archiveGuidance.endsWith('\n')).toBe(true)
    expect(archiveGuidance).not.toMatch(/workflows/iu)
    expect(archiveGuidance).not.toContain('subagent_codex')
    expect(archiveGuidance).not.toContain('Reviewer routing')
    const text = archiveGuidance.replace(/\s+/gu, ' ')
    expect(text).toContain('Applies only to `openspec-archive-change`')
    expect(text).toContain('/openspec-archive-change <name>')
    expect(text).toContain('fresh `origin/main`')
    expect(text).toContain('implementation PR is merged')
    expect(text).toContain('confirmed release')
    expect(text).toContain('evidence')
    expect(text).toContain('Stop')
    expect(text).toContain('schema 1')
    expect(text).toContain('sync: true')
    expect(text).toContain('archive PR')
    expect(text).toContain('owner merges')
    expect(text).toContain('resume')
    expect(text).toContain('reopen')
    expect(text).toContain("project's documented release policy")
    expect(text).toContain(
      "a verified RC release under that policy completes the agent's delivery work and counts as this confirmed release",
    )
    expect(text).toContain('owner-requested stable releases remain owner-owned')
  })

  it('derives update polish audit from current customizations without duplicating policy', () => {
    expect(Buffer.byteLength(updateGuidance, 'utf8')).toBeLessThanOrEqual(4096)
    expect(updateGuidance).not.toContain('\r')
    expect(updateGuidance.endsWith('\n')).toBe(true)
    const text = updateGuidance.replace(/\s+/gu, ' ')
    expect(text).toContain('applies only to `openspec-update-change`')
    expect(text).toContain(
      'it does not restate or replace the policy. The current plugin-owned customizations are the checklist.',
    )
    expect(text).toContain(
      'including `/openspec-update-change <name>`, audit before proposing edits',
    )
    expect(text).toContain(
      'map a named accepted spec under `openspec/specs/` to its related change without editing accepted specs',
    )
    expect(text).toContain(
      'Derive the audit checklist from the current plugin-owned OpenSpec customization guidance loaded with this skill',
    )
    expect(text).toContain('do not duplicate that policy here')
    expect(text).toContain(
      'Report a gap matrix with status `met`, `missing`, `stale`, `not applicable` or `unresolved`',
    )
    expect(text).toContain('citing the customization text that requires it')
    expect(text).toContain(
      'Create missing required planning artifacts, copy an already-approved tracked reference and write the independent spec-review record when allowed by the current customizations and schema',
    )
    expect(text).toContain(
      'Never edit code, run implementation, perform execution reviews, capture evidence or do other work the customizations assign to Apply or a verification pass',
    )
    expect(text).toContain(
      'record it as unchecked tasks or findings and hand it to `openspec-apply-change` or the verifier',
    )
    expect(text).toContain(
      'obtain a fresh independent spec review as the customizations require and record its true verdict in `reviews/spec-review.md`',
    )
    expect(text).toContain('End with changes made, remaining gaps and next action')
    expect(updateGuidance).not.toContain('N.x Lane review')
    expect(updateGuidance).not.toContain('design/approved')
    expect(updateGuidance).not.toContain('final serial group')
    expect(updateGuidance).not.toContain('seam pass')
    expect(updateGuidance).not.toContain('GIF evidence')
    expect(updateGuidance).not.toContain('full gate')
  })

  it('requires bounded simplification after GREEN and before conformance', () => {
    const text = guidance.replace(/\s+/gu, ' ')
    expect(text).toContain('bounded simplification after GREEN before lane review')
    expect(text).toContain(
      'removes removable paths/state/duplicate rules within the task and direct dependencies',
    )
    expect(text).toContain('keeps behavior/contracts/tests')
    expect(text).toContain('may report "no safe simplification"')
    expect(text).toContain('within the task and direct dependencies')
    expect(text).toContain('adds no separate artifact, checkbox or review')
    expect(text).toContain('Neither pass starts repo-wide or architectural restructuring')
    expect(text).toContain('Final serial group: seam pass, conformance, full gate')
    expect(text).toContain('Before conformance, run a bounded seam pass over the merged diff')
    expect(text).toContain('remove duplicate mechanisms, state/rules and unnecessary adapters')
    expect(text).toContain('refresh affected lane reviews and checks')
    expect(text).toContain('no artifact or gate')
  })

  it('requires feasible design options and independent feasibility review', () => {
    const text = guidance.replace(/\s+/gu, ' ')
    expect(text).toContain(
      "Before options or prototypes (including direct Propose/Update), verify mechanisms in pinned target's source/contracts and allowed repositories.",
    )
    expect(text).toContain('Only implementable options are selectable')
    expect(text).toContain(
      "ask one question with the recommended option first and each option's cost",
    )
    expect(text).toContain(
      'missing capability/API/source, critical assumption or unapproved external change (e.g. upstream DSH) records an unresolved prerequisite',
    )
    expect(text).toContain('records an unresolved prerequisite')
    expect(text).not.toContain('unapproved external change (e.g. upstream DSH) blocks')
    expect(text).toContain('Approval grants no out-of-scope work; verify in-scope feasibility.')
    expect(text).toContain('Prototypes show only verified mechanisms, never impossible flows')
    expect(text).toContain(
      '`design.md` records base, boundaries, mechanisms, evidence, dependencies, unresolved prerequisites and assumptions; reassess on base, scope or UX changes.',
    )
    expect(text).toContain("platform feasibility in the pinned target's source/contracts")
    expect(text).toContain(
      'It does not require runtime reproduction of not-yet-built behavior, but inspects existing contracts',
    )
    expect(text).toContain(
      'returns FINDINGS for missing capability, unresolved mandatory prerequisite or unapproved/unavailable external change even when recorded upstream',
    )
    expect(text).not.toContain('blocking findings')
    expect(text).not.toContain('blocker rounds')
    expect(text).toContain(
      'Reviewers return PASS or FINDINGS; classify each finding as must-fix or optional.',
    )
    expect(text).toContain(
      'A finding is called a blocker only when the defect itself is a user-only dependency.',
    )
    expect(text).toContain('Must-fix findings name location, concrete failure and required repair')
    expect(text).toContain(
      'style and optional simplification comments are never must-fix and never block PASS',
    )
    expect(text).toContain(
      'in-scope simplifications required to fix a defect or requirement violation block PASS',
    )
    expect(text).toContain('are must-fix regardless of P0/P1')
    expect(text).toContain(
      'Two same-class finding rounds return to design, involving the user only for a user-only decision',
    )
    expect(text).toContain(
      'Record in `reviews/spec-review.md`: reviewer/session, commit, verdict, must-fix findings, closure',
    )
    expect(text).toContain(
      'A changed pinned/installed platform base, allowed scope or approved prototype/UX invalidates feasibility review.',
    )
  })

  it('requires a tracked approved prototype reference and final comparison', () => {
    const text = guidance.replace(/\s+/gu, ' ')
    expect(text).toContain('openspec/changes/<name>/design/approved/')
    expect(text).toContain('`index.html`')
    expect(text).toContain('required local assets and state captures')
    expect(text).toContain('approved states/flows, revision and approval')
    expect(text).toContain('Scratch/ignored paths never suffice.')
    expect(text).toContain('Direction choice approves neither plan nor elaboration.')
    expect(text).toContain('Reference/UX changes need renewed user approval and stale spec PASS')
    expect(text).toContain('user-approved deviation')
    expect(text).toContain(
      'approved prototype references (present, self-contained, matching approval)',
    )
    expect(text).toContain('reviews/ui/')
    expect(text).toContain('commit, viewport/theme, scenario')
    expect(text).toContain('compares final visual/interaction evidence with the approved reference')
    expect(text).toContain(
      'missing evidence or unexplained differences block PASS unless the user approved the deviation in `design.md` and current spec review covers it',
    )
    expect(text).toContain(
      'consistent supplementary comparison evidence leaving inputs unchanged does not',
    )
    expect(text).toContain('contradictory added/changed comparison evidence reopens')
    expect(text).toContain(
      'Checkbox progress, review records and motion-evidence bookkeeping do not stale spec PASS',
    )
    expect(text).toContain(
      'any reference/states/flows/UX change needs renewed user approval and new spec review and stales PASS',
    )
    expect(text).not.toContain('tasks or approved reference stale PASS')
    expect(text).toContain('motion-evidence bookkeeping changes do not stale a record')
    expect(text).toContain(
      'or comparison evidence changes, or newly added contradictory evidence, invalidate PASS and reopen the review',
    )
  })

  it('keeps first-run interface states and worker context limits in delivery guidance', () => {
    const text = guidance.replace(/\s+/gu, ' ')
    expect(text).toContain('cover first-run/empty/loading/success/error states')
    expect(text).toContain('preserve input/state')
    expect(text).toContain(
      'Workers get only task, owned paths, interface, constraints, verification command; no author conversation',
    )
  })

  it('requires journey-first delivery and a final UI and journey audit before PR', () => {
    const text = guidance.replace(/\s+/gu, ' ')
    expect(text).toContain("Don't Make Me Think")
    expect(text).toContain('product-consistent pixel-perfect UI')
    expect(text).toContain('show at least three complete, structurally different journey variants')
    expect(text).toContain('get choice before spec review and implementation')
    expect(text).toContain('direct Propose/Update cannot bypass this')
    expect(text).toContain(
      '`design.md` records the journey outcome, entry, steps, actors, handoffs, waits, recovery, boundaries, selected variant',
    )
    expect(text).toContain('evidence of three shown variants and one choice')
    expect(text).toContain('missing/contradictory records block spec PASS')
    expect(text).toContain('Polish without new variants')
    expect(text).toContain('material changes need approval/spec review')
    expect(text).toContain('recorded journey and user-choice evidence')
    expect(text).toContain('audits final rendered UI and whole user journey')
    expect(text).toContain('product consistency')
    expect(text).toContain(
      'concrete visible defects and in-scope simplifications required to fix a defect or requirement violation block PASS',
    )
    expect(text).toContain('need repair/re-review after code changes')
    expect(text).toContain('For visible behavior, this is a final first-time-user audit')
    expect(text).toContain('fix findings')
    expect(text).toContain(
      'inspect live path and saved single-play H.264 MP4 for alignment, spacing, typography, control states, copy, feedback, steps, waits, handoffs and recovery',
    )
    expect(text).toContain('repeat integration review after code changes')
    expect(text).toContain('re-record the final MP4 before PR')
    expect(text).toContain('never substitute GIF')
    expect(text).toContain('Never hide rough steps or attach stale video')
    expect(text).toContain('apply the same rule to PR updates')
    expect(text).toContain('For no visible behavior, state why it is not applicable')
    expect(text).toContain(
      'Map every delta requirement/scenario, proposal goal, design decision, and every approved prototype state and flow to implementation, code/test and final rendered/interaction evidence',
    )
    expect(text).toContain(
      'Behavior changes name failing test first, expected RED, minimal implementation, verification command with expected result',
    )
    expect(text).toContain('bugs name original-trigger regression')
    expect(text).toContain('Approved `tasks.md` authorizes only its tasks')
    expect(text).toContain('reusing context or a fresh non-author session')
    expect(text).toContain(
      'Reviewer gets lane tasks, diff, results and specs/design, never the checkbox',
    )
    expect(text).toContain(
      'missing evidence or unavailable visual inspection blocks visual PASS, not source-inferred',
    )
    expect(text).toContain('any gap, missing row or proposal/design contradiction blocks PASS')
    expect(text).toContain('lead or another fresh context review')
    expect(text).toContain('No test/commit checkboxes; skip TDD ritual for non-behavioral work')
  })

  it('keeps guidance assets in the package and returns nothing for unknown names', async () => {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      files: string[]
    }
    expect(manifest.files).toContain('assets/guidance/delivery-guidance.md')
    expect(manifest.files).toContain('assets/guidance/archive-guidance.md')
    expect(manifest.files).toContain('assets/guidance/change-delegation.md')
    expect(manifest.files).toContain('assets/guidance/update-polish.md')
    expect(manifest.files.some((file) => file.startsWith('assets/openspec/'))).toBe(false)

    const skills = new OpenSpecSkills({
      cacheDir: tempCache(),
      log: () => {},
      runner: makeRunner([]),
    })
    expect(await skills.provider().get({ name: 'missing' } as never, {})).toBeUndefined()
  })
})
