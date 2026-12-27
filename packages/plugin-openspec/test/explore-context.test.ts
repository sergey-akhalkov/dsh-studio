import { createHash } from 'node:crypto'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseDocument } from 'yaml'
import {
  EXPLORE_CONTEXT_END,
  EXPLORE_CONTEXT_START,
  ensureExploreContext,
} from '../src/host/explore-context.ts'

const GUIDANCE = [
  '## DSH Explore collaboration',
  'This applies only to official OpenSpec Explore.',
  'The lead and Codex contribute to one evidence-based draft.',
].join('\n')

const tempDirs: string[] = []

function setup(
  content?: string,
  fileName = 'config.yaml',
): {
  workspace: string
  cacheDir: string
  configPath: string
} {
  const root = mkdtempSync(join(tmpdir(), 'dsh-openspec-context-'))
  tempDirs.push(root)
  const workspace = join(root, 'project')
  const cacheDir = join(root, 'cache')
  mkdirSync(join(workspace, 'openspec'), { recursive: true })
  const configPath = join(workspace, 'openspec', fileName)
  if (content !== undefined) writeFileSync(configPath, content)
  return { workspace, cacheDir, configPath }
}

function decodedContext(path: string): string | undefined {
  const doc = parseDocument(readFileSync(path, 'utf8'))
  const value = doc.get('context', true)
  if (value === null || typeof value !== 'object' || !('value' in value)) return undefined
  return typeof value.value === 'string' ? value.value : undefined
}

function backups(cacheDir: string): string[] {
  const root = join(cacheDir, 'project-context')
  const result: string[] = []
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.yaml')) result.push(path)
    }
  }
  try {
    walk(root)
  } catch {
    return []
  }
  return result
}

function metadataDirectory(workspace: string, configPath: string, cacheDir: string): string {
  const workspaceKey = createHash('sha256')
    .update(realpathSync.native(workspace))
    .digest('hex')
    .slice(0, 16)
  const configKey = createHash('sha256')
    .update(realpathSync.native(configPath))
    .digest('hex')
    .slice(0, 16)
  return join(cacheDir, 'project-context', workspaceKey, configKey)
}

function directoryLink(target: string, link: string): void {
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('managed OpenSpec Explore context', () => {
  it('inserts one managed block into existing context, backs up the original, and is idempotent', async () => {
    const original = [
      '# project config',
      'schema: spec-driven # keep',
      'context: | # context comment',
      '  User context line.',
      '',
      '  - user bullet',
      'rules:',
      '  tasks:',
      '    - Keep user rules',
      '',
    ].join('\n')
    const { workspace, cacheDir, configPath } = setup(original)
    const first = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(first.status).toBe('updated')
    expect(first.backupPath).toBeDefined()
    expect(readFileSync(first.backupPath ?? '')).toEqual(Buffer.from(original))
    const text = readFileSync(configPath, 'utf8')
    expect(text).toContain('# project config')
    expect(text).toContain('schema: spec-driven # keep')
    expect(text).toContain('context: | # context comment')
    expect(text).toContain('    - Keep user rules')
    const context = decodedContext(configPath) ?? ''
    expect(context.startsWith('User context line.\n\n- user bullet\n')).toBe(true)
    expect(context).toContain(EXPLORE_CONTEXT_START)
    expect(context).toContain('policy-revision: 1')
    expect(context).toContain(EXPLORE_CONTEXT_END)
    expect(context).toContain('The lead and Codex contribute to one evidence-based draft.')
    expect(backups(cacheDir)).toHaveLength(1)
    const before = readFileSync(configPath)
    const second = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(second.status).toBe('unchanged')
    expect(readFileSync(configPath)).toEqual(before)
    expect(backups(cacheDir)).toHaveLength(1)
  })

  it('adds context when the YAML field is absent and preserves unrelated fields and comments', async () => {
    const original = [
      '# top',
      'schema: spec-driven',
      '',
      '# keep this',
      'rules:',
      '  proposal:',
      '    - Keep it short',
      '',
    ].join('\n')
    const { workspace, cacheDir, configPath } = setup(original)
    const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(result.status).toBe('updated')
    const text = readFileSync(configPath, 'utf8')
    expect(text).toContain('# top')
    expect(text).toContain('# keep this')
    expect(text).toContain('    - Keep it short')
    expect(text).toMatch(/context: \|/u)
    expect(decodedContext(configPath)).toContain(EXPLORE_CONTEXT_START)
    expect(backups(cacheDir)).toHaveLength(1)
  })

  it('supports quoted and folded scalar styles while preserving decoded user content', async () => {
    for (const original of [
      'schema: spec-driven\ncontext: "Hello world"\n',
      'schema: spec-driven\ncontext: >\n  Hello folded\n  world\n',
    ]) {
      const { workspace, cacheDir, configPath } = setup(original)
      const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
      expect(result.status).toBe('updated')
      const context = decodedContext(configPath) ?? ''
      expect(context).toContain('Hello')
      expect(context).toContain(EXPLORE_CONTEXT_START)
      expect(readFileSync(configPath, 'utf8')).toContain('schema: spec-driven')
    }
  })

  it('uses config.yml only when config.yaml is absent and honors config.yaml precedence', async () => {
    const yml = setup('schema: spec-driven\ncontext: |\n  YML text\n', 'config.yml')
    expect(
      (await ensureExploreContext(yml.workspace, { guidance: GUIDANCE, cacheDir: yml.cacheDir }))
        .status,
    ).toBe('updated')
    expect(decodedContext(yml.configPath)).toContain('YML text')
    expect(() => readFileSync(join(yml.workspace, 'openspec', 'config.yaml'))).toThrow()

    const both = setup('schema: spec-driven\ncontext: |\n  YAML text\n')
    writeFileSync(
      join(both.workspace, 'openspec', 'config.yml'),
      'schema: spec-driven\ncontext: |\n  YML text\n',
    )
    const ymlBefore = readFileSync(join(both.workspace, 'openspec', 'config.yml'))
    expect(
      (await ensureExploreContext(both.workspace, { guidance: GUIDANCE, cacheDir: both.cacheDir }))
        .status,
    ).toBe('updated')
    expect(decodedContext(both.configPath)).toContain('YAML text')
    expect(readFileSync(join(both.workspace, 'openspec', 'config.yml'))).toEqual(ymlBefore)
  })

  it('preserves BOM, CRLF, comments, and trailing content', async () => {
    const original =
      '\uFEFFschema: spec-driven\r\ncontext: |\r\n  Hello\r\n  World\r\n# trailing\r\nrules: {}\r\n'
    const { workspace, cacheDir, configPath } = setup(original)
    const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(result.status).toBe('updated')
    const bytes = readFileSync(configPath)
    expect(bytes[0]).toBe(0xef)
    expect(bytes[1]).toBe(0xbb)
    expect(bytes[2]).toBe(0xbf)
    const text = bytes.toString('utf8')
    expect(text).toContain('# trailing')
    expect(text).toContain('\r\n')
    expect(text).toContain('Hello\r\n  World')
    expect(decodedContext(configPath)).toContain(EXPLORE_CONTEXT_START)
  })

  it('reports missing root/config and invalid YAML without writing', async () => {
    const empty = setup()
    expect(
      (
        await ensureExploreContext(empty.workspace, {
          guidance: GUIDANCE,
          cacheDir: empty.cacheDir,
        })
      ).status,
    ).toBe('skipped')
    const noConfig = setup()
    rmSync(join(noConfig.workspace, 'openspec', 'config.yaml'), { force: true })
    expect(
      (
        await ensureExploreContext(noConfig.workspace, {
          guidance: GUIDANCE,
          cacheDir: noConfig.cacheDir,
        })
      ).status,
    ).toBe('skipped')
    const invalid = setup('schema: [unterminated\n')
    const before = readFileSync(invalid.configPath)
    const result = await ensureExploreContext(invalid.workspace, {
      guidance: GUIDANCE,
      cacheDir: invalid.cacheDir,
    })
    expect(result.status).toBe('error')
    expect(readFileSync(invalid.configPath)).toEqual(before)
    expect(backups(invalid.cacheDir)).toHaveLength(0)
  })

  it('updates only a recognized policy block and detects manual edits', async () => {
    const { workspace, cacheDir, configPath } = setup(
      'schema: spec-driven\ncontext: |\n  User text\n',
    )
    expect((await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })).status).toBe(
      'updated',
    )
    const firstBlock = decodedContext(configPath)?.slice(
      decodedContext(configPath)?.indexOf(EXPLORE_CONTEXT_START),
    )
    const v2 = GUIDANCE.replace('one evidence-based draft', 'one reviewed draft')
    const updated = await ensureExploreContext(workspace, { guidance: v2, cacheDir })
    expect(updated.status).toBe('updated')
    const afterUpdate = decodedContext(configPath) ?? ''
    expect(afterUpdate).toContain('User text')
    expect(afterUpdate).toContain('one reviewed draft')
    expect(afterUpdate).not.toContain('one evidence-based draft')
    expect(afterUpdate.match(new RegExp(EXPLORE_CONTEXT_START, 'gu'))).toHaveLength(1)
    expect(firstBlock).toBeDefined()
    const current = readFileSync(configPath, 'utf8')
    writeFileSync(configPath, current.replace('one reviewed draft', 'manually changed'))
    const before = readFileSync(configPath)
    const conflict = await ensureExploreContext(workspace, { guidance: v2, cacheDir })
    expect(conflict.status).toBe('error')
    expect(readFileSync(configPath)).toEqual(before)
  })

  it('rejects duplicate markers and oversized source/config context', async () => {
    const duplicate = setup(
      `schema: spec-driven\ncontext: |\n  ${EXPLORE_CONTEXT_START}\n  a\n  ${EXPLORE_CONTEXT_START}\n  ${EXPLORE_CONTEXT_END}\n`,
    )
    const before = readFileSync(duplicate.configPath)
    expect(
      (
        await ensureExploreContext(duplicate.workspace, {
          guidance: GUIDANCE,
          cacheDir: duplicate.cacheDir,
        })
      ).status,
    ).toBe('error')
    expect(readFileSync(duplicate.configPath)).toEqual(before)
    const huge = setup(`schema: spec-driven\ncontext: |\n  ${'x'.repeat(50_001)}\n`)
    const hugeBefore = readFileSync(huge.configPath)
    expect(
      (await ensureExploreContext(huge.workspace, { guidance: GUIDANCE, cacheDir: huge.cacheDir }))
        .status,
    ).toBe('error')
    expect(readFileSync(huge.configPath)).toEqual(hugeBefore)
    const oversized = setup(`schema: spec-driven\n# ${'x'.repeat(1024 * 1024)}\n`)
    const oversizedBefore = readFileSync(oversized.configPath)
    expect(
      (
        await ensureExploreContext(oversized.workspace, {
          guidance: GUIDANCE,
          cacheDir: oversized.cacheDir,
        })
      ).status,
    ).toBe('error')
    expect(readFileSync(oversized.configPath)).toEqual(oversizedBefore)
  })

  it('stores content-addressed backups with the exact original bytes', async () => {
    const original = 'schema: spec-driven\ncontext: |\n  User text\n'
    const { workspace, cacheDir } = setup(original)
    const first = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    const digest = createHash('sha256').update(Buffer.from(original)).digest('hex')
    expect(first.backupPath?.endsWith(`${digest}.yaml`)).toBe(true)
    expect(readFileSync(first.backupPath ?? '')).toEqual(Buffer.from(original))
    const second = await ensureExploreContext(workspace, {
      guidance: GUIDANCE.replace('draft', 'revised draft'),
      cacheDir,
    })
    expect(second.status).toBe('updated')
    expect(backups(cacheDir)).toHaveLength(2)
    expect(statSync(first.backupPath ?? '').isFile()).toBe(true)
  })

  it('reuses a matching content-addressed backup without overwriting it', async () => {
    const original = 'schema: spec-driven\ncontext: |\n  User text\n'
    const { workspace, cacheDir, configPath } = setup(original)
    const first = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(first.status).toBe('updated')
    const backup = readFileSync(first.backupPath ?? '')
    writeFileSync(configPath, original)
    const again = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(again.status).toBe('updated')
    expect(again.backupPath).toBe(first.backupPath)
    expect(backups(cacheDir)).toHaveLength(1)
    expect(readFileSync(first.backupPath ?? '')).toEqual(backup)
  })

  it('rejects unsupported YAML constructs without writing', async () => {
    for (const original of [
      'x: &shared hello\ncontext: *shared\n',
      'context: !secret hello\n',
      'base: &base\n  a: b\ncontext:\n  <<: *base\n',
      'context: null\n',
      'context: a\ncontext: b\n',
      'schema: [unterminated\n',
    ]) {
      const { workspace, cacheDir, configPath } = setup(original)
      const before = readFileSync(configPath)
      const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
      expect(result.status).toBe('error')
      expect(readFileSync(configPath)).toEqual(before)
    }
  })

  it('refuses markers without matching ownership metadata', async () => {
    const { workspace, cacheDir, configPath } = setup('schema: spec-driven\n')
    expect((await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })).status).toBe(
      'updated',
    )
    rmSync(join(metadataDirectory(workspace, configPath, cacheDir), 'meta.json'))
    const before = readFileSync(configPath)
    const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(result.status).toBe('error')
    expect(result.message).toMatch(/ownership metadata/u)
    expect(readFileSync(configPath)).toEqual(before)
  })

  it('does not replace the config when ownership metadata is unusable', async () => {
    const { workspace, cacheDir, configPath } = setup('schema: spec-driven\n')
    mkdirSync(join(metadataDirectory(workspace, configPath, cacheDir), 'meta.json'), {
      recursive: true,
    })
    const before = readFileSync(configPath)
    const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(result.status).toBe('error')
    expect(result.message).toMatch(/ownership metadata could not be read/u)
    expect(readFileSync(configPath)).toEqual(before)
  })

  it('does not replace the config when the content-addressed backup is corrupt', async () => {
    const original = 'schema: spec-driven\ncontext: |\n  User text\n'
    const { workspace, cacheDir, configPath } = setup(original)
    const digest = createHash('sha256').update(Buffer.from(original)).digest('hex')
    const backupsDirectory = join(metadataDirectory(workspace, configPath, cacheDir), 'backups')
    mkdirSync(backupsDirectory, { recursive: true })
    writeFileSync(join(backupsDirectory, `${digest}.yaml`), 'corrupt backup')
    const before = readFileSync(configPath)
    const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(result.status).toBe('error')
    expect(result.message).toMatch(/backup could not be written/u)
    expect(readFileSync(configPath)).toEqual(before)
  })

  it('does not publish after cancellation', async () => {
    const original = 'schema: spec-driven\n'
    const { workspace, cacheDir, configPath } = setup(original)
    const controller = new AbortController()
    controller.abort()
    const before = readFileSync(configPath)
    const result = await ensureExploreContext(workspace, {
      guidance: GUIDANCE,
      cacheDir,
      signal: controller.signal,
    })
    expect(result.status).toBe('error')
    expect(result.message).toMatch(/cancelled or timed out/u)
    expect(readFileSync(configPath)).toEqual(before)
  })

  it('stops before replacement when cancellation arrives during backup or publication', async () => {
    for (const mode of ['backup', 'publication'] as const) {
      const original = 'schema: spec-driven\ncontext: |\n  User text\n'
      const { workspace, cacheDir, configPath } = setup(original)
      let trigger = (): boolean => false
      const signal = {
        get aborted() {
          return trigger()
        },
      } as unknown as AbortSignal
      trigger =
        mode === 'backup'
          ? () => backups(cacheDir).length > 0
          : () =>
              readdirSync(join(workspace, 'openspec')).some(
                (name) => name.startsWith('.config.yaml.dsh-') && name.endsWith('.tmp'),
              )
      const result = await ensureExploreContext(workspace, {
        guidance: GUIDANCE,
        cacheDir,
        signal,
      })
      expect(result.status).toBe('error')
      expect(result.message).toMatch(/cancelled or timed out/u)
      expect(readFileSync(configPath)).toEqual(Buffer.from(original))
      expect(() =>
        readFileSync(join(metadataDirectory(workspace, configPath, cacheDir), 'meta.json')),
      ).toThrow()
      expect(
        readdirSync(join(workspace, 'openspec')).filter((name) => name.endsWith('.tmp')),
      ).toEqual([])
    }
  })

  it('does not overwrite user edits made while a candidate is being prepared', async () => {
    const original = 'schema: spec-driven\ncontext: |\n  User text\n'
    const newer = 'schema: spec-driven\ncontext: |\n  Newer user text\n'
    const { workspace, cacheDir, configPath } = setup(original)
    let mutated = false
    const signal = {
      get aborted() {
        if (!mutated && backups(cacheDir).length > 0) {
          mutated = true
          writeFileSync(configPath, newer)
        }
        return false
      },
    } as unknown as AbortSignal
    const conflict = await ensureExploreContext(workspace, {
      guidance: GUIDANCE,
      cacheDir,
      signal,
    })
    expect(conflict.status).toBe('error')
    expect(conflict.message).toMatch(/changed while preparing the edit/u)
    expect(readFileSync(configPath, 'utf8')).toBe(newer)
    expect(() =>
      readFileSync(join(metadataDirectory(workspace, configPath, cacheDir), 'meta.json')),
    ).toThrow()
    expect(
      readdirSync(join(workspace, 'openspec')).filter((name) => name.endsWith('.tmp')),
    ).toEqual([])
    const backupPath = backups(cacheDir)[0]
    expect(readFileSync(backupPath ?? '')).toEqual(Buffer.from(original))
    const retry = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(retry.status).toBe('updated')
    expect(readFileSync(configPath, 'utf8')).toContain('Newer user text')
    expect(readFileSync(configPath, 'utf8')).toContain(EXPLORE_CONTEXT_START)
  })

  it('rejects an ambiguous hard-linked config without writing', async () => {
    const original = 'schema: spec-driven\ncontext: |\n  User text\n'
    const { workspace, cacheDir, configPath } = setup(original)
    linkSync(configPath, join(workspace, 'other.yaml'))
    const before = readFileSync(configPath)
    const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(result.status).toBe('error')
    expect(result.message).toMatch(/hard-link/u)
    expect(readFileSync(configPath)).toEqual(before)
  })

  it('rejects a cache storage junction that escapes the cache root without writing', async () => {
    const original = 'schema: spec-driven\n'
    const { workspace, cacheDir, configPath } = setup(original)
    const outside = mkdtempSync(join(tmpdir(), 'dsh-openspec-outside-'))
    tempDirs.push(outside)
    mkdirSync(cacheDir, { recursive: true })
    directoryLink(outside, join(cacheDir, 'project-context'))
    const before = readFileSync(configPath)
    const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(result.status).toBe('error')
    expect(result.message).toMatch(/storage could not be prepared safely/u)
    expect(readFileSync(configPath)).toEqual(before)
    expect(readdirSync(outside)).toEqual([])
  })

  it('rejects an OpenSpec root junction that resolves outside the workspace', async () => {
    const original = 'schema: spec-driven\n'
    const { workspace, cacheDir } = setup(original)
    const outside = mkdtempSync(join(tmpdir(), 'dsh-openspec-outside-'))
    tempDirs.push(outside)
    writeFileSync(join(outside, 'config.yaml'), original)
    rmSync(join(workspace, 'openspec'), { recursive: true, force: true })
    directoryLink(outside, join(workspace, 'openspec'))
    const before = readFileSync(join(outside, 'config.yaml'))
    const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(result.status).toBe('error')
    expect(result.message).toMatch(/resolves outside the authorized workspace/u)
    expect(readFileSync(join(outside, 'config.yaml'))).toEqual(before)
  })

  it('rejects a non-regular configuration file without writing', async () => {
    const { workspace, cacheDir, configPath } = setup()
    mkdirSync(configPath)
    const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(result.status).toBe('error')
    expect(result.message).toMatch(/not a regular file/u)
    expect(statSync(configPath).isDirectory()).toBe(true)
  })

  it('rejects a symlinked backup directory without replacing the config', async () => {
    const original = 'schema: spec-driven\ncontext: |\n  User text\n'
    const { workspace, cacheDir, configPath } = setup(original)
    const first = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(first.status).toBe('updated')
    const backupDirectory = join(metadataDirectory(workspace, configPath, cacheDir), 'backups')
    const outside = mkdtempSync(join(tmpdir(), 'dsh-openspec-outside-'))
    tempDirs.push(outside)
    rmSync(backupDirectory, { recursive: true, force: true })
    directoryLink(outside, backupDirectory)
    writeFileSync(configPath, original)
    const before = readFileSync(configPath)
    const result = await ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir })
    expect(result.status).toBe('error')
    expect(result.message).toMatch(/backup could not be written/u)
    expect(readFileSync(configPath)).toEqual(before)
    expect(readdirSync(outside)).toEqual([])
  })

  it('bounds lock waiting and leaves the config unchanged when another writer holds it', async () => {
    const original = 'schema: spec-driven\n'
    const { workspace, cacheDir, configPath } = setup(original)
    const configKey = createHash('sha256')
      .update(realpathSync.native(configPath))
      .digest('hex')
      .slice(0, 16)
    const lock = join(tmpdir(), 'dsh-studio-openspec-locks', `${configKey}.lock`)
    mkdirSync(lock, { recursive: true })
    try {
      const before = readFileSync(configPath)
      const result = await ensureExploreContext(workspace, {
        guidance: GUIDANCE,
        cacheDir,
        timeoutMs: 120,
      })
      expect(result.status).toBe('error')
      expect(result.message).toMatch(/lock|cancelled or timed out/u)
      expect(readFileSync(configPath)).toEqual(before)
    } finally {
      rmSync(lock, { recursive: true, force: true })
    }
  })

  it('serializes two cache roots targeting one config without producing a duplicate block', async () => {
    const original = 'schema: spec-driven\ncontext: |\n  User text\n'
    const { workspace, cacheDir, configPath } = setup(original)
    const secondCache = `${cacheDir}-second`
    const results = await Promise.all([
      ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir }),
      ensureExploreContext(workspace, { guidance: GUIDANCE, cacheDir: secondCache }),
    ])
    const text = readFileSync(configPath, 'utf8')
    expect(text.match(new RegExp(EXPLORE_CONTEXT_START, 'gu'))).toHaveLength(1)
    expect(text).toContain('User text')
    expect(results.map((result) => result.status).sort()).toEqual(['error', 'updated'])
  })
})
