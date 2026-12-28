import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Config, DEFAULT_FORCE_WORKTREE_DAYS, resolveConfig } from '../lib/config.js'
import {
  FORCE_WORKTREE_DAYS_PLACEHOLDER,
  REGISTRY_PLACEHOLDER,
  renderPrompt,
  TASK_MARKER,
  TEMPLATE_VERSION,
} from '../lib/prompt.js'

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
      forceWorktreeDays: 28,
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
        forceWorktreeDays: 14,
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
      forceWorktreeDays: 14,
    })
  })

  it('reads the volatile force-worktree threshold and exposes its schema default', () => {
    expect(resolveConfig({ forceWorktreeDays: { get: () => 14 } }).forceWorktreeDays).toBe(14)
    expect(DEFAULT_FORCE_WORKTREE_DAYS).toBe(28)
    expect(Config({}).forceWorktreeDays.get()).toBe(28)
    expect(Config({ forceWorktreeDays: 14 }).forceWorktreeDays.get()).toBe(14)
    expect(() => Config({ forceWorktreeDays: 0 })).toThrow()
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
    { forceWorktreeDays: 0 },
    { forceWorktreeDays: 366 },
    { forceWorktreeDays: 1.5 },
    { forceWorktreeDays: '28' },
  ])('rejects invalid config %j', (raw) => {
    expect(() => resolveConfig(raw)).toThrow(/weekly-git-cleanup/)
  })
})

describe('weekly-git-cleanup prompt asset', () => {
  it('ships the owner prompt without a Workflows path and keeps the worktree protection', () => {
    expect(TEMPLATE_VERSION).toBe(4)
    expect(asset.startsWith(TASK_MARKER)).toBe(true)
    expect(asset).toContain(REGISTRY_PLACEHOLDER)
    expect(asset).toContain(FORCE_WORKTREE_DAYS_PLACEHOLDER)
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

  it('authorizes forced removal only for stale unprotected linked worktrees', () => {
    expect(asset).toContain('Принудительное удаление старых worktrees')
    expect(asset).toContain('`git worktree remove --force -- <path>`')
    expect(asset).toContain('только с одним `--force`')
    expect(asset).toContain('Никогда не удаляй принудительно')
    expect(asset).toContain('worktree из `.agents/worktrees/`')
    expect(asset).toContain('основной checkout')
    expect(asset).toContain('worktree, заблокированный Git')
    expect(asset).toContain('Ветку, которая не merged, не удаляй')
  })

  it('renders the effective Workspace registry path and worktree threshold', () => {
    const registry = join('virtual-home', 'storages', 'workspace.json')
    const rendered = renderPrompt(asset, registry, 14)
    expect(rendered).toContain(registry)
    expect(rendered).toContain('не менее 14 дней для worktree')
    expect(rendered).not.toContain(REGISTRY_PLACEHOLDER)
    expect(rendered).not.toContain(FORCE_WORKTREE_DAYS_PLACEHOLDER)
    expect(rendered.startsWith(TASK_MARKER)).toBe(true)
  })

  it('fails closed when the marker, placeholder, or path is missing', () => {
    const registry = join('virtual', 'w.json')
    expect(() => renderPrompt(asset.replace(TASK_MARKER, ''), registry, 28)).toThrow(/marker/)
    expect(() => renderPrompt(asset.replace(REGISTRY_PLACEHOLDER, 'fixed'), registry, 28)).toThrow(
      /placeholder/,
    )
    expect(() =>
      renderPrompt(asset.replaceAll(FORCE_WORKTREE_DAYS_PLACEHOLDER, 'fixed'), registry, 28),
    ).toThrow(/placeholder/)
    expect(() => renderPrompt(asset, '   ', 28)).toThrow(/empty/)
    expect(() => renderPrompt(asset, registry, 0)).toThrow(/positive integer/)
  })
})
