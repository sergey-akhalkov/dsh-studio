import { spawn } from 'node:child_process'
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type RuntimeCandidateContext,
  type RuntimeCommandRunner,
  RuntimeError,
  RuntimeManager,
  type RuntimeReleaseCandidate,
  readRuntimeManifest,
} from '../lib/index.js'
import { terminateProcessesReferencingDirectory } from '../lib/runtime-manager.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-runtime-'))
  tempDirs.push(directory)
  return directory
}

const A: RuntimeReleaseCandidate = {
  embed: '1.0.0',
  api: '1.0.0',
  stable: true,
  compatible: true,
  python: '3.12',
}
const B: RuntimeReleaseCandidate = {
  embed: '1.2.0',
  api: '1.2.0',
  stable: true,
  compatible: true,
  python: '3.12',
}

function fakeRunner() {
  const calls: Array<{ command: string; args: readonly string[] }> = []
  const runner: RuntimeCommandRunner = {
    async run(command, args) {
      calls.push({ command, args: [...args] })
      if (args.includes('--version')) return { code: 0, stdout: 'uv 0.7.0', stderr: '' }
      if (args[0] === 'venv') {
        const venv = args[1]
        if (venv === undefined) throw new Error('missing venv')
        const bin = join(venv, process.platform === 'win32' ? 'Scripts' : 'bin')
        mkdirSync(bin, { recursive: true })
        writeFileSync(join(bin, process.platform === 'win32' ? 'python.exe' : 'python'), 'fake')
        writeFileSync(join(venv, 'pyvenv.cfg'), 'home = managed')
        return { code: 0, stdout: '', stderr: '' }
      }
      if (args[0] === 'pip' && args[1] === 'install') {
        const venvFlag = args.indexOf('--python')
        const python = venvFlag >= 0 ? args[venvFlag + 1] : undefined
        if (python === undefined) throw new Error('missing python')
        const venv = join(python, '..', '..')
        const embed = args.find((arg) => arg.startsWith('hindsight-embed==')) ?? ''
        const api = args.find((arg) => arg.startsWith('hindsight-api==')) ?? ''
        writeFileSync(join(venv, 'hindsight.json'), JSON.stringify({ embed, api }))
        return { code: 0, stdout: '', stderr: '' }
      }
      if (args[0] === '-c') {
        return { code: 0, stdout: 'hindsight-runtime-ok', stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  }
  return { runner, calls }
}

function manager(
  rootDir: string,
  options: Partial<ConstructorParameters<typeof RuntimeManager>[0]> = {},
) {
  const fake = fakeRunner()
  const instance = new RuntimeManager({
    rootDir,
    uvPath: 'uv',
    runner: fake.runner,
    catalog: async () => [A, B],
    verifyCandidate: async () => undefined,
    now: () => new Date('2026-12-30T10:00:00.000Z'),
    ...options,
  })
  return { manager: instance, ...fake }
}

describe('Hindsight runtime manager', () => {
  it('selects the latest stable compatible pair and stages it without activating or serving', async () => {
    const root = tempDir()
    const verify = vi.fn(async (_context: RuntimeCandidateContext) => undefined)
    const candidates: RuntimeReleaseCandidate[] = [
      A,
      { ...B },
      { ...B, embed: '2.0.0', api: '2.0.0', stable: false },
      { ...B, embed: '1.3.0', api: '1.3.0', compatible: false },
    ]
    const { manager: runtime, calls } = manager(root, {
      catalog: async () => candidates,
      verifyCandidate: verify,
    })

    expect(await runtime.selectLatestStable()).toMatchObject({ embed: '1.2.0', api: '1.2.0' })
    const staged = await runtime.stageCandidate()
    expect(staged.manifest).toMatchObject({
      schemaVersion: 1,
      embed: '1.2.0',
      api: '1.2.0',
      python: '3.12',
      uv: 'uv 0.7.0',
    })
    expect(staged.manifest.checksums['venv/hindsight.json']).toMatch(/^[a-f0-9]{64}$/u)
    expect(readRuntimeManifest(staged.directory).checksums).toEqual(staged.manifest.checksums)
    expect(verify).toHaveBeenCalledTimes(1)
    const context = verify.mock.calls[0]?.[0]
    expect(context?.tempDatabaseDirectory).toContain('tmp')
    expect(context?.tempDatabaseDirectory).not.toBe(join(root, 'data'))
    expect(runtime.currentGeneration()).toBeNull()
    expect(await runtime.listGenerations()).toHaveLength(1)
    expect(calls.some((call) => call.args[0] === 'daemon')).toBe(false)
    expect(calls.some((call) => call.args.includes('hindsight-embed==1.2.0'))).toBe(true)
    expect(calls.some((call) => call.args.includes('hindsight-api==1.2.0'))).toBe(true)
    expect(
      calls.some((call) => call.args[0] === 'venv' && call.args.includes('--relocatable')),
    ).toBe(true)
  })

  it('rejects a candidate whose files no longer match the checksummed manifest', async () => {
    const root = tempDir()
    const tampered = manager(root, {
      verifyCandidate: async (context) => {
        writeFileSync(join(context.directory, 'venv', 'tampered.txt'), 'unexpected')
      },
    })
    await expect(tampered.manager.stageCandidate(A)).rejects.toMatchObject({
      code: 'checksum-mismatch',
    })
    expect(await tampered.manager.listGenerations()).toEqual([])

    const healthy = manager(root, { verifyCandidate: async () => undefined })
    const staged = await healthy.manager.stageCandidate(A)
    writeFileSync(join(staged.directory, 'venv', 'hindsight.json'), 'changed')
    await expect(healthy.manager.verifyGeneration(staged.id)).rejects.toMatchObject({
      code: 'checksum-mismatch',
    })
    await expect(
      healthy.manager.activateGeneration(staged.id, { dataDir: join(root, 'data') }),
    ).rejects.toMatchObject({ code: 'checksum-mismatch' })
  })

  it('forwards machine-local verification environment to the candidate verifier', async () => {
    const root = tempDir()
    const verify = vi.fn(async (_context: RuntimeCandidateContext) => undefined)
    const { manager: runtime } = manager(root, { verifyCandidate: verify })
    await runtime.stageCandidate(undefined, {
      env: { HINDSIGHT_API_LLM_API_KEY: 'sentinel-runtime-llm' },
    })
    expect(verify.mock.calls[0]?.[0].env).toEqual({
      HINDSIGHT_API_LLM_API_KEY: 'sentinel-runtime-llm',
    })
  })

  it('keeps a verified candidate when temporary database cleanup is briefly blocked', async () => {
    const root = tempDir()
    let held: number | undefined
    const { manager: runtime } = manager(root, {
      verifyCandidate: async (context) => {
        held = openSync(join(context.tempDatabaseDirectory, 'held.lock'), 'w')
        writeFileSync(held, 'held by the just-stopped database process')
      },
    })
    try {
      const staged = await runtime.stageCandidate(A)
      expect(staged.manifest.embed).toBe('1.0.0')
    } finally {
      if (held !== undefined) closeSync(held)
    }
  })

  it.skipIf(process.platform !== 'win32')(
    'stops detached processes whose command line references the temporary database',
    async () => {
      const directory = tempDir()
      const child = spawn(
        'cmd.exe',
        ['/D', '/S', '/C', `ping -n 60 127.0.0.1 > nul & rem ${directory}`],
        { stdio: 'ignore', windowsHide: true },
      )
      try {
        await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 500))
        await terminateProcessesReferencingDirectory(directory)
        await expect.poll(() => child.exitCode, { timeout: 10_000 }).not.toBeNull()
      } finally {
        if (child.exitCode === null) child.kill()
      }
    },
  )

  it('retains the previous working generation when a newer candidate fails verification', async () => {
    const root = tempDir()
    let failB = false
    const h = manager(root, {
      catalog: async () => [A, B],
      verifyCandidate: async (context) => {
        if (failB && context.manifest.embed === '1.2.0') {
          throw new RuntimeError(
            'candidate-failed',
            'candidate failed its temporary database check',
          )
        }
      },
    })
    const a = await h.manager.stageCandidate(A)
    const dataDir = join(root, 'data')
    await h.manager.activateGeneration(a.id, { dataDir })
    failB = true
    await expect(h.manager.stageCandidate(B)).rejects.toMatchObject({ code: 'candidate-failed' })
    expect(h.manager.currentGeneration()).toBe(a.id)
    expect((await h.manager.verifyGeneration(a.id)).manifest.embed).toBe('1.0.0')
    expect((await h.manager.listGenerations()).map((entry) => entry.manifest.embed)).toEqual([
      '1.0.0',
    ])
  })

  it('stages a newer stable pair separately and switches only after activation', async () => {
    const root = tempDir()
    const h = manager(root, { catalog: async () => [A, B] })
    const a = await h.manager.stageCandidate(A)
    const dataDir = join(root, 'data')
    await h.manager.activateGeneration(a.id, { dataDir })
    const b = await h.manager.stageCandidate()
    expect(b.manifest.embed).toBe('1.2.0')
    expect(h.manager.currentGeneration()).toBe(a.id)
    await h.manager.activateGeneration(b.id, { dataDir })
    expect(h.manager.currentGeneration()).toBe(b.id)
    expect((await h.manager.listGenerations()).map((entry) => entry.manifest.embed).sort()).toEqual(
      ['1.0.0', '1.2.0'],
    )
  })

  it('fails closed when the default verifier cannot find the staged API executable', async () => {
    const root = tempDir()
    const h = manager(root, { catalog: async () => [A], verifyCandidate: undefined })
    await expect(h.manager.stageCandidate()).rejects.toMatchObject({ code: 'candidate-failed' })
    expect(await h.manager.listGenerations()).toHaveLength(0)
  })

  it('backs up data before a schema migration and rolls runtime and data back together', async () => {
    const root = tempDir()
    const h = manager(root, { catalog: async () => [A, B] })
    const a = await h.manager.stageCandidate(A)
    const dataDir = join(root, 'data')
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(join(dataDir, 'memory.db'), 'schema-v1')
    await h.manager.activateGeneration(a.id, { dataDir })

    const b = await h.manager.stageCandidate(B)
    const activation = await h.manager.activateGeneration(b.id, { dataDir, mayMigrateSchema: true })
    expect(activation.previousGeneration).toBe(a.id)
    expect(activation.backup).toMatchObject({ runtimeGeneration: a.id, dataDir })
    writeFileSync(join(dataDir, 'memory.db'), 'schema-v2')

    const rolledBack = await h.manager.rollback()
    expect(rolledBack.generation).toBe(a.id)
    expect(h.manager.currentGeneration()).toBe(a.id)
    expect(readFileSync(join(dataDir, 'memory.db'), 'utf8')).toBe('schema-v1')
    await expect(h.manager.rollback('missing-backup')).rejects.toMatchObject({
      code: 'backup-unavailable',
    })
  })
})
