import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { specDigest } from '../../src/host/evidence.ts'
import { evidenceContextPayload } from '../../src/host/handlers/worker-payload.ts'
import { HostHeavyTasks } from '../../src/host/runtime/integration-worker.ts'

// Worker threads run compiled JavaScript; tests use the built worker entry.
const WORKER_ENTRY = new URL('../../lib/runtime/worker-entry.js', import.meta.url)
const temporaryDirectories: string[] = []
const instances: HostHeavyTasks[] = []

afterEach(async () => {
  for (const instance of instances.splice(0)) await instance.dispose()
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(
      () => undefined,
    )
  }
})

function createHeavyTasks(options: ConstructorParameters<typeof HostHeavyTasks>[0] = {}) {
  if (!existsSync(WORKER_ENTRY) && options.workerEntry === undefined) {
    throw new Error('integration worker tests need lib/runtime/worker-entry.js; run `pnpm build`')
  }
  const instance = new HostHeavyTasks({
    workerEntry: WORKER_ENTRY,
    ...options,
  })
  instances.push(instance)
  return instance
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 15_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise<void>((resolve) => setTimeout(resolve, 2))
  }
}

function sharedGate() {
  return {
    shared: new SharedArrayBuffer(4),
    started: new SharedArrayBuffer(4),
  }
}

function gateStarted(gate: ReturnType<typeof sharedGate>): boolean {
  return Atomics.load(new Int32Array(gate.started), 0) === 1
}

describe('HostHeavyTasks', () => {
  it('falls back in-process when the worker entry is unavailable and reports degraded health', async () => {
    const instance = createHeavyTasks({ workerEntry: join(tmpdir(), 'missing-heavy-worker.js') })
    expect(instance.health()).toBe('degraded')
    const echo = await instance.run('echo', { value: 7 })
    expect(echo).toEqual({ value: 7 })
    const hash = await instance.run('sha256', 'abc')
    expect(hash).toBe(createHash('sha256').update('abc').digest('hex'))
  })

  it('runs pure evidence work on the worker pool and matches the in-process digest', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'workflows-heavy-worker-'))
    temporaryDirectories.push(directory)
    const changeDir = join(directory, 'openspec', 'changes', 'auth')
    await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
    await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
    await writeFile(join(changeDir, 'tasks.md'), '- [ ] 1.1 Task\n', 'utf8')
    await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Auth\n', 'utf8')
    const instance = createHeavyTasks({ maxHeavyWorkers: 1 })
    const result = await instance.run(
      'evidence/spec-digest',
      { changeDir },
      { workspace: directory },
    )
    expect(result.digest).toBe(await specDigest(changeDir))
    expect(instance.health()).toBe('ready')
  })

  it('fences an in-flight workspace job on Stop without re-running it inline and accepts new work', async () => {
    const instance = createHeavyTasks({ maxHeavyWorkers: 1 })
    const gate = sharedGate()
    const job = instance.run(
      'wait',
      { shared: gate.shared, started: gate.started, timeoutMs: 5_000 },
      { workspace: 'ws-stop' },
    )
    await waitFor(() => gateStarted(gate), 'worker wait job start')
    instance.fence('ws-stop')
    await expect(job).rejects.toMatchObject({
      name: 'RuntimeWorkerError',
      code: 'stale-generation',
    })
    expect(await instance.run('sha256', 'after-stop', { workspace: 'ws-stop' })).toBe(
      createHash('sha256').update('after-stop').digest('hex'),
    )
  })

  it('rejects fenced work only for the stopped workspace', async () => {
    const instance = createHeavyTasks({ maxHeavyWorkers: 2 })
    const gate = sharedGate()
    const stopped = instance.run(
      'wait',
      { shared: gate.shared, started: gate.started, timeoutMs: 5_000 },
      { workspace: 'ws-a' },
    )
    await waitFor(() => gateStarted(gate), 'workspace wait job start')
    const other = instance.run('sha256', 'other-workspace', { workspace: 'ws-b' })
    instance.fence('ws-a')
    await expect(stopped).rejects.toMatchObject({ code: 'stale-generation' })
    expect(await other).toBe(createHash('sha256').update('other-workspace').digest('hex'))
  })

  it('disposes in-flight and later jobs with an explicit disposed refusal', async () => {
    const instance = createHeavyTasks({ maxHeavyWorkers: 1 })
    const gate = sharedGate()
    const job = instance.run(
      'wait',
      { shared: gate.shared, started: gate.started, timeoutMs: 5_000 },
      { workspace: 'ws-dispose' },
    )
    await waitFor(() => gateStarted(gate), 'worker wait job start')
    const disposal = instance.dispose()
    await expect(job).rejects.toMatchObject({ code: 'disposed' })
    await disposal
    expect(instance.health()).toBe('degraded')
    await expect(instance.run('sha256', 'late')).rejects.toMatchObject({ code: 'disposed' })
  })

  it('never sends a non-serializable payload to a worker and refuses it when inline fallback is off', async () => {
    const inline = createHeavyTasks({ workerEntry: join(tmpdir(), 'missing-heavy-worker.js') })
    const payload = { run: () => 7 }
    const echoed = await inline.run('echo', payload)
    expect((echoed as { run: () => number }).run()).toBe(7)
    const strict = createHeavyTasks({ fallback: 'none' })
    await expect(strict.run('echo', payload)).rejects.toMatchObject({ code: 'invalid-request' })
  })

  it('serializes evidence Map records and the default Git runner into worker payloads', () => {
    const records = new Map<string, unknown>([['record.json', { verdict: 'PASS' }]])
    const payload = evidenceContextPayload({
      workspace: '/workspace',
      values: { name: 'auth' },
      runGit: () => undefined,
      records,
    })
    expect(payload).toEqual({
      workspace: '/workspace',
      values: { name: 'auth' },
      records: [['record.json', { verdict: 'PASS' }]],
      runGit: 'default',
    })
    expect(evidenceContextPayload({ workspace: '/workspace', helper: () => 1 })).toBeUndefined()
    expect(
      evidenceContextPayload({ workspace: '/workspace', records: { not: 'a map' } }),
    ).toBeUndefined()
  })
})
