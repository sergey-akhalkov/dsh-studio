import { createSocket } from 'node:dgram'
import { mkdtempSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/host/index.js'

interface FakeHost {
  readonly ctx: Context
  readonly info: string[]
  readonly warn: string[]
  readonly disposers: (() => void)[]
  readonly sections: { readonly name: string; readonly text: string }[]
}

function fakeHost(): FakeHost {
  const info: string[] = []
  const warn: string[] = []
  const disposers: (() => void)[] = []
  const sections: { readonly name: string; readonly text: string }[] = []
  const services: Record<string, unknown> = {
    sessions: { get: () => undefined },
    sessionController: {},
    sessionTitle: { get: () => undefined },
    systemPrompt: {
      section: (section: { readonly name: string; readonly text: string }) => {
        sections.push(section)
        return () => undefined
      },
    },
  }
  const ctx = {
    logger: (name: string) => {
      void name
      return {
        info: (message: string) => info.push(message),
        warn: (message: string) => warn.push(message),
        debug: () => undefined,
        error: (message: string) => warn.push(message),
      }
    },
    get: (name: string) => services[name],
    on: () => undefined,
    plugin: (
      plugin: { readonly apply?: (scope: unknown, config?: unknown) => void },
      config?: unknown,
    ) => {
      plugin.apply?.(ctx, config)
      return Object.assign(Promise.resolve(), {
        update: (next: unknown) => {
          plugin.apply?.(ctx, next)
          return Promise.resolve()
        },
      })
    },
    effect: (execute: () => (() => void) | undefined) => {
      const disposer = execute()
      if (typeof disposer === 'function') disposers.push(disposer)
    },
  } as unknown as Context
  return { ctx, info, warn, disposers, sections }
}

function freeTcpPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        reject(new Error('no TCP port'))
        return
      }
      const port = address.port
      server.close(() => resolve(port))
    })
  })
}

function freeUdpPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const socket = createSocket('udp4')
    socket.once('error', reject)
    socket.bind(0, '0.0.0.0', () => {
      const port = socket.address().port
      socket.close(() => resolve(port))
    })
  })
}

function canConnect(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    let settled = false
    const finish = (value: boolean): void => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(300, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    setTimeout(() => finish(false), 500)
  })
}

const previousHome = process.env.DSH_HOME

afterEach(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
})

describe('telegram plugin entry point', () => {
  it('starts a joinable agent when enabled without Telegram credentials', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-telegram-join-'))
    process.env.DSH_HOME = home
    const joinPort = await freeTcpPort()
    const discoveryPort = await freeUdpPort()
    const names = [
      'DSH_TELEGRAM_MESH_PORT',
      'DSH_TELEGRAM_MESH_DISCOVERY_PORT',
      'DSH_TELEGRAM_MESH_JOIN_PORT',
    ] as const
    const previous = names.map((name) => process.env[name])
    process.env.DSH_TELEGRAM_MESH_PORT = String(await freeTcpPort())
    process.env.DSH_TELEGRAM_MESH_DISCOVERY_PORT = String(discoveryPort)
    process.env.DSH_TELEGRAM_MESH_JOIN_PORT = String(joinPort)
    const host = fakeHost()
    try {
      apply(host.ctx, {})
      const deadline = Date.now() + 3000
      while (!(await canConnect(joinPort))) {
        if (Date.now() > deadline) throw new Error('join endpoint did not start listening')
        await new Promise<void>((resolve) => setTimeout(resolve, 25))
      }
      expect(host.warn).toEqual([])
      expect(host.sections).toEqual([])
    } finally {
      for (const disposer of host.disposers) disposer()
      names.forEach((name, index) => {
        const value = previous[index]
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      })
    }
  })

  it('stays inert when disabled', () => {
    const host = fakeHost()
    apply(host.ctx, { enabled: false })
    expect(host.info.some((line) => line.includes('disabled by configuration'))).toBe(true)
    expect(host.warn).toEqual([])
  })
})
