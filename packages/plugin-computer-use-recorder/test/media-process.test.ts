import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runProcess } from '../src/host/media.js'
import { delayedCloseScript, waitForFile } from './process-fixture.js'

async function delayedCloseFixture(): Promise<{
  script: string
  ready: string
  release: string
  marker: string
}> {
  const directory = await mkdtemp(join(tmpdir(), 'recorder-close-'))
  const ready = join(directory, 'ready')
  const release = join(directory, 'release')
  const marker = join(directory, 'marker')
  return {
    script: delayedCloseScript({ ready, release, marker }),
    ready,
    release,
    marker,
  }
}

async function expectWaitsForClose(
  pending: Promise<{ code: number | null }>,
  ready: string,
  release: string,
  marker: string,
  settleMs: number,
): Promise<void> {
  await waitForFile(ready)
  let early: string
  try {
    early = await Promise.race([
      pending.then(() => 'resolved'),
      new Promise<string>((resolve) => setTimeout(() => resolve('pending'), settleMs)),
    ])
  } finally {
    await writeFile(release, 'release')
  }
  expect(early).toBe('pending')
  const result = await pending
  expect(result.code).toBeNull()
  expect(await readFile(marker, 'utf8')).toBe('done')
}

describe('finalization process termination', () => {
  it('waits for close after abort before resolving', async () => {
    const fixture = await delayedCloseFixture()
    const controller = new AbortController()
    const pending = runProcess(process.execPath, ['-e', fixture.script], 10_000, controller.signal)
    await waitForFile(fixture.ready)
    controller.abort()
    await expectWaitsForClose(pending, fixture.ready, fixture.release, fixture.marker, 150)
  })

  it('waits for close after its timeout before resolving', async () => {
    const fixture = await delayedCloseFixture()
    const pending = runProcess(process.execPath, ['-e', fixture.script], 800)
    await waitForFile(fixture.ready)
    await expectWaitsForClose(pending, fixture.ready, fixture.release, fixture.marker, 1000)
  })
})
