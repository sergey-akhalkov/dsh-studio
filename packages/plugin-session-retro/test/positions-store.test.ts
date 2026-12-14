import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

// One injected failure on the saved positions file. Every other read, in this
// test file and in the built plugin, passes through to the real module.
const fault = vi.hoisted(() => ({ file: '', code: '' }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const read = actual.readFileSync as unknown as (...args: unknown[]) => unknown
  return {
    ...actual,
    readFileSync: ((file: unknown, ...rest: unknown[]) => {
      if (fault.code !== '' && String(file) === fault.file) {
        throw Object.assign(new Error(`${fault.code}: resource busy or locked`), {
          code: fault.code,
        })
      }
      return read(file, ...rest)
    }) as unknown as typeof actual.readFileSync,
  }
})

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const UNTIL = '2026-12-08T00:00:00.000Z'
const CUTOFF = Date.parse(UNTIL)
const HOUR = 60 * 60 * 1000
const SESSION = 'ownerA'

interface DigestShape {
  ownerFeedback: Array<{ text: string }>
}

interface EvidenceTool {
  execute: (
    args: Record<string, unknown>,
    exec: unknown,
  ) => Promise<{ digest: string; processed: string }>
}

interface PluginModule {
  buildEvidenceTool: (query: () => unknown) => EvidenceTool
}

interface StoredPositions {
  from: string | null
  to: string
  processed: Record<string, number>
}

async function loadPlugin(): Promise<PluginModule> {
  const file = join(packageDir, 'lib', 'index.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  return (await import(pathToFileURL(file).href)) as unknown as PluginModule
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  fault.file = ''
  fault.code = ''
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'session-retro-positions-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

function event(seq: number, type: string, time: number, data: Record<string, unknown>) {
  return { sessionId: SESSION, seq, type, time, surface: 'current', data }
}

function ownerMessage(seq: number, time: number, text: string) {
  return event(seq, 'user/message', time, {
    source: { kind: 'user' },
    content: [{ type: 'text', text }],
  })
}

describe('session-retro evidence positions', () => {
  it('keeps the saved positions when a re-collection cannot read them', async () => {
    const plugin = await loadPlugin()
    const root = await tempRepo()
    const header = { version: 4, id: SESSION, cwd: root, createdAt: CUTOFF - 2 * 24 * HOUR }
    const events = [
      event(1, 'turn/start', CUTOFF - 4 * HOUR, { turn: 1 }),
      ownerMessage(2, CUTOFF - 4 * HOUR, 'Published observation'),
      event(3, 'turn/end', CUTOFF - 3 * HOUR, { turn: 1, reason: { kind: 'completed' } }),
    ]
    const query = {
      listSessions: async () => [{ header, live: false, persisted: true }],
      listEvents: async () => events,
      readSession: async () => ({ session: header, inheritedEventCount: 0, events }),
    }
    const tool = plugin.buildEvidenceTool(() => query)
    const directory = join(root, '.dsh', 'session-retro')
    const positionsFile = (): string => {
      const names = readdirSync(directory).filter(
        (name) => name.startsWith('positions-') && name.endsWith('.json'),
      )
      expect(names).toHaveLength(1)
      return join(directory, names[0] ?? '')
    }
    const stored = (): StoredPositions =>
      JSON.parse(readFileSync(positionsFile(), 'utf8')) as StoredPositions
    const ownerTexts = (digest: string): string[] =>
      (JSON.parse(digest) as DigestShape).ownerFeedback.map((entry) => entry.text)

    // The first collection of a pending window: preflight had no positions yet.
    const first = await tool.execute({ until: UNTIL, root }, {})
    expect(JSON.parse(first.processed)).toEqual({ [SESSION]: 3 })
    const collected = stored()
    expect(collected).toMatchObject({ from: null, to: UNTIL, processed: { [SESSION]: 3 } })
    expect(ownerTexts(first.digest)).toEqual(['Published observation'])

    // The session resumed inside the same frozen window.
    events.push(
      event(4, 'turn/start', CUTOFF - 2 * HOUR, { turn: 2 }),
      ownerMessage(5, CUTOFF - 2 * HOUR, 'New observation'),
      event(6, 'turn/end', CUTOFF - HOUR, { turn: 2, reason: { kind: 'completed' } }),
    )

    // One transient EBUSY must stop the collection with its reason and leave
    // the saved positions for the retry, not treat the file as a first
    // collection and overwrite it.
    fault.file = positionsFile()
    fault.code = 'EBUSY'
    let stopped: unknown
    try {
      await tool.execute({ until: UNTIL, root, processed: collected.processed }, {})
    } catch (error) {
      stopped = error
    }
    fault.file = ''
    fault.code = ''
    expect(stopped).toBeInstanceOf(Error)
    expect((stopped as Error).message).toContain('could not be read')
    expect((stopped as Error).message).toContain('EBUSY')
    expect(stored()).toEqual(collected)

    // The next digest starts from the saved positions: only the new message.
    const next = await tool.execute({ until: UNTIL, root, processed: collected.processed }, {})
    expect(ownerTexts(next.digest)).toEqual(['New observation'])
    expect(stored().processed).toEqual({ [SESSION]: 6 })

    // A positions file that cannot be parsed also stops the collection and is
    // left untouched instead of being replaced.
    writeFileSync(positionsFile(), 'not json\n', 'utf8')
    let unreadable: unknown
    try {
      await tool.execute({ until: UNTIL, root }, {})
    } catch (error) {
      unreadable = error
    }
    expect(unreadable).toBeInstanceOf(Error)
    expect((unreadable as Error).message).toContain('unreadable')
    expect(readFileSync(positionsFile(), 'utf8')).toBe('not json\n')
  })
})
