import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertObjectJsonSchema, projectToolSchema } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/host/index.ts'
import type {
  ProjectEvidenceApi,
  ProjectEvidenceMeasurement,
} from '../src/host/performance-contract.ts'
import {
  performanceWindowKey,
  readPerformanceWindowRecords,
} from '../src/host/performance-window.ts'
import { backlogTaskMarker, registryIdOf } from '../src/host/schedule.ts'
import { taskBindingFile, writeIdentity } from '../src/host/state.ts'
import { typedFreshSessionExec } from './fixtures/dsh-session.ts'
import { DAY, frozenIntent, HOUR, MINUTE, T } from './fixtures/performance/index.ts'

interface ToolShape {
  name: string
  parameters: Record<string, unknown>
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}

const BODY_FOR_TEST = '## 1. Expected daily impact\n\nSafe body.'
const cleanups: Array<() => void> = []

afterEach(() => {
  vi.unstubAllGlobals()
  while (cleanups.length > 0) cleanups.pop()?.()
})

function tempDir(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function evidenceMeasurement(root: string): ProjectEvidenceMeasurement {
  return {
    root,
    window: { from: T - DAY, to: T },
    sessions: 1,
    excluded: 0,
    unlinkedChildren: 0,
    episodes: [
      {
        id: 'episode-1',
        sessionId: 'owner-session',
        start: T - 2 * HOUR,
        end: T - HOUR,
        durationMs: HOUR,
        activeMs: 30 * MINUTE,
        steps: 2,
        toolCalls: 4,
        tokens: 150,
        children: 0,
        outcome: 'completed',
        verified: true,
        failures: 0,
      },
    ],
    omittedEpisodes: 0,
    activeMinutes: { n: 1, p50: 30, p90: 30, p95: 30 },
    durationMinutes: { n: 1, p50: 60, p90: 60, p95: 60 },
    tokensPerEpisode: { n: 1, p50: 150, p90: 150, p95: 150 },
    toolCallsPerEpisode: { n: 1, p50: 4, p90: 4, p95: 4 },
    coverage: {
      steps: 2,
      stepsWithUsage: 2,
      messages: 2,
      messagesWithUsage: 1,
      stepCoverage: 1,
      messageCoverage: 0.5,
      coverage: 0.5,
    },
  }
}

function makeHarness(
  projectEvidence?: ProjectEvidenceApi,
  credentialRecord?: unknown,
  services: Readonly<Record<string, unknown>> = {},
): {
  tools: Map<string, ToolShape>
  credentials: { calls: number }
} {
  const tools = new Map<string, ToolShape>()
  const credentials = {
    calls: 0,
    readRecord: () => {
      credentials.calls += 1
      return Promise.resolve(credentialRecord as never)
    },
  }
  const ctx = {
    credentials,
    skills: { registerProvider: () => undefined },
    tools: {
      register: (tool: ToolShape) => {
        tools.set(tool.name, tool)
        return () => undefined
      },
      get: () => undefined,
    },
    get: (service: string) => {
      if (service === 'credentials') return credentials
      if (service === 'observabilityEvidence') return projectEvidence
      return services[service]
    },
  }
  apply(ctx as never)
  return { tools, credentials }
}

function workspace(project: string): string {
  const root = tempDir('performance-host-')
  mkdirSync(join(root, '.dsh'), { recursive: true })
  writeFileSync(
    join(root, '.dsh', 'backlog.json'),
    JSON.stringify({
      checkout: root,
      repository: 'owner/name',
      jobs: [{ id: 'performance-tuning', enabled: true }],
    }),
  )
  mkdirSync(join(root, '.dsh', 'backlog'), { recursive: true })
  writeFileSync(
    taskBindingFile(root),
    `${JSON.stringify({
      checkout: root,
      mainRoot: project,
      jobs: { 'performance-tuning': 'task-1' },
    })}\n`,
  )
  return root
}

function execFor(
  root: string,
  prompt: string,
  options: { readonly later?: string; readonly createdAt?: number; readonly id?: string } = {},
): unknown {
  const events = [
    {
      type: 'user/message',
      data: {
        role: 'user',
        content: [{ type: 'text', text: prompt }],
        source: { kind: 'user' },
      },
    },
    ...(options.later === undefined
      ? []
      : [
          {
            type: 'user/message',
            data: {
              role: 'user',
              content: [{ type: 'text', text: options.later }],
              source: { kind: 'user' },
            },
          },
        ]),
  ]
  return {
    signal: new AbortController().signal,
    agent: {
      id: options.id ?? 'session-1',
      session: {
        header: {
          cwd: root,
          createdAt: options.createdAt ?? T + 17 * MINUTE,
          id: options.id ?? 'session-1',
        },
        snapshotEvents: () => events,
      },
    },
  }
}

function markerFor(root: string, project: string): string {
  return `Task marker: ${backlogTaskMarker('performance-tuning', root, registryIdOf(project))}.`
}

describe('performance host integration review regressions', () => {
  it('checks only the opening message for both tools and touches no project source on later markers', async () => {
    const project = tempDir('performance-host-project-')
    const root = workspace(project)
    let projectCalls = 0
    const evidence: ProjectEvidenceApi = {
      collectProjectEvidence: () => {
        projectCalls += 1
        return Promise.resolve({ ok: true, evidence: evidenceMeasurement(project) })
      },
    }
    const { tools } = makeHarness(evidence)
    const exec = execFor(root, 'hello, ordinary session', {
      later: markerFor(root, project),
    })
    const evidenceResult = await tools
      .get('performance_evidence')
      ?.execute({ window: 'current' }, exec)
    expect(evidenceResult).toMatchObject({ ok: false, reason: 'caller' })
    const windowResult = await tools
      .get('performance_window')
      ?.execute({ action: 'claim', runId: 'run-1' }, exec)
    expect(windowResult).toMatchObject({ ok: false, reason: 'caller' })
    expect(projectCalls).toBe(0)
    // The same marker in the opening message grants the scheduled session.
    const allowedExec = execFor(root, markerFor(root, project))
    const allowed = await tools
      .get('performance_evidence')
      ?.execute({ window: 'previous' }, allowedExec)
    expect(allowed).toMatchObject({ ok: true })
    expect(projectCalls).toBeGreaterThan(0)
  })

  it('refuses a publish job that differs from the calling scheduled session before a token', async () => {
    const project = tempDir('performance-host-project-')
    const root = workspace(project)
    const { tools, credentials } = makeHarness()
    const exec = execFor(root, markerFor(root, project), { createdAt: T + 17 * MINUTE })
    const claim = (await tools
      .get('performance_window')
      ?.execute({ action: 'claim', runId: 'run-1', attempt: 'a1' }, exec)) as
      | { readonly ok: boolean }
      | undefined
    expect(claim).toMatchObject({ ok: true })
    const complete = await tools
      .get('performance_window')
      ?.execute({ action: 'complete', runId: 'run-1', attempt: 'a1', outcome: 'quiet' }, exec)
    expect(complete).toMatchObject({ ok: true })
    await expect(
      tools.get('backlog_publish')?.execute(
        {
          job: 'refactoring',
          title: '[Performance][Optimize] Workflows - other finding',
          body: 'A second finding after the quiet window.',
          labels: ['performance-optimization'],
          occurrence: '20261214T030000Z',
          runId: 'run-1',
        },
        exec,
      ),
    ).rejects.toThrow(/bound to the backlog job "performance-tuning", not "refactoring"/u)
    expect(credentials.calls).toBe(0)
  })

  it('registers object JSON schemas accepted by the installed DSH validator', () => {
    const { tools } = makeHarness()
    for (const name of ['performance_evidence', 'performance_window']) {
      const tool = tools.get(name)
      expect(tool).toBeDefined()
      if (tool === undefined) continue
      const projected = projectToolSchema(tool as never, true)
      expect(projected.parameters).toMatchObject({ type: 'object' })
      expect(() => assertObjectJsonSchema(projected.parameters)).not.toThrow()
    }
  })

  it('derives the window from the session start across a daily boundary', async () => {
    const project = tempDir('performance-host-project-')
    const beforeBoundary = workspace(project)
    const { tools } = makeHarness()
    // 02:59 UTC start: the 03:00 recurrence has not occurred at run start yet.
    const early = await tools.get('performance_window')?.execute(
      { action: 'claim', runId: 'run-early', attempt: 'e1' },
      execFor(beforeBoundary, markerFor(beforeBoundary, project), {
        createdAt: T - MINUTE,
      }),
    )
    expect(early).toMatchObject({ ok: true, record: { instant: T - DAY } })
    const afterBoundary = workspace(project)
    const late = await tools.get('performance_window')?.execute(
      { action: 'claim', runId: 'run-late', attempt: 'l1' },
      execFor(afterBoundary, markerFor(afterBoundary, project), {
        createdAt: T + MINUTE,
      }),
    )
    expect(late).toMatchObject({ ok: true, record: { instant: T } })
  })

  it('feeds real workflow phase and review records through the registered evidence tool', async () => {
    const project = tempDir('performance-host-project-')
    mkdirSync(join(project, '.dsh', 'workflows', 'events'), { recursive: true })
    mkdirSync(join(project, '.dsh', 'workflows', 'records', 'task-review', 'change'), {
      recursive: true,
    })
    writeFileSync(
      join(project, '.dsh', 'workflows', 'events', 'workflow-session.jsonl'),
      `${JSON.stringify({
        v: 1,
        at: T - 10 * MINUTE,
        session: 'workflow-session',
        kind: 'agent/step-phases',
        phases: [{ phase: 'tool:read', start: T - 5 * MINUTE, end: T - MINUTE }],
      })}\n`,
    )
    writeFileSync(
      join(project, '.dsh', 'workflows', 'records', 'task-review', 'change', 'record.json'),
      JSON.stringify({
        definition: 'task-review',
        change: 'change',
        phase: 'task',
        time: new Date(T - 10 * MINUTE).toISOString(),
        settledAt: new Date(T - 4 * MINUTE).toISOString(),
        verdict: 'PASS',
        session: 'review-session',
      }),
    )
    const root = workspace(project)
    const evidence: ProjectEvidenceApi = {
      collectProjectEvidence: () =>
        Promise.resolve({ ok: true, evidence: evidenceMeasurement(project) }),
    }
    const { tools } = makeHarness(evidence)
    const result = await tools
      .get('performance_evidence')
      ?.execute({ window: 'previous' }, execFor(root, markerFor(root, project)))
    // Previous window has no workflow/review records; the current window does.
    void result
    const current = await tools
      .get('performance_evidence')
      ?.execute({ window: 'current' }, execFor(root, markerFor(root, project)))
    expect(current).toMatchObject({
      ok: true,
      sources: expect.arrayContaining([
        expect.objectContaining({ source: 'workflows', status: 'read' }),
        expect.objectContaining({ source: 'reviews', status: 'read' }),
        expect.objectContaining({ source: 'ci', status: 'unavailable' }),
      ]),
    })
    if (current !== null && typeof current === 'object' && 'candidates' in current) {
      const ids = (current as { candidates: { id: string }[] }).candidates.map(
        (candidate) => candidate.id,
      )
      expect(ids.some((id) => id.startsWith('workflows:phase:'))).toBe(true)
      expect(ids.some((id) => id.startsWith('reviews:'))).toBe(true)
    }
  })

  it('reads recorded Vitest suite timings through the registered tool and leaves absent producers unknown', async () => {
    const project = tempDir('performance-host-project-')
    mkdirSync(join(project, '.vitest', 'json'), { recursive: true })
    writeFileSync(
      join(project, '.vitest', 'json', 'output.json'),
      JSON.stringify({
        sessionId: 'runner-session',
        startTime: T - 10 * MINUTE,
        testResults: [
          { name: 'packages/a.test.ts', startTime: T - 10 * MINUTE, endTime: T - 5 * MINUTE },
          { name: 'packages/b.test.ts', startTime: T - 10 * MINUTE, endTime: T - 6 * MINUTE },
        ],
      }),
    )
    const root = workspace(project)
    const evidence: ProjectEvidenceApi = {
      collectProjectEvidence: () =>
        Promise.resolve({ ok: true, evidence: evidenceMeasurement(project) }),
    }
    const { tools } = makeHarness(evidence)
    const current = await tools
      .get('performance_evidence')
      ?.execute({ window: 'current' }, execFor(root, markerFor(root, project)))
    expect(current).toMatchObject({
      ok: true,
      sources: expect.arrayContaining([
        expect.objectContaining({ source: 'tests', status: 'read', observations: 2 }),
        expect.objectContaining({ source: 'builds', status: 'unavailable' }),
        expect.objectContaining({ source: 'ci', status: 'unavailable' }),
        expect.objectContaining({ source: 'interactions', status: 'unavailable' }),
      ]),
    })
    if (current !== null && typeof current === 'object' && 'candidates' in current) {
      expect(
        (current as { candidates: { id: string }[] }).candidates.some(
          (entry) => entry.id === 'tests:vitest',
        ),
      ).toBe(true)
    }
    writeFileSync(
      join(project, '.vitest', 'json', 'output.json'),
      JSON.stringify({
        sessionId: 'research-child',
        startTime: T - 10 * MINUTE,
        testResults: [
          { name: 'packages/a.test.ts', startTime: T - 10 * MINUTE, endTime: T - 5 * MINUTE },
        ],
      }),
    )
    const restricted = makeHarness(evidence, undefined, {
      sessionQuery: {
        listSessions: () =>
          Promise.resolve([
            { header: { id: 'research-parent' } },
            { header: { id: 'research-child', parentSession: 'research-parent' } },
          ]),
      },
    })
    const excluded = await restricted.tools
      .get('performance_evidence')
      ?.execute(
        { window: 'current', exclude: ['research-parent'] },
        execFor(root, markerFor(root, project)),
      )
    expect(excluded).toMatchObject({
      ok: true,
      sources: expect.arrayContaining([
        expect.objectContaining({ source: 'tests', status: 'read', observations: 0 }),
      ]),
    })
    if (excluded !== null && typeof excluded === 'object' && 'candidates' in excluded) {
      expect(
        (excluded as { candidates: { id: string }[] }).candidates.some(
          (entry) => entry.id === 'tests:vitest',
        ),
      ).toBe(false)
    }
  })

  it('produces registered verified optimizations and a D8 measurement gap from investigation confirmations', async () => {
    const project = tempDir('performance-host-project-')
    mkdirSync(join(project, '.dsh', 'workflows', 'events'), { recursive: true })
    const lines = [10, 11, 12].map((minutes, index) =>
      JSON.stringify({
        v: 1,
        session: `run-${String(index)}`,
        kind: 'agent/step-phases',
        phases: [
          {
            phase: 'tool:read',
            start: T - 40 * MINUTE + index * MINUTE,
            end: T - 40 * MINUTE + index * MINUTE + minutes * MINUTE,
          },
        ],
      }),
    )
    writeFileSync(
      join(project, '.dsh', 'workflows', 'events', 'runs.jsonl'),
      `${lines.join('\n')}\n`,
    )
    const root = workspace(project)
    const evidence: ProjectEvidenceApi = {
      collectProjectEvidence: () =>
        Promise.resolve({ ok: true, evidence: evidenceMeasurement(project) }),
    }
    const { tools } = makeHarness(evidence)
    const exec = typedFreshSessionExec({
      prompt: markerFor(root, project),
      createdAt: T + 17 * MINUTE,
      cwd: root,
      sessionId: 'session-1',
    })
    const confirmation = (basis: 'confirmed' | 'estimated') => ({
      candidateId: 'workflows:phase:tool:read',
      baseline: { durationMs: 6 * MINUTE, source: 'controlled', attainable: true, samples: 3 },
      ownerWaits: [
        { from: T - 12 * MINUTE, to: T, recoverableMs: 4 * MINUTE, basis, taskId: 'task-1' },
      ],
      taskGraphs: [
        {
          id: 'task-1',
          operations: [
            {
              id: 'review',
              durationMs: 12 * MINUTE,
              dependsOn: [],
              candidateId: 'workflows:phase:tool:read',
              baselineMs: 6 * MINUTE,
            },
          ],
        },
      ],
      factors: {
        Q: { score: 2, evidence: 'controlled coverage 1 with 3 independent runs' },
        A: { score: 2, evidence: 'isolated mechanism evidence ref:a' },
      },
      verification: 'compare review duration in the next comparable window',
      coverage: 1,
      tasks: ['task-1'],
    })
    for (const basis of ['confirmed', 'estimated'] as const) {
      const result = await tools
        .get('performance_evidence')
        ?.execute({ window: 'current', confirmations: [confirmation(basis)] }, exec)
      expect(result).toMatchObject({ ok: true, mode: basis })
      const candidate = (result as { candidates: Array<Record<string, unknown>> }).candidates.find(
        (entry) => entry.id === 'workflows:phase:tool:read',
      )
      expect(candidate).toMatchObject({ level: 'verified', gate: [] })
    }
    const gap = await tools.get('performance_evidence')?.execute(
      {
        window: 'current',
        confirmations: [
          {
            candidateId: 'workflows:phase:tool:read',
            gap: {
              id: 'gap',
              exposureMs: 0,
              blockedDecision: 'decide whether review latency has a recoverable baseline',
              missingMeasurement: 'confirm review admission latency baseline',
              checkedSources: ['workflows'],
              acceptance: ['record three comparable runs in the next window'],
            },
          },
        ],
      },
      exec,
    )
    expect(gap).toMatchObject({ ok: true })
    const gapCandidate = (
      gap as { candidates: Array<{ id: string; type: string; gap?: { exposureMs: number } }> }
    ).candidates.find((entry) => entry.id === 'workflows:phase:tool:read')
    expect(gapCandidate).toMatchObject({
      type: 'measurement-gap',
      gap: { exposureMs: (10 + 11 + 12) * MINUTE },
    })
    const withCriteria = await tools.get('performance_evidence')?.execute(
      {
        window: 'current',
        confirmations: [
          {
            ...confirmation('confirmed'),
            interval: '7d',
            acceptance: ['samples>=5'],
          },
        ],
      },
      exec,
    )
    const criteriaCandidate = (
      withCriteria as { candidates: Array<Record<string, unknown>> }
    ).candidates.find((entry) => entry.id === 'workflows:phase:tool:read')
    expect(criteriaCandidate).toMatchObject({
      interval: '7d',
      acceptance: ['samples>=5'],
    })
    for (const taskGraphs of [
      [
        {
          id: 'task-1',
          operations: [
            {
              id: 'review',
              durationMs: 12 * MINUTE,
              dependsOn: ['missing-step'],
              candidateId: 'workflows:phase:tool:read',
              baselineMs: 6 * MINUTE,
            },
          ],
        },
      ],
      [
        {
          id: 'task-1',
          operations: [
            {
              id: 'review',
              durationMs: 12 * MINUTE,
              dependsOn: [],
              candidateId: 'workflows:phase:tool:read',
              baselineMs: 6 * MINUTE,
            },
            { id: 'mandatory-parallel', durationMs: 14 * MINUTE, dependsOn: [] },
          ],
        },
      ],
    ]) {
      const negative = await tools.get('performance_evidence')?.execute(
        {
          window: 'current',
          confirmations: [{ ...confirmation('confirmed'), taskGraphs }],
        },
        exec,
      )
      const candidate = (
        negative as { candidates: Array<Record<string, unknown>> }
      ).candidates.find((entry) => entry.id === 'workflows:phase:tool:read')
      expect(candidate).toMatchObject({ level: 'measured' })
      expect(candidate?.gate).toContain('critical-path-unproven')
    }
  })

  it('fails workflow and review evidence closed when session hierarchy exclusion cannot be computed', async () => {
    const project = tempDir('performance-host-project-')
    mkdirSync(join(project, '.dsh', 'workflows', 'events'), { recursive: true })
    writeFileSync(
      join(project, '.dsh', 'workflows', 'events', 'research.jsonl'),
      `${JSON.stringify({
        v: 1,
        session: 'research-1',
        kind: 'agent/step-phases',
        phases: [{ phase: 'tool:read', start: T - 20 * MINUTE, end: T - 10 * MINUTE }],
      })}\n`,
    )
    const root = workspace(project)
    const evidence: ProjectEvidenceApi = {
      collectProjectEvidence: () =>
        Promise.resolve({ ok: true, evidence: evidenceMeasurement(project) }),
    }
    const { tools } = makeHarness(evidence, undefined, {
      sessionQuery: { listSessions: () => Promise.reject(new Error('session query down')) },
    })
    const result = await tools.get('performance_evidence')?.execute(
      { window: 'current' },
      typedFreshSessionExec({
        prompt: markerFor(root, project),
        createdAt: T + 17 * MINUTE,
        cwd: root,
        sessionId: 'session-1',
      }),
    )
    expect(result).toMatchObject({
      ok: true,
      sources: expect.arrayContaining([
        expect.objectContaining({ source: 'workflows', status: 'unavailable', observations: 0 }),
        expect.objectContaining({ source: 'reviews', status: 'unavailable', observations: 0 }),
      ]),
    })
    expect(
      (result as { candidates: Array<{ id: string }> }).candidates.some((entry) =>
        entry.id.startsWith('workflows:'),
      ),
    ).toBe(false)
  })

  it('rejects invalid RRULE through backlog_admin sync without changing the existing automation registry', async () => {
    const main = tempDir('performance-main-')
    const automation = tempDir('performance-automation-')
    mkdirSync(join(main, '.dsh'), { recursive: true })
    mkdirSync(join(automation, '.dsh'), { recursive: true })
    writeFileSync(
      join(main, '.dsh', 'backlog.json'),
      JSON.stringify({
        checkout: automation,
        repository: 'owner/name',
        jobs: [
          {
            id: 'performance-tuning',
            enabled: true,
            rrule: 'DTSTART:20261214T030000\nRRULE:FREQ=DAILY;INTERVAL=2;INTERVAL=3',
          },
        ],
      }),
    )
    const previous = JSON.stringify({
      checkout: automation,
      repository: 'owner/name',
      jobs: [
        {
          id: 'performance-tuning',
          enabled: false,
          rrule: 'DTSTART:20261214T030000Z\nRRULE:FREQ=DAILY',
        },
      ],
    })
    writeFileSync(join(automation, '.dsh', 'backlog.json'), previous)
    const { tools } = makeHarness()
    await expect(
      tools
        .get('backlog_admin')
        ?.execute(
          { action: 'sync' },
          typedFreshSessionExec({ prompt: 'admin sync', createdAt: T, cwd: main }),
        ),
    ).rejects.toThrow(/UTC DTSTART|supports only/u)
    expect(readFileSync(join(automation, '.dsh', 'backlog.json'), 'utf8')).toBe(previous)
  })

  it('rejects a publication operation when ownership transfers after the first guard check', async () => {
    const project = tempDir('performance-host-project-')
    const root = workspace(project)
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    writeFileSync(
      join(root, '.dsh', 'backlog.json'),
      JSON.stringify({
        app: { appId: '123', installationId: '456', privateKeySecret: 'dsh-studio/secret' },
        checkout: root,
        repository: 'owner/name',
        jobs: [{ id: 'performance-tuning', enabled: true }],
      }),
    )
    const harness = makeHarness(undefined, { kind: 'grant', payload: { privateKey } })
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              token: 'ghs_test',
              expires_at: new Date(Date.now() + HOUR).toISOString(),
              permissions: {},
              repository_selection: 'all',
            }),
            { status: 201, headers: { 'content-type': 'application/json' } },
          ),
      ),
    )
    const title = '[Performance][Optimize] Workflows - review admission'
    const occurrence = performanceWindowKey(T)
    const intent = frozenIntent({
      title,
      occurrence,
      runId: 'run-1',
      body: BODY_FOR_TEST,
      labels: ['performance-optimization'],
      intent: 'comment',
    })
    const firstExec = typedFreshSessionExec({
      prompt: markerFor(root, project),
      createdAt: T + 17 * MINUTE,
      cwd: root,
      sessionId: 'session-1',
    })
    expect(
      await harness.tools
        .get('performance_window')
        ?.execute({ action: 'claim', runId: 'run-1', attempt: 'a1', leaseTtlMs: 2_000 }, firstExec),
    ).toMatchObject({ ok: true })
    expect(
      await harness.tools
        .get('performance_window')
        ?.execute({ action: 'freeze', runId: 'run-1', attempt: 'a1', intent }, firstExec),
    ).toMatchObject({ ok: true })
    await new Promise((resolve) => setTimeout(resolve, 2_100))
    const secondExec = typedFreshSessionExec({
      prompt: markerFor(root, project),
      createdAt: T + 17 * MINUTE,
      cwd: root,
      sessionId: 'session-2',
    })
    expect(
      await harness.tools
        .get('performance_window')
        ?.execute(
          { action: 'claim', runId: 'run-1', attempt: 'a2', leaseTtlMs: 60_000 },
          secondExec,
        ),
    ).toMatchObject({ ok: true, record: { owner: { sessionId: 'session-2' } } })
    // The former owner is now rejected before any comment/reopen write.
    await expect(
      harness.tools.get('backlog_publish')?.execute(
        {
          job: 'performance-tuning',
          title,
          body: BODY_FOR_TEST,
          labels: ['performance-optimization'],
          occurrence,
          runId: 'run-1',
        },
        firstExec,
      ),
    ).rejects.toThrow(/owned by another session/u)
  })

  it('extracts the marker and session-start window from the typed real session contract', async () => {
    const project = tempDir('performance-host-project-')
    const beforeRoot = workspace(project)
    const beforeBoundary = typedFreshSessionExec({
      prompt: markerFor(beforeRoot, project),
      createdAt: T - MINUTE,
      cwd: beforeRoot,
    })
    const harness = makeHarness()
    expect(
      await harness.tools
        .get('performance_window')
        ?.execute({ action: 'claim', runId: 'run-before', attempt: 'a1' }, beforeBoundary),
    ).toMatchObject({ ok: true, record: { instant: T - DAY } })

    const afterRoot = workspace(project)
    const afterBoundary = typedFreshSessionExec({
      prompt: markerFor(afterRoot, project),
      createdAt: T + MINUTE,
      cwd: afterRoot,
      sessionId: 'session-2',
    })
    expect(
      await harness.tools
        .get('performance_window')
        ?.execute({ action: 'claim', runId: 'run-after', attempt: 'a1' }, afterBoundary),
    ).toMatchObject({ ok: true, record: { instant: T } })

    const unboundRoot = workspace(project)
    const ordinary = typedFreshSessionExec({
      prompt: 'ordinary interactive session without a task marker',
      createdAt: T + MINUTE,
      cwd: unboundRoot,
    })
    expect(
      await harness.tools
        .get('performance_window')
        ?.execute({ action: 'claim', runId: 'run-ordinary', attempt: 'a1' }, ordinary),
    ).toMatchObject({ ok: false, reason: 'caller' })
  })

  it('records terminal sanitizer rejection through registered backlog_publish with distinct runId and agent.id', async () => {
    const project = tempDir('performance-host-project-')
    const root = workspace(project)
    writeFileSync(
      join(root, '.dsh', 'backlog.json'),
      JSON.stringify({
        app: { appId: '123', installationId: '456', privateKeySecret: 'dsh-studio/secret' },
        checkout: root,
        repository: 'owner/name',
        jobs: [{ id: 'performance-tuning', enabled: true }],
      }),
    )
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    const harness = makeHarness(undefined, { kind: 'grant', payload: { privateKey } })
    await writeIdentity(root, {
      appLogin: 'dsh-agent[bot]',
      ownerLogin: 'owner',
      monitorLogin: 'dsh-agent[bot]',
    })
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            token: 'ghs_test',
            expires_at: new Date(Date.now() + HOUR).toISOString(),
            permissions: {},
            repository_selection: 'all',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const title = '[Performance][Optimize] Workflows - review admission'
    const occurrence = performanceWindowKey(T)
    const unsafeBody = `## 1. Expected daily impact\n\nOpen ${['C:', 'Users', 'private', 'project', 'file.ts'].join('\\')} to inspect.`
    const intent = frozenIntent({
      title,
      occurrence,
      runId: 'run-1',
      body: unsafeBody,
      labels: ['performance-optimization'],
    })
    const firstExec = typedFreshSessionExec({
      prompt: markerFor(root, project),
      createdAt: T + 17 * MINUTE,
      cwd: root,
      sessionId: 'session-1',
    })
    expect(
      await harness.tools
        .get('performance_window')
        ?.execute({ action: 'claim', runId: 'run-1', attempt: 'a1' }, firstExec),
    ).toMatchObject({ ok: true })
    expect(
      await harness.tools
        .get('performance_window')
        ?.execute({ action: 'freeze', runId: 'run-1', attempt: 'a1', intent }, firstExec),
    ).toMatchObject({ ok: true, record: { state: 'pending' } })
    await expect(
      harness.tools.get('backlog_publish')?.execute(
        {
          job: 'performance-tuning',
          title,
          body: unsafeBody,
          labels: ['performance-optimization'],
          occurrence,
          runId: 'run-1',
        },
        firstExec,
      ),
    ).rejects.toThrow(/machine path/u)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await readPerformanceWindowRecords(root)).toMatchObject([
      {
        state: 'rejected',
        outcome: 'rejected',
        rejection: expect.stringContaining('machine path'),
        selection: { runId: 'run-1', body: unsafeBody },
        researchSessions: ['session-1'],
      },
    ])
    const nextExec = typedFreshSessionExec({
      prompt: markerFor(root, project),
      createdAt: T + DAY + MINUTE,
      cwd: root,
      sessionId: 'session-2',
    })
    expect(
      await harness.tools
        .get('performance_window')
        ?.execute({ action: 'claim', runId: 'run-2', attempt: 'a2' }, nextExec),
    ).toMatchObject({ ok: true, record: { instant: T + DAY, state: 'claimed' } })
  })

  it('refuses backlog_publish for performance-tuning after quiet or published before any credential read', async () => {
    const project = tempDir('performance-host-project-')
    const args = {
      job: 'performance-tuning',
      title: '[Performance][Optimize] Workflows - review admission',
      body: '## 1. Expected daily impact\n\nA finding.',
      labels: ['performance-optimization'],
      occurrence: performanceWindowKey(T),
      runId: 'run-1',
    }
    const quietRoot = workspace(project)
    const quietHarness = makeHarness()
    const quietExec = execFor(quietRoot, markerFor(quietRoot, project), {
      createdAt: T + 17 * MINUTE,
    })
    expect(
      await quietHarness.tools
        .get('performance_window')
        ?.execute({ action: 'claim', runId: 'run-1', attempt: 'a1' }, quietExec),
    ).toMatchObject({ ok: true })
    expect(
      await quietHarness.tools
        .get('performance_window')
        ?.execute(
          { action: 'complete', runId: 'run-1', attempt: 'a1', outcome: 'quiet' },
          quietExec,
        ),
    ).toMatchObject({ ok: true })
    await expect(
      quietHarness.tools.get('backlog_publish')?.execute(args, quietExec),
    ).rejects.toThrow(/no frozen performance publication intent exists/u)
    expect(quietHarness.credentials.calls).toBe(0)

    const publishedRoot = workspace(project)
    mkdirSync(join(publishedRoot, '.dsh', 'backlog', 'performance'), { recursive: true })
    writeFileSync(
      join(publishedRoot, '.dsh', 'backlog', 'performance', `${performanceWindowKey(T)}.json`),
      JSON.stringify({ instant: T, state: 'published', outcome: 'published' }),
    )
    const publishedHarness = makeHarness()
    await expect(
      publishedHarness.tools
        .get('backlog_publish')
        ?.execute(args, execFor(publishedRoot, markerFor(publishedRoot, project))),
    ).rejects.toThrow(/no frozen performance publication intent exists/u)
    expect(publishedHarness.credentials.calls).toBe(0)
  })
})
