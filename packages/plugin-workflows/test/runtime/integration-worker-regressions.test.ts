import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { HostHeavyTasks } from '../../src/host/runtime/integration-worker.ts'

const disposers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) {
    await dispose().catch(() => undefined)
  }
})

const DIGEST_PAYLOAD = { input: { scope: 'whole' as const, specDigest: 'a'.repeat(64) } }
const MISSING_WORKER = join(tmpdir(), `missing-heavy-worker-${String(process.pid)}.js`)

describe('host heavy task regressions', () => {
  it('derives the shipped worker-entry availability from HostHeavyTasks resolution', () => {
    // The compiled module lives at lib/runtime/integration-worker.js, so its
    // default sibling entry is lib/runtime/worker-entry.js.
    const builtEntry = new URL('../../lib/runtime/worker-entry.js', import.meta.url)
    const resolvedFromCompiledModule = new URL(
      './worker-entry.js',
      new URL('../../lib/runtime/integration-worker.js', import.meta.url),
    )
    expect(existsSync(builtEntry)).toBe(true)
    expect(resolvedFromCompiledModule.href).toBe(builtEntry.href)
    const built = new HostHeavyTasks({ workerEntry: builtEntry })
    expect(built.workerEntryAvailable()).toBe(true)
    const missing = new HostHeavyTasks({ workerEntry: MISSING_WORKER })
    expect(missing.workerEntryAvailable()).toBe(false)
    const indexSource = readFileSync(
      fileURLToPath(new URL('../../src/host/index.ts', import.meta.url)),
      'utf8',
    )
    expect(indexSource).toContain('heavyTasks.workerEntryAvailable()')
    expect(indexSource).not.toContain("new URL('./worker-entry.js'")
  })

  it('rejects inline fallback results fenced by workspace, global generation or dispose', async () => {
    const heavy = new HostHeavyTasks({ workerEntry: MISSING_WORKER })
    disposers.push(() => heavy.dispose())
    expect(heavy.workerEntryAvailable()).toBe(false)

    const normal = await heavy.run('evidence/review-digest', DIGEST_PAYLOAD, {
      workspace: 'ws-normal',
    })
    expect(typeof normal.digest).toBe('string')

    const workspaceFenced = heavy.run('evidence/review-digest', DIGEST_PAYLOAD, {
      workspace: 'ws-fenced',
    })
    heavy.fence('ws-fenced')
    await expect(workspaceFenced).rejects.toMatchObject({ code: 'stale-generation' })

    const globalFenced = heavy.run('evidence/review-digest', DIGEST_PAYLOAD, {
      workspace: 'ws-global',
    })
    heavy.fence()
    await expect(globalFenced).rejects.toMatchObject({ code: 'stale-generation' })

    // Non-structured-cloneable payloads take the direct inline fallback branch.
    const payloadFenced = heavy.run('echo', (() => undefined) as never, {
      workspace: 'ws-payload',
    })
    heavy.fence('ws-payload')
    await expect(payloadFenced).rejects.toMatchObject({ code: 'stale-generation' })

    // A fence for one workspace never invalidates another workspace's inline job.
    const otherWorkspace = heavy.run('evidence/review-digest', DIGEST_PAYLOAD, {
      workspace: 'ws-other',
    })
    heavy.fence('ws-untouched')
    await expect(otherWorkspace).resolves.toHaveProperty('digest')

    const disposed = heavy.run('echo', (() => undefined) as never, {
      workspace: 'ws-dispose',
    })
    await heavy.dispose()
    await expect(disposed).rejects.toMatchObject({ code: 'disposed' })
  })
})
