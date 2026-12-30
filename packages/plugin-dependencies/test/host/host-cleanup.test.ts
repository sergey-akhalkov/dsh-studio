import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as hostIndex from '../../src/host/index.ts'

const packageDir = fileURLToPath(new URL('../..', import.meta.url))

describe('Dependencies Host cleanup', () => {
  it('removes obsolete Host modules and old Host tests/fixtures', () => {
    const hostSource = readdirSync(join(packageDir, 'src', 'host')).sort()
    expect(hostSource).toEqual([
      'config.ts',
      'index.ts',
      'lifecycle.ts',
      'placement.ts',
      'prompts.ts',
      'repositories.ts',
      'runtime.ts',
      'schedule-rule.ts',
      'state.ts',
      'status-route.ts',
      'tools.ts',
    ])
    const hostTests = readdirSync(join(packageDir, 'test', 'host')).sort()
    for (const removed of [
      'check-inventory.test.ts',
      'check.test.ts',
      'fixture.ts',
      'managed-runtime.test.ts',
      'presence.test.ts',
      'routes.test.ts',
    ]) {
      expect(hostTests).not.toContain(removed)
      expect(existsSync(join(packageDir, 'test', 'host', removed))).toBe(false)
    }
    expect(hostTests).toEqual([
      'admission.test.ts',
      'config.test.ts',
      'fakes.ts',
      'host-cleanup.test.ts',
      'incidents.test.ts',
      'lifecycle.test.ts',
      'review-fixes.test.ts',
      'review-round2.test.ts',
      'schedule-rule.test.ts',
      'status.test.ts',
    ])
  })

  it('contains no old dashboard, inventory, right-sidebar, handoff, or list-route identifiers', () => {
    const forbidden = [
      'checkInventory',
      'readInventory',
      'inventory.generated',
      'api/plugins/dsh-studio-dependencies/list',
      'sidebarRightTabs',
      'sidebar.right.pane.tab',
      'PANEL_COMMAND_ID',
      'dependencies.yml',
      'handoff',
    ]
    for (const name of readdirSync(join(packageDir, 'src', 'host'))) {
      const text = readFileSync(join(packageDir, 'src', 'host', name), 'utf8').toLowerCase()
      for (const token of forbidden) {
        expect(text, `${name} contains ${token}`).not.toContain(token.toLowerCase())
      }
    }
  })

  it('exports name, inject, Config, and apply from the Host entry', () => {
    expect(hostIndex.name).toBe('@dsh-studio/plugin-dependencies')
    expect(Array.isArray(hostIndex.inject)).toBe(true)
    expect(typeof hostIndex.apply).toBe('function')
    expect(hostIndex.Config).toBeDefined()
    expect(typeof hostIndex.Config).toBe('function')
    const keys = Object.keys(hostIndex)
    expect(keys).not.toContain('checkInventory')
    expect(keys).not.toContain('readInventory')
    expect(keys).not.toContain('DEPENDENCIES_ROUTE')
  })

  it('ships no removed dashboard build artifacts in the package or setup vendor', () => {
    const legacy = [
      'check.js',
      'check.d.ts',
      'inventory.js',
      'inventory.d.ts',
      'inventory.generated.js',
      'inventory.generated.d.ts',
      'presence.js',
      'presence.d.ts',
      'routes.js',
      'routes.d.ts',
      'sources.js',
      'sources.d.ts',
      'version.js',
      'version.d.ts',
    ]
    const directories = [
      join(packageDir, 'lib'),
      join(packageDir, '..', 'setup', 'node_modules', '@dsh-studio', 'plugin-dependencies', 'lib'),
    ]
    for (const directory of directories) {
      const files = readdirSync(directory)
      for (const name of legacy) expect(files, `${directory} contains ${name}`).not.toContain(name)
    }
  })
})
