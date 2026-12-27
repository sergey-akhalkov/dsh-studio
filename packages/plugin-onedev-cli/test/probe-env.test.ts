import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { probeEnv } from '../src/host/process.js'

const previous = new Map<string, string | undefined>()
const keys = [
  'onedev_server_url',
  'ONEDEV_ACCESS_TOKEN',
  'Onedev_Trust_Certs_File',
  'PAGER',
  'XDG_CONFIG_HOME',
]

function setEnvironment(values: Readonly<Record<string, string | undefined>>): void {
  for (const key of keys) if (!previous.has(key)) previous.set(key, process.env[key])
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

afterEach(() => {
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  previous.clear()
})

describe('OneDev CLI probe environment', () => {
  it('strips mixed-case ambient credentials, pins XDG, and adds only saved overrides', () => {
    setEnvironment({
      onedev_server_url: 'https://ambient.example.com',
      ONEDEV_ACCESS_TOKEN: 'ambient-token',
      Onedev_Trust_Certs_File: '/ambient/ca.pem',
      PAGER: 'less',
      XDG_CONFIG_HOME: '/alternate/xdg',
    })
    const saved = {
      serverUrl: 'https://saved.example.com',
      accessToken: 'saved-token',
      trustCertsFile: '/saved/ca.pem',
    }
    const env = probeEnv('win32', saved)
    expect(env.ONEDEV_SERVER_URL).toBe('https://saved.example.com')
    expect(env.ONEDEV_ACCESS_TOKEN).toBe('saved-token')
    expect(env.ONEDEV_TRUST_CERTS_FILE).toBe('/saved/ca.pem')
    expect(env.XDG_CONFIG_HOME).toBe(join(homedir(), '.config'))
    expect(env.PAGER).toBeUndefined()
    expect(env.NO_COLOR).toBe('1')
    expect(env.CLICOLOR).toBe('0')
    expect(env.onedev_server_url).toBeUndefined()
    expect(env.Onedev_Trust_Certs_File).toBeUndefined()

    expect(process.env.onedev_server_url).toBe('https://ambient.example.com')
    expect(process.env.ONEDEV_ACCESS_TOKEN).toBe('ambient-token')
    expect(process.env.Onedev_Trust_Certs_File).toBe('/ambient/ca.pem')
    expect(process.env.XDG_CONFIG_HOME).toBe('/alternate/xdg')
    expect(process.env.PAGER).toBe('less')
  })

  it('leaves absent overrides unset so tod config-file fallback remains eligible', () => {
    setEnvironment({
      onedev_server_url: 'https://ambient.example.com',
      ONEDEV_ACCESS_TOKEN: 'ambient-token',
      Onedev_Trust_Certs_File: '/ambient/ca.pem',
      XDG_CONFIG_HOME: '/alternate/xdg',
    })
    const env = probeEnv('linux', { accessToken: 'saved-token' })
    expect(env.ONEDEV_SERVER_URL).toBeUndefined()
    expect(env.ONEDEV_ACCESS_TOKEN).toBe('saved-token')
    expect(env.ONEDEV_TRUST_CERTS_FILE).toBeUndefined()
    expect(env.XDG_CONFIG_HOME).toBe(join(homedir(), '.config'))

    const fallback = probeEnv('linux')
    expect(fallback.ONEDEV_SERVER_URL).toBeUndefined()
    expect(fallback.ONEDEV_ACCESS_TOKEN).toBeUndefined()
    expect(fallback.ONEDEV_TRUST_CERTS_FILE).toBeUndefined()
    expect(process.env.ONEDEV_ACCESS_TOKEN).toBe('ambient-token')
  })
})
