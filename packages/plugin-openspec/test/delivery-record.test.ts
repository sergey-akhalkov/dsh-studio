import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseDeliveryRecord, readDeliveryFact } from '../src/host/delivery-record.ts'

const temporary: string[] = []
const MERGED_COMMIT = '0123456789abcdef0123456789abcdef01234567'
const OTHER_COMMIT = 'abcdef0123456789abcdef0123456789abcdef01'

function tempWorkspace(git = false): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-openspec-delivery-'))
  temporary.push(root)
  mkdirSync(join(root, 'openspec', 'changes'), { recursive: true })
  if (git) {
    gitRun(root, ['init', '-q'])
    gitRun(root, ['config', 'user.email', 'test@example.com'])
    gitRun(root, ['config', 'user.name', 'Test'])
  }
  return root
}

function gitRun(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
}

function writeChange(
  root: string,
  change: string,
  options: { tasks?: string; design?: string; archived?: string } = {},
): string {
  const folder =
    options.archived === undefined
      ? join(root, 'openspec', 'changes', change)
      : join(root, 'openspec', 'changes', 'archive', options.archived)
  mkdirSync(join(folder, 'specs', 'cap'), { recursive: true })
  mkdirSync(join(folder, 'design', 'approved'), { recursive: true })
  mkdirSync(join(folder, 'reviews'), { recursive: true })
  writeFileSync(join(folder, 'proposal.md'), '# Proposal\n\nWhy.\n')
  writeFileSync(join(folder, 'design.md'), options.design ?? '# Design\n\nChosen approach.\n')
  writeFileSync(join(folder, 'tasks.md'), options.tasks ?? '- [ ] one\n- [ ] two\n')
  writeFileSync(join(folder, 'specs', 'cap', 'spec.md'), '# Delta\n\n## ADDED Requirements\n')
  writeFileSync(join(folder, 'design', 'approved', 'index.html'), '<html></html>\n')
  return folder
}

function writeRecord(folder: string, value: unknown): void {
  writeFileSync(
    join(folder, 'reviews', 'delivery.json'),
    typeof value === 'string' ? value : JSON.stringify(value, null, 2),
  )
}

function parse(value: unknown) {
  return parseDeliveryRecord(
    typeof value === 'string' ? value : JSON.stringify(value),
    'reviews/delivery.json',
  )
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('delivery record parser', () => {
  it('accepts every valid stage of the delivery sequence', () => {
    expect(parse({ schema: 1 })).toMatchObject({ ok: true, record: { schema: 1 } })
    expect(
      parse({
        schema: 1,
        planPr: { url: 'https://github.com/o/r/pull/1', state: 'open' },
      }),
    ).toMatchObject({ ok: true, record: { planPr: { state: 'open' } } })
    expect(
      parse({
        schema: 1,
        planPr: {
          url: 'https://github.com/o/r/pull/1',
          state: 'merged',
          mergeCommit: MERGED_COMMIT,
        },
      }),
    ).toMatchObject({
      ok: true,
      record: { planPr: { state: 'merged', mergeCommit: MERGED_COMMIT } },
    })
    expect(
      parse({
        schema: 1,
        planPr: {
          url: 'https://github.com/o/r/pull/1',
          state: 'merged',
          mergeCommit: MERGED_COMMIT,
        },
        implementationPr: { url: 'https://github.com/o/r/pull/2', state: 'open' },
      }),
    ).toMatchObject({ ok: true, record: { implementationPr: { state: 'open' } } })
    expect(
      parse({
        schema: 1,
        planPr: {
          url: 'https://github.com/o/r/pull/1',
          state: 'merged',
          mergeCommit: MERGED_COMMIT,
        },
        implementationPr: {
          url: 'https://github.com/o/r/pull/2',
          state: 'merged',
          mergeCommit: OTHER_COMMIT,
        },
        release: { state: 'released', version: 'v11.0.0-rc129' },
        sync: true,
      }),
    ).toMatchObject({
      ok: true,
      record: { release: { state: 'released', version: 'v11.0.0-rc129' }, sync: true },
    })
  })

  it('accepts equal merged PR URLs only for the documented single-PR migration', () => {
    expect(
      parse({
        schema: 1,
        planPr: {
          url: 'https://github.com/o/r/pull/1',
          state: 'merged',
          mergeCommit: MERGED_COMMIT,
        },
        implementationPr: {
          url: 'https://github.com/o/r/pull/1',
          state: 'merged',
          mergeCommit: MERGED_COMMIT,
        },
      }),
    ).toMatchObject({ ok: true })
    expect(
      parse({
        schema: 1,
        planPr: {
          url: 'https://github.com/o/r/pull/1',
          state: 'merged',
          mergeCommit: MERGED_COMMIT,
        },
        implementationPr: { url: 'https://github.com/o/r/pull/1', state: 'open' },
      }),
    ).toMatchObject({ ok: false })
    expect(
      parse({
        schema: 1,
        planPr: { url: 'https://github.com/o/r/pull/1', state: 'open' },
      }),
    ).toMatchObject({ ok: true })
  })

  it('rejects structural, schema and unknown-field errors', () => {
    for (const [value, pattern] of [
      ['{not json', /malformed JSON/u],
      ['[]', /JSON object/u],
      [{ schema: 2 }, /schema must be 1/u],
      [{ schema: 1, extra: true }, /unknown field "extra"/u],
      [{ schema: 1, planPr: { url: '', state: 'open' } }, /url/u],
      [{ schema: 1, planPr: { url: 'u', state: 'closed' } }, /state/u],
      [{ schema: 1, planPr: { url: 'u', state: 'open', extra: 1 } }, /unknown field "extra"/u],
      [
        { schema: 1, planPr: { url: 'u', state: 'open', mergeCommit: MERGED_COMMIT } },
        /open planPr cannot have mergeCommit/u,
      ],
      [
        { schema: 1, planPr: { url: 'u', state: 'merged' } },
        /requires a 7-40 character hex mergeCommit/u,
      ],
      [
        { schema: 1, planPr: { url: 'u', state: 'merged', mergeCommit: 'xyz' } },
        /requires a 7-40 character hex mergeCommit/u,
      ],
      [{ schema: 1, sync: 'yes' }, /sync must be a boolean/u],
      [
        { schema: 1, release: { state: 'released' } },
        /release requires a merged implementationPr/u,
      ],
      [
        { schema: 1, release: { state: 'not-required' } },
        /release must be released|release\.state must be released/u,
      ],
    ] as const) {
      const result = parse(value)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error).toContain('reviews/delivery.json')
        expect(result.error).toMatch(pattern)
      }
    }
  })

  it('rejects impossible PR, release and sync sequences', () => {
    const mergedPlan = {
      url: 'https://github.com/o/r/pull/1',
      state: 'merged',
      mergeCommit: MERGED_COMMIT,
    }
    for (const [value, pattern] of [
      [
        {
          schema: 1,
          implementationPr: { url: 'https://github.com/o/r/pull/2', state: 'open' },
        },
        /implementationPr requires a merged planPr/u,
      ],
      [
        {
          schema: 1,
          planPr: { url: 'https://github.com/o/r/pull/1', state: 'open' },
          implementationPr: { url: 'https://github.com/o/r/pull/2', state: 'open' },
        },
        /implementationPr requires a merged planPr/u,
      ],
      [
        {
          schema: 1,
          planPr: mergedPlan,
          implementationPr: { url: 'https://github.com/o/r/pull/2', state: 'open' },
          release: { state: 'released' },
        },
        /release requires a merged implementationPr/u,
      ],
      [
        {
          schema: 1,
          planPr: mergedPlan,
          implementationPr: { url: 'https://github.com/o/r/pull/2', state: 'open' },
          sync: true,
        },
        /sync true requires a merged implementationPr/u,
      ],
      [
        {
          schema: 1,
          planPr: mergedPlan,
          implementationPr: { url: 'https://github.com/o/r/pull/2', state: 'merged' },
        },
        /requires a 7-40 character hex mergeCommit/u,
      ],
    ] as const) {
      const result = parse(value)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(pattern)
    }
  })
})

describe('delivery fact reader', () => {
  it('treats a missing file as legacy and an unreadable or invalid file as invalid', async () => {
    const root = tempWorkspace()
    const folder = writeChange(root, 'add-auth')
    await expect(readDeliveryFact(root, 'add-auth')).resolves.toEqual({ mode: 'legacy' })

    writeRecord(folder, '{broken')
    const invalid = await readDeliveryFact(root, 'add-auth')
    expect(invalid.mode).toBe('invalid')
    if (invalid.mode === 'invalid') {
      expect(invalid.error).toContain('openspec/changes/add-auth/reviews/delivery.json')
      expect(invalid.error).toContain('malformed JSON')
    }

    rmSync(join(folder, 'reviews', 'delivery.json'))
    mkdirSync(join(folder, 'reviews', 'delivery.json'))
    const unreadable = await readDeliveryFact(root, 'add-auth')
    expect(unreadable.mode).toBe('invalid')
    if (unreadable.mode === 'invalid') expect(unreadable.error).toContain('unreadable')
  })

  it('returns open records without plan-merge status and reads archived records', async () => {
    const root = tempWorkspace()
    const folder = writeChange(root, 'add-auth')
    writeRecord(folder, {
      schema: 1,
      planPr: { url: 'https://github.com/o/r/pull/1', state: 'open' },
    })
    await expect(readDeliveryFact(root, 'add-auth')).resolves.toMatchObject({
      mode: 'record',
      record: { planPr: { state: 'open' } },
    })
    const active = await readDeliveryFact(root, 'add-auth')
    expect(active.mode === 'record' && active.planMerge).toBeUndefined()

    const archivedFolder = writeChange(root, 'done-change', { archived: '2026-12-30-done-change' })
    writeRecord(archivedFolder, {
      schema: 1,
      planPr: {
        url: 'https://github.com/o/r/pull/3',
        state: 'merged',
        mergeCommit: MERGED_COMMIT,
      },
      implementationPr: {
        url: 'https://github.com/o/r/pull/4',
        state: 'merged',
        mergeCommit: OTHER_COMMIT,
      },
      release: { state: 'released', version: 'v1' },
      sync: true,
    })
    const archived = await readDeliveryFact(root, 'done-change', '2026-12-30-done-change')
    expect(archived).toMatchObject({
      mode: 'record',
      record: { sync: true, release: { state: 'released' } },
    })
    expect(archived.mode === 'record' && archived.planMerge).toBeUndefined()
  })

  it('binds a merged plan PR to the current plan inputs through its merge commit', async () => {
    const root = tempWorkspace(true)
    const folder = writeChange(root, 'add-auth')
    writeRecord(folder, {
      schema: 1,
      planPr: { url: 'https://github.com/o/r/pull/1', state: 'open' },
    })
    gitRun(root, ['add', '-A'])
    gitRun(root, ['commit', '-qm', 'plan'])
    const commit = gitRun(root, ['rev-parse', 'HEAD'])
    writeRecord(folder, {
      schema: 1,
      planPr: { url: 'https://github.com/o/r/pull/1', state: 'merged', mergeCommit: commit },
    })

    const current = await readDeliveryFact(root, 'add-auth')
    expect(current.mode).toBe('record')
    if (current.mode === 'record') expect(current.planMerge).toBe('current')

    writeFileSync(join(folder, 'tasks.md'), '- [x] one\n- [ ] two\n')
    const checkboxOnly = await readDeliveryFact(root, 'add-auth')
    expect(checkboxOnly.mode === 'record' && checkboxOnly.planMerge).toBe('current')

    writeFileSync(join(folder, 'design.md'), '# Design\n\nChanged after merge.\n')
    const changed = await readDeliveryFact(root, 'add-auth')
    expect(changed.mode).toBe('record')
    if (changed.mode === 'record') expect(changed.planMerge).toBe('mismatch')

    writeRecord(folder, {
      schema: 1,
      planPr: { url: 'https://github.com/o/r/pull/1', state: 'merged', mergeCommit: '1234567' },
    })
    const missing = await readDeliveryFact(root, 'add-auth')
    expect(missing.mode).toBe('record')
    if (missing.mode === 'record') expect(missing.planMerge).toBe('unverified')
  })
})
