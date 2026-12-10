import { spawn } from 'node:child_process'
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  FIXTURE_SERVER_SCRIPT,
  parseFixturePort,
  readFixtureOrigin,
  serveFixtures,
} from '../validate-installer.ts'

const temporary: string[] = []

afterAll(() => {
  for (const directory of temporary.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

function fixtureHome(): string {
  const directory = mkdtempSync(join(tmpdir(), 'validate-installer-'))
  temporary.push(directory)
  return directory
}

async function waitUntil(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs)
      throw new Error('the fixture handoff did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('loopback fixture server port handoff', () => {
  it('publishes the final port only after the complete value is durable', async () => {
    const home = fixtureHome()
    const portFile = join(home, 'fixture-port-test.txt')
    const child = spawn(process.execPath, ['-e', FIXTURE_SERVER_SCRIPT], {
      env: {
        ...process.env,
        ROUTES: JSON.stringify({ index: { plugins: [] } }),
        PORT_FILE: portFile,
        PUBLISH_DELAY_MS: '1000',
      },
      stdio: 'ignore',
    })
    try {
      await waitUntil(() => existsSync(`${portFile}.tmp`))
      expect(existsSync(portFile)).toBe(false)
      await waitUntil(() => existsSync(portFile))
      const origin = readFixtureOrigin(portFile)
      const response = await fetch(`${origin}/index.json`)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ plugins: [] })
    } finally {
      child.kill()
    }
  })

  it('never exposes a half-written port while the fixture is still settling', async () => {
    const home = fixtureHome()
    const portFile = join(home, 'fixture-port-partial.txt')
    const child = spawn(process.execPath, ['-e', FIXTURE_SERVER_SCRIPT], {
      env: {
        ...process.env,
        ROUTES: JSON.stringify({ index: { plugins: [] } }),
        PORT_FILE: portFile,
        HOLD_AFTER_FIRST_DIGIT_MS: '1000',
      },
      stdio: 'ignore',
    })
    try {
      // The staging file holds one digit and the final file stays absent.
      await waitUntil(() => {
        try {
          return readFileSync(`${portFile}.tmp`, 'utf8').length === 1
        } catch {
          return false
        }
      })
      expect(existsSync(portFile)).toBe(false)
      expect(readFileSync(`${portFile}.tmp`, 'utf8')).toMatch(/^[1-9]$/u)
      await waitUntil(() => existsSync(portFile))
      expect(readFixtureOrigin(portFile)).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u)
    } finally {
      child.kill()
    }
  })
  it('serves a fixture through the parent handoff and stops its child', async () => {
    const served = serveFixtures(fixtureHome(), { index: { plugins: [] } })
    try {
      const response = await fetch(served.url)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ plugins: [] })
    } finally {
      served.stop()
    }
  })

  it('refuses a final value that is not a usable port', () => {
    const home = fixtureHome()
    for (const value of ['', 'abc', '0', '65536', '80 80', ' 80 ', '80\n']) {
      const portFile = join(
        home,
        `fixture-port-${String(value.length)}-${String(value.charCodeAt(0))}.txt`,
      )
      writeFileSync(portFile, value, 'utf8')
      expect(() => parseFixturePort(value)).toThrow(/nondecimal|out-of-range/u)
      expect(() => readFixtureOrigin(portFile)).toThrow(/nondecimal|out-of-range/u)
    }
  })

  it('reports a startup failure inside the wait bound when no port lands', () => {
    const home = fixtureHome()
    const started = Date.now()
    expect(() => readFixtureOrigin(join(home, 'fixture-port-missing.txt'), 300)).toThrow(
      /did not publish a port file in time/u,
    )
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it('stops a child that never publishes and reports the startup failure', () => {
    const home = fixtureHome()
    // A missing home directory makes the child fail before it publishes anything.
    const started = Date.now()
    expect(() => serveFixtures(join(home, 'missing'), { index: { plugins: [] } })).toThrow(
      /did not start/u,
    )
    expect(Date.now() - started).toBeLessThan(10_000)
  })
})
