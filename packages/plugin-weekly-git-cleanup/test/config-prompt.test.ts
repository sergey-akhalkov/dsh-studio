import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../lib/config.js'
import { REGISTRY_PLACEHOLDER, renderPrompt, TASK_MARKER, TEMPLATE_VERSION } from '../lib/prompt.js'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const asset = readFileSync(join(packageDir, 'assets', 'weekly-cleanup.md'), 'utf8')

describe('weekly-git-cleanup config', () => {
  it('uses the documented defaults and effective registry path', () => {
    const dshHome = join('virtual-home', 'dsh')
    const home = join('virtual-home', 'user')
    const options = resolveConfig({}, { DSH_HOME: dshHome }, home)
    expect(options).toEqual({
      weekday: 1,
      time: '04:00:00',
      timeZone: 'Europe/Moscow',
      workspaceRegistryFile: join(dshHome, 'storages', 'workspace.json'),
    })
  })

  it('normalizes time and accepts explicit session and registry values', () => {
    const registry = resolve('virtual-registry', 'workspace.json')
    const options = resolveConfig(
      {
        weekday: 7,
        time: '23:05',
        timeZone: 'Asia/Shanghai',
        cwd: join('virtual-work', 'demo'),
        agentPreset: 'standard',
        workspaceRegistryFile: registry,
      },
      {},
      join('virtual-home', 'user'),
    )
    expect(options).toEqual({
      weekday: 7,
      time: '23:05:00',
      timeZone: 'Asia/Shanghai',
      cwd: join('virtual-work', 'demo'),
      agentPreset: 'standard',
      workspaceRegistryFile: registry,
    })
  })

  it.each([
    { weekday: 0 },
    { weekday: 8 },
    { weekday: 1.5 },
    { time: '24:00' },
    { time: '4:00' },
    { timeZone: 'Mars/Olympus' },
    { cwd: '   ' },
    { agentPreset: 3 },
    { workspaceRegistryFile: 'relative/workspace.json' },
  ])('rejects invalid config %j', (raw) => {
    expect(() => resolveConfig(raw)).toThrow(/weekly-git-cleanup/)
  })
})

describe('weekly-git-cleanup prompt asset', () => {
  it('ships the owner prompt without a Workflows path and keeps the worktree protection', () => {
    expect(TEMPLATE_VERSION).toBe(3)
    expect(asset.startsWith(TASK_MARKER)).toBe(true)
    expect(asset).toContain(REGISTRY_PLACEHOLDER)
    expect(asset).toContain('`.agents/worktrees/`')
    expect(asset).toContain('Не удаляй их автоматически')
    expect(asset).not.toMatch(/\.dsh\/workflows/u)
    expect(asset).not.toMatch(/workflows/iu)
    expect(asset).not.toContain('review snapshots')
  })

  it('resolves Workspace directories through the current registry environments', () => {
    expect(asset).toContain('`unit.version` равен `3`')
    expect(asset).toContain('`defaultEnvironmentId`')
    expect(asset).toContain('`tables.environments`')
    expect(asset).toContain('`kind` = `dir`')
    expect(asset).toContain('первый — основной каталог')
    expect(asset).not.toContain('`tables.workspaces` с полем `path`')
  })

  it('does not treat an empty branch reflog as unknown age', () => {
    expect(asset).toContain(
      'Для ветки без worktree подтверждённая последняя активность — дата tip-коммита',
    )
    expect(asset).toContain('Пустой или отсутствующий reflog ветки не делает возраст неизвестным')
    expect(asset).toContain('`pack-refs`')
    expect(asset).toContain('не используй время файлов `.git/logs` или `.git/refs`')
  })

  it('renders the effective Workspace registry path without leaving a placeholder', () => {
    const registry = join('virtual-home', 'storages', 'workspace.json')
    const rendered = renderPrompt(asset, registry)
    expect(rendered).toContain(registry)
    expect(rendered).not.toContain(REGISTRY_PLACEHOLDER)
    expect(rendered.startsWith(TASK_MARKER)).toBe(true)
  })

  it('fails closed when the marker, placeholder, or path is missing', () => {
    const registry = join('virtual', 'w.json')
    expect(() => renderPrompt(asset.replace(TASK_MARKER, ''), registry)).toThrow(/marker/)
    expect(() => renderPrompt(asset.replace(REGISTRY_PLACEHOLDER, 'fixed'), registry)).toThrow(
      /placeholder/,
    )
    expect(() => renderPrompt(asset, '   ')).toThrow(/empty/)
  })
})
