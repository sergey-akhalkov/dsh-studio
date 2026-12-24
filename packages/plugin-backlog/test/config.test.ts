import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  copyRegistryToCheckout,
  DEFAULT_JOBS,
  DEFAULT_LABELS,
  DEFAULT_SECRET_KEY,
  parseBacklogConfig,
  readBacklogConfig,
} from '../src/host/config.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

const ROOT = join('work', 'checkout')

function config(text: string | undefined) {
  return parseBacklogConfig(text, ROOT)
}

describe('backlog registry', () => {
  it('resolves the proposed defaults when no file exists', () => {
    const resolved = config(undefined)
    expect(resolved.tracker).toBe('github')
    expect(resolved.labels).toEqual(DEFAULT_LABELS)
    expect(resolved.app).toEqual({
      appId: '',
      installationId: '',
      privateKeySecret: DEFAULT_SECRET_KEY,
    })
    expect(resolved.checkoutPath).toBe(join('work', 'checkout-automation'))
    expect(resolved.jobs.map((job) => job.id)).toEqual(DEFAULT_JOBS.map((job) => job.id))
    expect(new Set(resolved.jobs.map((job) => job.kind))).toEqual(
      new Set([
        'proposal',
        'discovery',
        'implementation',
        'dependency-update',
        'monitor',
        'release',
      ]),
    )
    expect(resolved.jobs.filter((job) => job.kind === 'monitor')).toHaveLength(1)
  })

  it('defaults include the nine OpenSpec stage labels', () => {
    expect(DEFAULT_LABELS).toMatchObject({
      explore: 'openspec-explore',
      exploreDone: 'openspec-explore-done',
      propose: 'openspec-propose',
      proposeDone: 'openspec-propose-done',
      changeProposal: 'openspec-change-proposal',
      applyReady: 'openspec-apply-ready',
      apply: 'openspec-apply',
      changeApplying: 'openspec-change-applying',
      applyDone: 'openspec-apply-done',
    })
    const resolved = config(
      JSON.stringify({
        labels: {
          explore: 'explore-me',
          proposeDone: 'proposed',
          changeApplying: 'applying-now',
        },
      }),
    )
    expect(resolved.labels.explore).toBe('explore-me')
    expect(resolved.labels.proposeDone).toBe('proposed')
    expect(resolved.labels.changeApplying).toBe('applying-now')
    expect(resolved.labels.exploreDone).toBe('openspec-explore-done')
    expect(() => config(JSON.stringify({ labels: { explore: '  ' } }))).toThrow(
      /"labels\.explore" must be a non-empty string/u,
    )
  })

  it('ships the dependency update job disabled with its own skill and nightly cadence', () => {
    const resolved = config(undefined)
    const dependency = resolved.jobs.filter((job) => job.kind === 'dependency-update')
    expect(dependency).toEqual([
      {
        id: 'dependency-update',
        kind: 'dependency-update',
        skill: 'backlog-dependency-update',
        enabled: false,
        rrule: 'DTSTART:20260101T000000Z\nRRULE:FREQ=DAILY',
        cap: 1,
      },
    ])
    expect(resolved.labels.dependencies).toBe('dependencies-updates')
    expect(DEFAULT_LABELS.dependencies).toBe('dependencies-updates')
  })

  it('loads release, dependency-update, and tokenomics together with all six supported kinds', () => {
    const resolved = config(
      JSON.stringify({
        jobs: [
          { id: 'release', enabled: true },
          { id: 'dependency-update', enabled: true },
          { id: 'tokenomics', enabled: true },
        ],
      }),
    )
    expect(resolved.jobs.filter((job) => job.enabled && job.id !== 'monitor')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'tokenomics', kind: 'discovery', enabled: true }),
        expect.objectContaining({
          id: 'dependency-update',
          kind: 'dependency-update',
          enabled: true,
        }),
        expect.objectContaining({ id: 'release', kind: 'release', enabled: true }),
      ]),
    )
    expect(new Set(resolved.jobs.map((job) => job.kind))).toEqual(
      new Set([
        'proposal',
        'discovery',
        'implementation',
        'dependency-update',
        'monitor',
        'release',
      ]),
    )
    expect(resolved.jobs.filter((job) => job.kind === 'monitor')).toHaveLength(1)
    expect(() =>
      config(
        JSON.stringify({
          jobs: [
            {
              id: 'extra',
              kind: 'publish',
              skill: 'backlog-x',
              rrule: 'DTSTART:20270101T000000Z\nRRULE:FREQ=DAILY',
            },
          ],
        }),
      ),
    ).toThrow(/jobs\[0\]\.kind.*publish.*release/u)
  })

  it('ships the release job disabled with backlog-release, 06:15 UTC daily, and cap 1', () => {
    const resolved = config(undefined)
    expect(resolved.jobs.filter((job) => job.kind === 'release')).toEqual([
      {
        id: 'release',
        kind: 'release',
        skill: 'backlog-release',
        enabled: false,
        rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY',
        cap: 1,
      },
    ])
    expect(resolved.jobs.filter((job) => job.kind === 'monitor')).toHaveLength(1)
    const enabled = config(JSON.stringify({ jobs: [{ id: 'release', enabled: true }] }))
    expect(enabled.jobs.filter((job) => job.id === 'release')).toEqual([
      {
        id: 'release',
        kind: 'release',
        skill: 'backlog-release',
        enabled: true,
        rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY',
        cap: 1,
      },
    ])
    expect(enabled.jobs.filter((job) => job.kind === 'monitor')).toHaveLength(1)
    expect(enabled.jobs.find((job) => job.id === 'proposal')?.enabled).toBe(true)
  })

  it('rejects an invalid release override and keeps the existing job kinds', () => {
    expect(() =>
      config(JSON.stringify({ jobs: [{ id: 'release', rrule: 'FREQ=DAILY' }] })),
    ).toThrow(/jobs\[0\]\.rrule/u)
    expect(() => config(JSON.stringify({ jobs: [{ id: 'release', cap: 0 }] }))).toThrow(
      /jobs\.release\.cap/u,
    )
    expect(() => config(JSON.stringify({ jobs: [{ id: 'release', kind: 'publish' }] }))).toThrow(
      /jobs\[0\]\.kind.*publish.*release/u,
    )
    expect(() =>
      config(
        JSON.stringify({
          jobs: [{ id: 'release', rrule: 'DTSTART:20260230T061500Z\nRRULE:FREQ=DAILY' }],
        }),
      ),
    ).toThrow(/invalid DTSTART/u)
    expect(() =>
      config(
        JSON.stringify({
          jobs: [{ id: 'release', rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY;INTERVAL=0' }],
        }),
      ),
    ).toThrow(/invalid INTERVAL/u)
    // Every pre-existing kind remains accepted; monitor stays single.
    for (const kind of [
      'proposal',
      'discovery',
      'implementation',
      'dependency-update',
      'release',
    ]) {
      expect(
        config(
          JSON.stringify({
            jobs: [
              {
                id: `extra-${kind}`,
                kind,
                skill: 'backlog-x',
                rrule: 'DTSTART:20270101T000000Z\nRRULE:FREQ=WEEKLY',
                cap: 1,
              },
            ],
          }),
        ).jobs.some((job) => job.kind === kind),
      ).toBe(true)
    }
    expect(config(undefined).jobs.filter((job) => job.kind === 'monitor')).toHaveLength(1)
  })

  it('preserves an existing custom release-id job with another kind and enabled defaulting to true', () => {
    const resolved = config(
      JSON.stringify({
        jobs: [
          {
            id: 'release',
            kind: 'discovery',
            skill: 'backlog-docs',
            cap: 1,
            rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=WEEKLY',
          },
        ],
      }),
    )
    const job = resolved.jobs.find((entry) => entry.id === 'release')
    expect(job).toMatchObject({ kind: 'discovery', skill: 'backlog-docs', enabled: true })
    expect(resolved.jobs.some((entry) => entry.kind === 'release')).toBe(false)
  })

  it('preserves standard job field-merge behavior when an entry changes kind', () => {
    const rrule = 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY'
    const dependency = config(
      JSON.stringify({
        jobs: [
          {
            id: 'dependency-update',
            kind: 'discovery',
            skill: 'backlog-refactoring',
            rrule,
          },
        ],
      }),
    )
    expect(dependency.jobs.find((job) => job.id === 'dependency-update')).toMatchObject({
      kind: 'discovery',
      skill: 'backlog-refactoring',
      enabled: false,
      rrule,
      cap: 1,
    })
    const proposal = config(
      JSON.stringify({
        jobs: [{ id: 'proposal', kind: 'discovery', skill: 'backlog-refactoring' }],
      }),
    )
    expect(proposal.jobs.find((job) => job.id === 'proposal')).toMatchObject({
      kind: 'discovery',
      skill: 'backlog-refactoring',
      enabled: true,
      rrule: 'DTSTART:20260101T033000Z\nRRULE:FREQ=DAILY',
      cap: 1,
    })
  })

  it('does not implicitly enable a new release-kind job without an explicit enabled true', () => {
    const resolved = config(
      JSON.stringify({
        jobs: [
          { id: 'release', enabled: false },
          {
            id: 'extra-release',
            kind: 'release',
            skill: 'backlog-release',
            rrule: 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY',
          },
        ],
      }),
    )
    expect(resolved.jobs.find((job) => job.id === 'extra-release')?.enabled).toBe(false)
    expect(resolved.jobs.some((job) => job.kind === 'release' && job.enabled)).toBe(false)
  })

  it('requires explicit enabled true when a standard task changes kind to release', () => {
    const rrule = 'DTSTART:20260101T061500Z\nRRULE:FREQ=DAILY'
    const implicit = config(
      JSON.stringify({
        jobs: [
          { id: 'release', enabled: false },
          { id: 'proposal', kind: 'release', skill: 'backlog-release', rrule },
        ],
      }),
    )
    expect(implicit.jobs.find((job) => job.id === 'proposal')).toEqual({
      id: 'proposal',
      kind: 'release',
      skill: 'backlog-release',
      enabled: false,
      rrule,
      cap: 1,
    })
    expect(implicit.jobs.some((job) => job.kind === 'release' && job.enabled)).toBe(false)
    const explicit = config(
      JSON.stringify({
        jobs: [
          { id: 'release', enabled: false },
          { id: 'proposal', kind: 'release', skill: 'backlog-release', rrule, enabled: true },
        ],
      }),
    )
    expect(explicit.jobs.find((job) => job.id === 'proposal')?.enabled).toBe(true)
    const merged = config(JSON.stringify({ jobs: [{ id: 'proposal', kind: 'release' }] }))
    expect(merged.jobs.find((job) => job.id === 'proposal')).toMatchObject({
      kind: 'release',
      skill: 'backlog-proposal',
      enabled: false,
      rrule: 'DTSTART:20260101T033000Z\nRRULE:FREQ=DAILY',
      cap: 1,
    })
  })

  it('ships the performance-tuning discovery job disabled with its daily 03:00 UTC rule', () => {
    const resolved = config(undefined)
    expect(resolved.jobs.filter((job) => job.id === 'performance-tuning')).toEqual([
      {
        id: 'performance-tuning',
        kind: 'discovery',
        skill: 'backlog-performance-tuning',
        enabled: false,
        rrule: 'DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY',
        cap: 1,
      },
    ])
    expect(resolved.labels).toEqual(DEFAULT_LABELS)
    expect(() =>
      config(JSON.stringify({ labels: { performance: 'performance-optimization' } })),
    ).toThrow(/unknown key "labels\.performance"/u)
  })

  it('lets a file entry enable the performance job and keeps the existing jobs intact', () => {
    const resolved = config(
      JSON.stringify({
        jobs: [{ id: 'performance-tuning', enabled: true, cap: 2 }],
      }),
    )
    expect(resolved.jobs.find((job) => job.id === 'performance-tuning')).toMatchObject({
      kind: 'discovery',
      skill: 'backlog-performance-tuning',
      enabled: true,
      cap: 2,
      rrule: 'DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY',
    })
    expect(resolved.jobs.find((job) => job.id === 'proposal')?.enabled).toBe(true)
    expect(resolved.jobs.find((job) => job.id === 'monitor')?.kind).toBe('monitor')
    expect(resolved.labels).toEqual(DEFAULT_LABELS)
  })

  it('lets a file entry enable the dependency job and override its fields', () => {
    const resolved = config(
      JSON.stringify({
        labels: { dependencies: 'deps' },
        jobs: [
          {
            id: 'dependency-update',
            enabled: true,
            cap: 2,
            rrule: 'DTSTART:20270101T000000Z\nRRULE:FREQ=WEEKLY',
          },
        ],
      }),
    )
    expect(resolved.jobs.filter((job) => job.id === 'dependency-update')).toHaveLength(1)
    expect(resolved.jobs.find((job) => job.id === 'dependency-update')).toMatchObject({
      kind: 'dependency-update',
      skill: 'backlog-dependency-update',
      enabled: true,
      cap: 2,
      rrule: 'DTSTART:20270101T000000Z\nRRULE:FREQ=WEEKLY',
    })
    expect(resolved.labels.dependencies).toBe('deps')
    // The other jobs keep their proposed defaults.
    expect(resolved.jobs.find((job) => job.id === 'monitor')).toMatchObject({
      kind: 'monitor',
      enabled: true,
    })
  })

  it('lets a file entry override default fields and appends a new job', () => {
    const resolved = config(
      JSON.stringify({
        labels: { approval: 'ready' },
        jobs: [
          { id: 'proposal', cap: 2, rrule: 'DTSTART:20270101T120000Z\nRRULE:FREQ=WEEKLY' },
          {
            id: 'docs',
            kind: 'discovery',
            skill: 'backlog-docs',
            rrule: 'DTSTART:20270101T130000Z\nRRULE:FREQ=DAILY',
            cap: 1,
          },
        ],
      }),
    )
    const proposal = resolved.jobs.find((job) => job.id === 'proposal')
    expect(proposal).toMatchObject({
      kind: 'proposal',
      enabled: true,
      skill: 'backlog-proposal',
      cap: 2,
      rrule: 'DTSTART:20270101T120000Z\nRRULE:FREQ=WEEKLY',
    })
    expect(resolved.jobs.find((job) => job.id === 'monitor')?.enabled).toBe(true)
    expect(resolved.jobs.find((job) => job.id === 'docs')).toMatchObject({
      kind: 'discovery',
      enabled: true,
      cap: 1,
    })
    expect(resolved.labels.approval).toBe('ready')
    expect(resolved.labels.exploratory).toBe(DEFAULT_LABELS.exploratory)
  })

  it('refuses an unknown kind with the key and the accepted kinds', () => {
    expect(() => config(JSON.stringify({ jobs: [{ id: 'proposal', kind: 'cron' }] }))).toThrow(
      /jobs\[0\]\.kind.*cron.*proposal, discovery, implementation, dependency-update, monitor, release/u,
    )
  })

  it('accepts a disabled monitor and keeps exactly one monitor entry', () => {
    const resolved = config(JSON.stringify({ jobs: [{ id: 'monitor', enabled: false }] }))
    const monitors = resolved.jobs.filter((job) => job.kind === 'monitor')
    expect(monitors).toHaveLength(1)
    expect(monitors[0]?.enabled).toBe(false)
  })

  it('refuses an invalid value and names the merged key', () => {
    expect(() => config(JSON.stringify({ jobs: [{ id: 'proposal', cap: 0 }] }))).toThrow(
      /jobs\.proposal\.cap/u,
    )
    expect(() => config(JSON.stringify({ jobs: [{ id: 'proposal', enabled: 'yes' }] }))).toThrow(
      /jobs\[0\]\.enabled/u,
    )
    expect(() => config(JSON.stringify({ jobs: [{ id: 'extra', skill: 'x', cap: 1 }] }))).toThrow(
      /jobs\.extra\.kind/u,
    )
  })

  it('refuses an unknown key instead of ignoring it', () => {
    expect(() => config(JSON.stringify({ jobz: [] }))).toThrow(/unknown key "jobz"/u)
    expect(() => config(JSON.stringify({ jobs: [{ id: 'proposal', cadence: 'daily' }] }))).toThrow(
      /unknown key "jobs\[0\]\.cadence"/u,
    )
  })

  it('refuses an invalid rrule and a second monitor', () => {
    expect(() =>
      config(JSON.stringify({ jobs: [{ id: 'proposal', rrule: 'FREQ=DAILY' }] })),
    ).toThrow(/jobs\[0\]\.rrule/u)
    expect(() =>
      config(
        JSON.stringify({
          jobs: [
            {
              id: 'second-monitor',
              kind: 'monitor',
              skill: 'backlog-monitor',
              rrule: 'DTSTART:20270101T000000Z\nRRULE:FREQ=HOURLY',
              cap: 1,
            },
          ],
        }),
      ),
    ).toThrow(/exactly one entry of kind "monitor"/u)
  })

  it('refuses a malformed repository and a monitor without a skill', () => {
    expect(() => config(JSON.stringify({ repository: 'wrong' }))).toThrow(
      /"repository" must be "owner\/name"/u,
    )
    expect(() => config(JSON.stringify({ repository: 'owner/name/extra' }))).toThrow(
      /"repository" must be "owner\/name"/u,
    )
    expect(config(JSON.stringify({ repository: 'owner/name' })).repository).toBe('owner/name')
    expect(() =>
      config(
        JSON.stringify({
          jobs: [
            {
              id: 'night-monitor',
              kind: 'monitor',
              rrule: 'DTSTART:20270101T000000Z\nRRULE:FREQ=HOURLY',
              cap: 1,
            },
          ],
        }),
      ),
    ).toThrow(/"jobs\.night-monitor\.skill" must be a non-empty string/u)
  })

  it('copies the machine-local registry into the automation checkout and drops a stale copy', async () => {
    const main = await tempRoot('backlog-main-')
    const checkout = await tempRoot('backlog-checkout-')
    await mkdir(join(main, '.dsh'), { recursive: true })
    await writeFile(
      join(main, '.dsh', 'backlog.json'),
      JSON.stringify({ labels: { approval: 'ready' } }),
      'utf8',
    )
    expect(await copyRegistryToCheckout(main, checkout)).toBe(true)
    expect(readBacklogConfig(checkout).labels.approval).toBe('ready')
    await rm(join(main, '.dsh', 'backlog.json'))
    expect(await copyRegistryToCheckout(main, checkout)).toBe(false)
    expect(readBacklogConfig(checkout).labels.approval).toBe(DEFAULT_LABELS.approval)
  })
})

describe('tokenomics registry defaults', () => {
  it('registers the disabled tokenomics discovery job with the exact daily 04:00 UTC rule and cap 1', () => {
    const resolved = config(undefined)
    expect(resolved.jobs.filter((job) => job.id === 'tokenomics')).toEqual([
      {
        id: 'tokenomics',
        kind: 'discovery',
        skill: 'backlog-tokenomics',
        enabled: false,
        rrule: 'DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY',
        cap: 1,
      },
    ])
    expect(resolved.labels).toEqual(DEFAULT_LABELS)
    expect(resolved.jobs.filter((job) => job.kind === 'monitor')).toHaveLength(1)
    // Existing kinds and defaults stay intact alongside concurrent additions.
    expect(resolved.jobs.map((job) => job.id)).toEqual(
      expect.arrayContaining([
        'proposal',
        'exploratory',
        'refactoring',
        'retro',
        'performance-tuning',
        'tokenomics',
        'implementation',
        'monitor',
        'dependency-update',
      ]),
    )
    expect(new Set(resolved.jobs.map((job) => job.kind))).toEqual(
      new Set([
        'proposal',
        'discovery',
        'implementation',
        'dependency-update',
        'monitor',
        'release',
      ]),
    )
  })

  it('supports partial overrides, preserves omitted defaults, and rejects invalid recurrence, cap, and tokenomics-specific keys', () => {
    const enabled = config(JSON.stringify({ jobs: [{ id: 'tokenomics', enabled: true, cap: 2 }] }))
    expect(enabled.jobs.find((job) => job.id === 'tokenomics')).toMatchObject({
      kind: 'discovery',
      skill: 'backlog-tokenomics',
      enabled: true,
      cap: 2,
      rrule: 'DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY',
    })
    expect(enabled.jobs.find((job) => job.id === 'performance-tuning')).toMatchObject({
      enabled: false,
      rrule: 'DTSTART:20260101T030000Z\nRRULE:FREQ=DAILY',
    })
    expect(enabled.jobs.find((job) => job.id === 'monitor')).toMatchObject({
      kind: 'monitor',
      enabled: true,
    })
    expect(() =>
      config(
        JSON.stringify({
          jobs: [{ id: 'tokenomics', rrule: 'DTSTART:20260101T040000Z\nRRULE:FREQ=HOURLY' }],
        }),
      ),
    ).toThrow(/"jobs\.tokenomics\.rrule"/u)
    expect(() =>
      config(
        JSON.stringify({
          jobs: [{ id: 'tokenomics', rrule: 'DTSTART:20260101T040000Z\nRRULE:FREQ=DAILY;COUNT=2' }],
        }),
      ),
    ).toThrow(/"jobs\.tokenomics\.rrule"/u)
    expect(() => config(JSON.stringify({ jobs: [{ id: 'tokenomics', cap: 0 }] }))).toThrow(
      /jobs\.tokenomics\.cap/u,
    )
    expect(() => config(JSON.stringify({ jobs: [{ id: 'tokenomics', cap: 101 }] }))).toThrow(
      /jobs\.tokenomics\.cap/u,
    )
    expect(() => config(JSON.stringify({ jobs: [{ id: 'tokenomics', tariff: {} }] }))).toThrow(
      /unknown key "jobs\[0\]\.tariff"/u,
    )
    expect(() => config(JSON.stringify({ labels: { tokenomics: 'tokenomics' } }))).toThrow(
      /unknown key "labels\.tokenomics"/u,
    )
    expect(() => config(JSON.stringify({ tariffs: [] }))).toThrow(/unknown key "tariffs"/u)
  })
})
