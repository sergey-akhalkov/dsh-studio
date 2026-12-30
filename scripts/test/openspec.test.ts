import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { rootDir } from '../lib/workspace.ts'

describe('setup OpenSpec reviewer defaults', () => {
  it('selects codex for the spec, lane and integration reviewers', () => {
    const defaults = parse(
      readFileSync(join(rootDir, 'packages/setup/defaults.yml'), 'utf8'),
    ) as Array<{ id: string; config?: unknown }>
    const rows = defaults.filter((entry) => entry.id === 'dsh-studio-openspec')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.config).toEqual({
      reviewers: { spec: 'codex', lane: 'codex', integration: 'codex' },
    })
  })
})

describe('repository single-source policy guards', () => {
  let workspace = ''

  beforeAll(() => {
    workspace = mkdtempSync(join(tmpdir(), 'dsh-openspec-policy-'))
    const skip = new Set(['.git', '.tmp', '.dsh', '.agents', 'node_modules', 'coverage', 'market'])
    cpSync(rootDir, workspace, {
      recursive: true,
      filter(source) {
        const rel = relative(rootDir, source)
        const parts = rel.split(sep)
        if (parts[0] === '') return true
        if (skip.has(parts[0] ?? '')) return false
        if (parts[0] === 'openspec') {
          return source === join(rootDir, 'openspec') || rel === join('openspec', 'config.yaml')
        }
        if (parts.slice(0, 3).join('/') !== 'packages/setup/node_modules') return true
        if (parts.slice(0, 5).join('/') === 'packages/setup/node_modules/@dsh-studio/mesh-core') {
          return true
        }
        return statSync(source).isDirectory() || basename(source) === 'package.json'
      },
    })
    mkdirSync(join(workspace, 'node_modules'))
    for (const name of ['semver', 'yaml']) {
      cpSync(
        realpathSync(join(rootDir, 'node_modules', name)),
        join(workspace, 'node_modules', name),
        {
          recursive: true,
        },
      )
    }
    const initialized = spawnSync('git', ['init', '--quiet'], {
      cwd: workspace,
      encoding: 'utf8',
    })
    expect(initialized.status, initialized.stderr?.toString()).toBe(0)
  })

  afterAll(() => {
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true })
  })

  function run(): ReturnType<typeof spawnSync> {
    return spawnSync(process.execPath, ['scripts/validate-repo.ts'], {
      cwd: workspace,
      encoding: 'utf8',
    })
  }

  function removed(...parts: string[]): string {
    return parts.join('')
  }

  function writeFile(path: string, content: string): void {
    const full = join(workspace, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }

  function removeFile(path: string): void {
    rmSync(join(workspace, path), { recursive: true, force: true })
  }

  function withFile(path: string, content: string, check: () => void): void {
    const full = join(workspace, path)
    const original = existsSync(full) ? readFileSync(full, 'utf8') : undefined
    writeFile(path, content)
    try {
      check()
    } finally {
      if (original === undefined) removeFile(path)
      else writeFile(path, original)
    }
  }

  it('accepts the clean repository checkout', () => {
    const result = run()
    expect(result.status, result.stderr?.toString()).toBe(0)
  })

  it('rejects active Workflows instructions and runtime paths', () => {
    withFile(
      'scripts/active-workflows-guidance.md',
      `Run \`${removed('workflows', '({ action: "start" })')}\` and read \`${removed('.dsh/', 'workflows/runs')}\`.\n`,
      () => {
        const result = run()
        expect(result.status).toBe(1)
        const stderr = result.stderr?.toString() ?? ''
        expect(stderr).toContain('scripts/active-workflows-guidance.md')
        expect(stderr).toContain('Workflows')
      },
    )
    withFile(
      'scripts/active-workflows.runtime.ts',
      `export const reviewPath = '${removed('.dsh/', 'workflows/runs')}'\n`,
      () => {
        const result = run()
        expect(result.status).toBe(1)
        const stderr = result.stderr?.toString() ?? ''
        expect(stderr).toContain('scripts/active-workflows.runtime.ts')
        expect(stderr).toContain('Workflows')
      },
    )
  })

  it('rejects reintroduced Backlog package directories even without forbidden content', () => {
    for (const dir of [
      removed('packages/', 'plugin-backlog'),
      removed('packages/setup/node_modules/@dsh-studio/', 'plugin-backlog'),
    ]) {
      const packageDir = join(workspace, ...dir.split('/'))
      writeFile(`${dir}/README.md`, 'harmless placeholder\n')
      try {
        const result = run()
        expect(result.status).toBe(1)
        const stderr = result.stderr?.toString() ?? ''
        expect(stderr).toContain(dir)
        expect(stderr).toContain('Backlog')
      } finally {
        rmSync(packageDir, { recursive: true, force: true })
      }
    }
  })

  it('rejects a reintroduced Backlog setup row', () => {
    const path = 'packages/setup/defaults.yml'
    const original = readFileSync(join(workspace, path), 'utf8')
    withFile(
      path,
      `${original}- id: ${removed('dsh-studio-', 'backlog')}\n  disabled: true\n`,
      () => {
        const result = run()
        expect(result.status).toBe(1)
        const stderr = result.stderr?.toString() ?? ''
        expect(stderr).toContain(path)
        expect(stderr).toContain('Backlog')
      },
    )
  })

  it('rejects plugin-owned Explore and delivery policy copies in openspec config', () => {
    const path = 'openspec/config.yaml'
    const original = readFileSync(join(workspace, path), 'utf8')
    withFile(
      path,
      `${original}\n  <!-- dsh-studio:openspec-explore:begin -->\n  Two independent drafts.\n`,
      () => {
        const result = run()
        expect(result.status).toBe(1)
        const stderr = result.stderr?.toString() ?? ''
        expect(stderr).toContain(path)
        expect(stderr).toContain('plugin asset')
      },
    )
    withFile(path, `${original}\n# Model spec review before the human\n`, () => {
      const result = run()
      expect(result.status).toBe(1)
      const stderr = result.stderr?.toString() ?? ''
      expect(stderr).toContain(path)
      expect(stderr).toContain('plugin asset')
    })
    withFile(
      path,
      `${original}\noperations:\n  apply:\n    guidance:\n      - Freeze shared contracts.\n`,
      () => {
        const result = run()
        expect(result.status).toBe(1)
        const stderr = result.stderr?.toString() ?? ''
        expect(stderr).toContain(path)
        expect(stderr).toContain('operations.apply.guidance')
      },
    )
    withFile(
      path,
      `${original}\n# ${removed('workflows', '({ action: "start" })')}\n# ${removed('.dsh/', 'workflows/runs')}\n`,
      () => {
        const result = run()
        expect(result.status).toBe(1)
        const stderr = result.stderr?.toString() ?? ''
        expect(stderr).toContain(path)
        expect(stderr).toContain('Workflows')
      },
    )
  })

  it('rejects positive removed dependencies in a non-negative test file', () => {
    withFile(
      'packages/plugin-openspec/test/active-removed-dependency.ts',
      `import '${removed('@dsh-studio/', 'plugin-backlog')}'\nexport const path = '${removed('.dsh/', 'workflows/runs')}'\n`,
      () => {
        const result = run()
        expect(result.status).toBe(1)
        const stderr = result.stderr?.toString() ?? ''
        expect(stderr).toContain('packages/plugin-openspec/test/active-removed-dependency.ts')
        expect(stderr).toContain('Backlog')
        expect(stderr).toContain('Workflows')
      },
    )
  })

  it('rejects a positive removed dependency in a negative test file', () => {
    const path = 'packages/plugin-openspec/test/archive-route.test.ts'
    const original = readFileSync(join(workspace, path), 'utf8')
    const gate = ['workflows', 'ArchiveGate'].join('')
    const pkg = ['@dsh-studio', 'plugin-backlog'].join('/')
    withFile(path, `${original}\nctx.get('${gate}')\nimport '${pkg}'\n`, () => {
      const result = run()
      expect(result.status).toBe(1)
      const stderr = result.stderr?.toString() ?? ''
      expect(stderr).toContain(path)
      expect(stderr).toContain('Workflows')
      expect(stderr).toContain('Backlog')
    })
  })

  it('rejects a positive removed review path in a negative test file', () => {
    const path = 'packages/plugin-session-retro/test/evidence.test.ts'
    const original = readFileSync(join(workspace, path), 'utf8')
    const approvalPath = removed('openspec/changes/change-a/reviews/', 'pass.json')
    const usage = `const approval = JSON.parse(await readFile(\n  '${approvalPath}',\n  'utf8',\n))\n`
    withFile(path, `${original}\n${usage}`, () => {
      const result = run()
      expect(result.status).toBe(1)
      const stderr = result.stderr?.toString() ?? ''
      expect(stderr).toContain(path)
      expect(stderr).toContain('Workflows')
    })
  })

  it('rejects a multiline removed dependency in a negative test file', () => {
    const path = 'packages/plugin-openspec/test/archive-route.test.ts'
    const original = readFileSync(join(workspace, path), 'utf8')
    const call = ['workflows', "({ action: 'start' })"].join('\n')
    withFile(path, `${original}\n${call}\n`, () => {
      const result = run()
      expect(result.status).toBe(1)
      const stderr = result.stderr?.toString() ?? ''
      expect(stderr).toContain(path)
      expect(stderr).toContain('Workflows')
    })
  })

  it('rejects a removed Workflows HTTP API route in active code', () => {
    withFile(
      'packages/plugin-openspec/src/client/active-api.ts',
      `export const live = '${removed('api/', 'workflows/reviews/live')}'\n`,
      () => {
        const result = run()
        expect(result.status).toBe(1)
        const stderr = result.stderr?.toString() ?? ''
        expect(stderr).toContain('packages/plugin-openspec/src/client/active-api.ts')
        expect(stderr).toContain('Workflows')
      },
    )
  })

  it('allows bounded negative fixtures and historical policy records', () => {
    withFile(
      'packages/plugin-openspec/test/fixtures/negative/removed-policy.ts',
      `expect(text).not.toContain('${removed('.dsh/', 'workflows/runs')}')\nexpect(row).not.toBe('${removed('dsh-studio-', 'backlog')}')\n`,
      () => {
        const clean = run()
        expect(clean.status, clean.stderr?.toString()).toBe(0)
      },
    )
    const records = [
      'openspec/changes/archive/1999-01-01-history/proposal.md',
      'release-notes/v2.0.0.md',
      'openspec/specs/daily-release/spec.md',
    ]
    const saved = new Map<string, string | undefined>()
    try {
      for (const path of records) {
        const full = join(workspace, path)
        saved.set(path, existsSync(full) ? readFileSync(full, 'utf8') : undefined)
        const original = saved.get(path) ?? ''
        writeFile(
          path,
          `${original}\n${removed('workflows', '({ action: "start" })')}\n${removed('.dsh/', 'workflows/runs')}\n${removed('dsh-studio-', 'backlog')}\n${removed('@dsh-studio/', 'plugin-backlog')}\n`,
        )
      }
      const historical = run()
      expect(historical.status, historical.stderr?.toString()).toBe(0)
    } finally {
      for (const [path, original] of saved) {
        if (original === undefined) removeFile(path)
        else writeFile(path, original)
      }
      rmSync(join(workspace, 'openspec', 'changes', 'archive', '1999-01-01-history'), {
        recursive: true,
        force: true,
      })
    }
  })

  it('allows the milestone delivery record under reviews while rejecting other JSON approvals', () => {
    withFile(
      'packages/plugin-openspec/src/host/delivery-guard-fixture.ts',
      "export const deliveryRecord = 'openspec/changes/change-a/reviews/delivery.json'\n",
      () => {
        const allowed = run()
        expect(allowed.status, allowed.stderr?.toString()).toBe(0)
      },
    )
    withFile(
      'packages/plugin-openspec/src/host/delivery-guard-fixture.ts',
      "export const guidance = 'Record it in openspec/changes/change-a/reviews/delivery.json.'\n",
      () => {
        const allowed = run()
        expect(allowed.status, allowed.stderr?.toString()).toBe(0)
      },
    )
    withFile(
      'packages/plugin-openspec/src/host/delivery-guard-fixture.ts',
      `export const approval = '${removed('openspec/changes/change-a/reviews/', 'pass.json')}'\n`,
      () => {
        const refused = run()
        expect(refused.status).toBe(1)
        expect(refused.stderr?.toString()).toContain('Workflows')
      },
    )
    for (const name of ['delivery.json-approval.json', 'delivery.json.candidate.json']) {
      withFile(
        'packages/plugin-openspec/src/host/delivery-guard-fixture.ts',
        `export const approval = '${removed('openspec/changes/change-a/reviews/', name)}'\n`,
        () => {
          const refused = run()
          expect(refused.status).toBe(1)
          expect(refused.stderr?.toString()).toContain('Workflows')
        },
      )
    }
  })
})
