import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLUSTER_ACTIVATION_MARKER,
  classifyProviderFailure,
  type HealthResult,
  HindsightSupervisor,
  type ManagedChildProcess,
  type ProcessLauncher,
  type ProcessLaunchSpec,
  STANDALONE_LOCK_FILE,
  STANDALONE_STORE_MARKER,
} from '../lib/index.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
  vi.useRealTimers()
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-supervisor-'))
  tempDirs.push(directory)
  return directory
}

interface FakeProcess extends ManagedChildProcess {
  readonly spec: ProcessLaunchSpec
  readonly kills: Array<NodeJS.Signals | number | undefined>
  readonly exitListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void>
  crash(code?: number): void
  exited: boolean
}

function fakeLauncher(onSpec?: (spec: ProcessLaunchSpec, index: number) => void): {
  launcher: ProcessLauncher
  processes: FakeProcess[]
} {
  const processes: FakeProcess[] = []
  let pid = 4000
  const launcher: ProcessLauncher = {
    launch(spec) {
      pid += 1
      onSpec?.(spec, processes.length)
      const exitListeners: FakeProcess['exitListeners'] = []
      let exited = false
      const process: FakeProcess = {
        spec,
        pid,
        kills: [],
        exitListeners,
        get exited() {
          return exited
        },
        set exited(value: boolean) {
          exited = value
        },
        kill(signal) {
          process.kills.push(signal as NodeJS.Signals | number | undefined)
          if (exited) return
          exited = true
          for (const listener of exitListeners.splice(0)) listener(0, 'SIGTERM')
        },
        onceExit(listener) {
          exitListeners.push(listener)
        },
        crash(code = 1) {
          if (exited) return
          exited = true
          for (const listener of exitListeners.splice(0)) listener(code, null)
        },
      }
      processes.push(process)
      return process
    },
  }
  return { launcher, processes }
}

const healthy: HealthResult = {
  healthy: true,
  version: '1.2.0',
  databaseConnected: true,
}

function createSupervisor(
  rootDir: string,
  options: Partial<ConstructorParameters<typeof HindsightSupervisor>[0]> = {},
) {
  const fake = fakeLauncher()
  const health = vi.fn(async (): Promise<HealthResult> => healthy)
  const supervisor = new HindsightSupervisor({
    rootDir,
    mode: 'cluster',
    port: 43_123,
    runtimeVersion: '1.2.0',
    launcher: fake.launcher,
    healthCheck: health,
    healthIntervalMs: 0,
    restartBaseDelayMs: 5,
    restartMaxDelayMs: 20,
    ...options,
  })
  return { supervisor, ...fake, health }
}

describe('Hindsight supervisor', () => {
  it('binds loopback, isolates cluster activations and never opens standalone data', async () => {
    const root = tempDir()
    const first = createSupervisor(root)
    expect(await first.supervisor.start()).toMatchObject({ state: 'ready', version: '1.2.0' })
    expect(first.processes).toHaveLength(1)
    const spec = first.processes[0]?.spec
    expect(spec?.env.HINDSIGHT_API_HOST).toBe('127.0.0.1')
    expect(spec?.env.HINDSIGHT_API_PORT).toBe('43123')
    expect(spec?.env.HINDSIGHT_API_IDLE_TIMEOUT_SECONDS).toBe('0')
    expect(spec?.env.HINDSIGHT_EMBED_IDLE_TIMEOUT_SECONDS).toBe('0')
    expect(spec?.env.HINDSIGHT_DISABLE_UPDATE_CHECK).toBe('1')
    expect(spec?.env.HINDSIGHT_EMBED_AUTO_UPDATE).toBe('0')
    expect(spec?.env.HINDSIGHT_AUTO_UPDATE).toBe('0')
    const layout = first.supervisor.storeLayout
    expect(layout?.mode).toBe('cluster')
    expect(spec?.env.HINDSIGHT_HOME).toBe(layout?.homeDir)
    expect(spec?.env.HINDSIGHT_DATA_DIR).toBe(layout?.dataDir)
    expect(layout?.dataDir).toContain(join('cluster', 'activations'))
    expect(existsSync(join(root, 'standalone'))).toBe(false)
    expect(existsSync(join(layout?.dataDir ?? '', '..', CLUSTER_ACTIVATION_MARKER))).toBe(true)

    const second = createSupervisor(root)
    await second.supervisor.start()
    expect(second.supervisor.storeLayout?.activationId).not.toBe(layout?.activationId)
    expect(second.supervisor.storeLayout?.dataDir).not.toBe(layout?.dataDir)
  })

  it.skipIf(
    spawnSync(process.env.PYTHON ?? 'python', ['--version'], { stdio: 'ignore' }).status !== 0,
  )('keeps a verified runtime tree free of Python bytecode cache files', async () => {
    const root = tempDir()
    const runtimeDirectory = join(root, 'runtime')
    mkdirSync(runtimeDirectory, { recursive: true })
    writeFileSync(join(runtimeDirectory, 'helper_mod.py'), 'VALUE = 1\n')
    const script = join(root, 'server.py')
    writeFileSync(
      script,
      [
        'import json, sys',
        'from http.server import BaseHTTPRequestHandler, HTTPServer',
        'sys.path.insert(0, sys.argv[1])',
        'import helper_mod',
        'class Handler(BaseHTTPRequestHandler):',
        '    def log_message(self, *args): pass',
        '    def do_GET(self):',
        '        body = {"version": "1.2.0"} if self.path == "/version" else {"status": "healthy", "database": "connected"}',
        '        raw = json.dumps(body).encode()',
        '        self.send_response(200)',
        '        self.send_header("content-type", "application/json")',
        '        self.send_header("content-length", str(len(raw)))',
        '        self.end_headers()',
        '        self.wfile.write(raw)',
        'HTTPServer(("127.0.0.1", int(sys.argv[2])), Handler).serve_forever()',
      ].join('\n'),
      'utf8',
    )
    const probe = createServer()
    await new Promise<void>((resolvePromise) => probe.listen(0, '127.0.0.1', resolvePromise))
    const port = (probe.address() as AddressInfo).port
    await new Promise<void>((resolvePromise) => probe.close(() => resolvePromise()))
    const supervisor = new HindsightSupervisor({
      rootDir: root,
      mode: 'cluster',
      port,
      runtimeVersion: '1.2.0',
      runtimeDirectory,
      processCommand: process.env.PYTHON ?? 'python',
      processArgs: [script, runtimeDirectory, String(port)],
      healthIntervalMs: 0,
    })
    try {
      expect(await supervisor.start()).toMatchObject({ state: 'ready' })
      expect(existsSync(join(runtimeDirectory, '__pycache__'))).toBe(false)
    } finally {
      await supervisor.stop()
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 300))
    }
  })

  it('restarts its own process with bounded exponential backoff and caps the delay', async () => {
    vi.useFakeTimers()
    const root = tempDir()
    const h = createSupervisor(root, {
      healthFailureThreshold: 1,
      restartBaseDelayMs: 100,
      restartMaxDelayMs: 250,
      startupTimeoutMs: 5,
      startupPollIntervalMs: 1,
    })
    let healthyNow = true
    h.health.mockImplementation(async () =>
      healthyNow ? healthy : { healthy: false, reason: 'health endpoint unavailable' },
    )
    await h.supervisor.start()
    expect(h.supervisor.status().state).toBe('ready')
    expect(h.processes).toHaveLength(1)

    healthyNow = false
    const firstFailure = await h.supervisor.checkHealth()
    expect(firstFailure.state).toBe('restarting')
    expect(h.processes[0]?.kills[0]).toBe('SIGTERM')
    expect(firstFailure.nextRestartAt).toBe(Date.now() + 100)
    await vi.advanceTimersByTimeAsync(99)
    expect(h.processes).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.processes).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(5)
    expect(h.supervisor.status().state).toBe('restarting')
    expect(h.supervisor.status().nextRestartAt).toBe(Date.now() + 200)
    await vi.advanceTimersByTimeAsync(200)
    expect(h.processes).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(5)
    expect(h.supervisor.status().nextRestartAt).toBe(Date.now() + 250)
    healthyNow = true
    await vi.advanceTimersByTimeAsync(250)
    expect(h.processes).toHaveLength(4)
    expect(h.supervisor.status().state).toBe('ready')
    expect(h.supervisor.status().restartAttempts).toBe(0)
  })

  it('waits for a live newly launched process to become healthy before restarting or killing it', async () => {
    vi.useFakeTimers()
    const root = tempDir()
    const h = createSupervisor(root, {
      startupTimeoutMs: 50,
      startupPollIntervalMs: 10,
      restartBaseDelayMs: 5,
    })
    let checks = 0
    h.health.mockImplementation(async () => {
      checks += 1
      return checks < 3 ? { healthy: false, reason: 'API is still warming up' } : healthy
    })
    const starting = h.supervisor.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.processes).toHaveLength(1)
    expect(h.supervisor.status().state).toBe('starting')
    expect(h.processes[0]?.kills).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(20)
    expect(await starting).toMatchObject({ state: 'ready' })
    expect(h.processes).toHaveLength(1)
    expect(h.processes[0]?.kills).toHaveLength(0)
  })

  it('classifies provider credential and quota failures without a restart loop', async () => {
    const root = tempDir()
    const h = createSupervisor(root, {
      healthCheck: async () => ({
        healthy: false,
        problem: {
          code: 'provider-quota',
          message: 'Hindsight reported an LLM provider quota failure',
        },
      }),
    })
    const started = await h.supervisor.start()
    expect(started.state).toBe('problem')
    expect(started.problem?.code).toBe('provider-quota')
    expect(started.recovery).toContain('provider credential or quota')
    expect(h.processes[0]?.kills).toHaveLength(1)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(h.processes).toHaveLength(1)
    expect(classifyProviderFailure(401, 'invalid api key')).toMatchObject({
      code: 'provider-credential',
    })
    expect(classifyProviderFailure(429, 'quota exceeded')).toMatchObject({ code: 'provider-quota' })
    expect(classifyProviderFailure(503, 'starting')).toBeUndefined()
  })

  it('refuses a foreign listener on the chosen port without spawning or terminating it', async () => {
    const root = tempDir()
    const server = createServer((_request, response) => response.end('foreign'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as AddressInfo).port
    try {
      const h = createSupervisor(root, { port })
      const status = await h.supervisor.start()
      expect(status.state).toBe('conflict')
      expect(status.reason).toContain('refusing to reuse or terminate')
      expect(h.processes).toHaveLength(0)
      expect(server.listening).toBe(true)
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error === undefined ? resolve() : reject(error))),
      )
    }
  })

  it('never reuses stale cluster data after ownership loss and re-promotion', async () => {
    const root = tempDir()
    const h = createSupervisor(root)
    await h.supervisor.start()
    const firstLayout = h.supervisor.storeLayout
    if (firstLayout === undefined) throw new Error('missing first layout')
    writeFileSync(join(firstLayout.dataDir, 'stale-memory.db'), 'stale')
    await h.supervisor.loseOwnership()
    expect(h.supervisor.storeLayout).toBeUndefined()
    await h.supervisor.start()
    const nextLayout = h.supervisor.storeLayout
    expect(nextLayout?.activationId).not.toBe(firstLayout.activationId)
    expect(nextLayout?.dataDir).not.toBe(firstLayout.dataDir)
    expect(existsSync(join(nextLayout?.dataDir ?? '', 'stale-memory.db'))).toBe(false)
    expect(readFileSync(join(firstLayout.dataDir, 'stale-memory.db'), 'utf8')).toBe('stale')
  })

  it('reopens durable standalone memory after process crash and Harness restart without a remote', async () => {
    const root = tempDir()
    let recalled: string | undefined
    const fake = fakeLauncher((spec) => {
      const memoryPath = join(spec.env.HINDSIGHT_DATA_DIR ?? '', 'memory.json')
      if (existsSync(memoryPath)) {
        recalled = (JSON.parse(readFileSync(memoryPath, 'utf8')) as { fact: string }).fact
      } else {
        writeFileSync(memoryPath, JSON.stringify({ fact: 'standalone-retained' }))
      }
    })
    const first = new HindsightSupervisor({
      rootDir: root,
      mode: 'standalone',
      port: 43_124,
      launcher: fake.launcher,
      healthCheck: async () => healthy,
      healthIntervalMs: 0,
      restartBaseDelayMs: 5,
    })
    expect((await first.start()).state).toBe('ready')
    const layout = first.storeLayout
    if (layout === undefined) throw new Error('missing standalone layout')
    expect(layout.homeDir).toBe(join(root, 'standalone', 'home'))
    expect(layout.dataDir).toBe(join(root, 'standalone', 'data'))
    expect(existsSync(join(layout.homeDir, '..', STANDALONE_STORE_MARKER))).toBe(true)
    expect(readFileSync(join(layout.dataDir, 'memory.json'), 'utf8')).toContain(
      'standalone-retained',
    )

    // Simulate an abrupt owned-process crash; the supervisor restarts on the same store.
    fake.processes[0]?.crash(137)
    expect(first.status().state).toBe('restarting')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(fake.processes).toHaveLength(2)
    expect(first.status().state).toBe('ready')
    expect(fake.processes[1]?.spec.env.HINDSIGHT_DATA_DIR).toBe(layout.dataDir)
    await first.stop()

    // A fresh Harness process reopens the same durable standalone store and recalls the fact.
    const second = new HindsightSupervisor({
      rootDir: root,
      mode: 'standalone',
      port: 43_124,
      launcher: fake.launcher,
      healthCheck: async () => healthy,
      healthIntervalMs: 0,
    })
    expect((await second.start()).state).toBe('ready')
    expect(second.storeLayout?.dataDir).toBe(layout.dataDir)
    expect(fake.processes).toHaveLength(3)
    expect(
      (JSON.parse(readFileSync(join(layout.dataDir, 'memory.json'), 'utf8')) as { fact: string })
        .fact,
    ).toBe('standalone-retained')
    expect(recalled).toBe('standalone-retained')
  })

  it('refuses corrupt, locked or unreadable standalone stores without creating an empty replacement', async () => {
    const root = tempDir()
    const initial = createSupervisor(root, { mode: 'standalone' })
    await initial.supervisor.start()
    const layout = initial.supervisor.storeLayout
    if (layout === undefined) throw new Error('missing standalone layout')
    await initial.supervisor.stop()
    const markerPath = join(root, 'standalone', STANDALONE_STORE_MARKER)
    writeFileSync(join(layout.dataDir, 'memory.db'), 'precious')
    writeFileSync(markerPath, '{corrupt')

    const corrupt = createSupervisor(root, { mode: 'standalone' })
    const corruptStatus = await corrupt.supervisor.start()
    expect(corruptStatus.state).toBe('unavailable')
    expect(corruptStatus.reason).toContain('standalone store marker is unreadable')
    expect(corruptStatus.recovery).toContain('empty replacement is never created')
    expect(corrupt.processes).toHaveLength(0)
    expect(readFileSync(markerPath, 'utf8')).toBe('{corrupt')
    expect(readFileSync(join(layout.dataDir, 'memory.db'), 'utf8')).toBe('precious')

    writeFileSync(
      markerPath,
      JSON.stringify({
        schemaVersion: 1,
        initialized: true,
        createdAt: '2026-12-30T00:00:00.000Z',
      }),
    )
    writeFileSync(join(layout.dataDir, STANDALONE_LOCK_FILE), 'locked')
    const locked = createSupervisor(root, { mode: 'standalone' })
    const lockedStatus = await locked.supervisor.start()
    expect(lockedStatus.state).toBe('unavailable')
    expect(lockedStatus.reason).toContain('locked')
    expect(locked.processes).toHaveLength(0)

    const unreadable = createSupervisor(root, {
      mode: 'standalone',
      storeProbe: async () => ({ ok: false, reason: 'unreadable', message: 'permission denied' }),
    })
    const unreadableStatus = await unreadable.supervisor.start()
    expect(unreadableStatus).toMatchObject({ state: 'unavailable', reason: 'permission denied' })
    expect(unreadable.processes).toHaveLength(0)
  })

  it('keeps standalone data detached when switching to cluster and preserves it untouched', async () => {
    const root = tempDir()
    const standalone = createSupervisor(root, { mode: 'standalone' })
    await standalone.supervisor.start()
    const standaloneLayout = standalone.supervisor.storeLayout
    if (standaloneLayout === undefined) throw new Error('missing standalone layout')
    writeFileSync(join(standaloneLayout.dataDir, 'memory.db'), 'standalone-only')
    await standalone.supervisor.switchMode('cluster')
    await standalone.supervisor.start()
    const clusterLayout = standalone.supervisor.storeLayout
    expect(clusterLayout?.mode).toBe('cluster')
    expect(clusterLayout?.dataDir).not.toBe(standaloneLayout.dataDir)
    expect(standalone.processes[1]?.spec.env.HINDSIGHT_DATA_DIR).toBe(clusterLayout?.dataDir)
    expect(standalone.processes[1]?.spec.env.HINDSIGHT_HOME).not.toBe(standaloneLayout.homeDir)
    expect(readFileSync(join(standaloneLayout.dataDir, 'memory.db'), 'utf8')).toBe(
      'standalone-only',
    )
    expect(existsSync(join(standaloneLayout.dataDir, '..', STANDALONE_STORE_MARKER))).toBe(true)
    expect(existsSync(join(clusterLayout?.dataDir ?? '', 'memory.db'))).toBe(false)
  })
})
