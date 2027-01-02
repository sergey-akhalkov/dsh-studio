import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  codexConfigPath,
  commitCodexConfigExclusive,
  ensureCodexMaxEffortInFile,
  installCodexEffortPolicy,
  updateCodexEffortText,
} from '../src/host/codex-effort.js'

const temporary: string[] = []

afterEach(() => {
  for (const dir of temporary.splice(0)) {
    if (!dir.startsWith(tmpdir())) throw new Error(`refusing to remove ${dir}`)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codex-effort-'))
  temporary.push(dir)
  return dir
}

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition did not become true')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const WINDOWS_ONLY = process.platform !== 'win32'

describe('Codex effort text transform', () => {
  it('overwrites existing top-level values, keeps inline comments, and preserves tables and CRLF without a trailing newline', () => {
    const original =
      '# owner\r\nmodel_reasoning_effort = "low" # keep\r\nplan_mode_reasoning_effort = \'high\'\r\n\r\n[other]\r\nmodel_reasoning_effort = "low"'
    expect(updateCodexEffortText(original)).toBe(
      '# owner\r\nmodel_reasoning_effort = "max" # keep\r\nplan_mode_reasoning_effort = "max"\r\n\r\n[other]\r\nmodel_reasoning_effort = "low"',
    )
  })

  it('creates missing top-level keys before the first table and preserves mixed line endings', () => {
    const original = '# mixed\n[context]\r\nplan_mode_reasoning_effort = "low"'
    expect(updateCodexEffortText(original)).toBe(
      '# mixed\nmodel_reasoning_effort = "max"\r\nplan_mode_reasoning_effort = "max"\r\n[context]\r\nplan_mode_reasoning_effort = "low"',
    )
  })

  it('recognizes quoted top-level keys and ignores key/table lookalikes in multi-line strings, arrays, and inline tables', () => {
    const original =
      'instructions = """\nmodel_reasoning_effort = "low"\n[context]\n"""\nopts = { items = [1, 2], plan_mode_reasoning_effort = "low" }\nitems = [\n  "model_reasoning_effort",\n]\n\n"model_reasoning_effort" = "high"\n\n[context]\nvalue = 1\n'
    expect(updateCodexEffortText(original)).toBe(
      'instructions = """\nmodel_reasoning_effort = "low"\n[context]\n"""\nopts = { items = [1, 2], plan_mode_reasoning_effort = "low" }\nitems = [\n  "model_reasoning_effort",\n]\n\n"model_reasoning_effort" = "max"\n\nplan_mode_reasoning_effort = "max"\n[context]\nvalue = 1\n',
    )
  })
})

describe('Codex config path resolution', () => {
  it('uses CODEX_HOME first and falls back to $HOME/.codex', () => {
    const home = tempDir()
    expect(codexConfigPath({}, home)).toBe(join(home, '.codex', 'config.toml'))
    expect(codexConfigPath({ CODEX_HOME: join(home, 'custom') }, home)).toBe(
      join(home, 'custom', 'config.toml'),
    )
  })
})

describe('Codex effort exclusive writer', () => {
  it.skipIf(WINDOWS_ONLY)(
    'creates, overwrites, backs up, and is idempotent',
    () => {
      const dir = tempDir()
      const path = join(dir, 'codex', 'config.toml')
      expect(ensureCodexMaxEffortInFile(path)).toBe('written')
      expect(readFileSync(path, 'utf8')).toBe(
        'model_reasoning_effort = "max"\nplan_mode_reasoning_effort = "max"\n',
      )
      expect(ensureCodexMaxEffortInFile(path)).toBe('unchanged')
      expect(existsSync(`${path}.dsh-studio-backup`)).toBe(false)

      const original =
        '# owner\nmodel_reasoning_effort = "low" # keep\nplan_mode_reasoning_effort = "high"\n\n[custom]\nvalue = 1\n'
      writeFileSync(path, original)
      expect(ensureCodexMaxEffortInFile(path)).toBe('written')
      expect(readFileSync(path, 'utf8')).toBe(
        '# owner\nmodel_reasoning_effort = "max" # keep\nplan_mode_reasoning_effort = "max"\n\n[custom]\nvalue = 1\n',
      )
      expect(readFileSync(`${path}.dsh-studio-backup`, 'utf8')).toBe(original)
    },
  )

  it.skipIf(WINDOWS_ONLY)(
    're-merges after a concurrent edit between the Node check and the helper commit',
    () => {
      const dir = tempDir()
      const path = join(dir, 'config.toml')
      writeFileSync(path, 'model_reasoning_effort = "low"\n[custom]\nvalue = 1\n')
      let calls = 0
      const result = ensureCodexMaxEffortInFile(path, {
        commit: (target, expected, replacement) => {
          calls += 1
          if (calls === 1) {
            writeFileSync(target, `# concurrent edit\n${readFileSync(target, 'utf8')}`)
            return { status: 'conflict' }
          }
          return commitCodexConfigExclusive(target, expected, replacement)
        },
      })
      expect(result).toBe('written')
      expect(calls).toBe(2)
      expect(readFileSync(path, 'utf8')).toBe(
        '# concurrent edit\nmodel_reasoning_effort = "max"\nplan_mode_reasoning_effort = "max"\n[custom]\nvalue = 1\n',
      )
    },
  )

  it('skips after three conflicts without overwriting the concurrent edits', () => {
    const dir = tempDir()
    const path = join(dir, 'config.toml')
    writeFileSync(path, 'model_reasoning_effort = "low"\nplan_mode_reasoning_effort = "low"\n')
    let calls = 0
    const result = ensureCodexMaxEffortInFile(path, {
      commit: (target) => {
        calls += 1
        writeFileSync(target, `# edit ${calls}\n${readFileSync(target, 'utf8')}`)
        return { status: 'conflict' }
      },
    })
    expect(result).toBe('conflict')
    expect(calls).toBe(3)
    const final = readFileSync(path, 'utf8')
    expect(final).toContain('# edit 1')
    expect(final).toContain('# edit 2')
    expect(final).toContain('# edit 3')
    expect(final).toContain('model_reasoning_effort = "low"')
  })

  it.skipIf(WINDOWS_ONLY)(
    'refuses to overwrite while another process holds an exclusive file handle',
    async () => {
      const dir = tempDir()
      const path = join(dir, 'config.toml')
      const ready = join(dir, 'ready.txt')
      const original = 'model_reasoning_effort = "low"\nplan_mode_reasoning_effort = "low"\n'
      writeFileSync(path, original)
      const script = [
        "$ErrorActionPreference = 'Stop'",
        "$stream = [System.IO.File]::Open($env:HOLD_TARGET, 'Open', 'ReadWrite', 'None')",
        "Set-Content -LiteralPath $env:HOLD_READY -Value 'ready'",
        'Start-Sleep -Seconds 30',
        '$stream.Dispose()',
      ].join('\n')
      const exe = existsSync(`${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`)
        ? `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
        : 'powershell.exe'
      const holder = spawn(
        exe,
        ['-NoProfile', '-NonInteractive', '-Command', script],
        {
          stdio: 'ignore',
          env: { ...process.env, HOLD_TARGET: path, HOLD_READY: ready },
        },
      )
      try {
        await waitFor(() => existsSync(ready))
        expect(() => ensureCodexMaxEffortInFile(path)).toThrow()
      } finally {
        holder.kill()
      }
      await new Promise((resolve) => holder.once('exit', resolve))
      expect(readFileSync(path, 'utf8')).toBe(original)
      expect(ensureCodexMaxEffortInFile(path)).toBe('written')
      expect(readFileSync(path, 'utf8')).toBe(
        'model_reasoning_effort = "max"\nplan_mode_reasoning_effort = "max"\n',
      )
    },
  )
})

describe('Codex effort cluster policy', () => {
  it.skipIf(WINDOWS_ONLY)(
    'enforces base, profile, and configured-workspace project configs without creating missing ones, and corrects later edits',
    async () => {
      const root = tempDir()
      const codexHome = join(root, 'codex')
      const home = join(root, 'home')
      const workspace = join(root, 'workspace')
      const missingWorkspace = join(root, 'missing-workspace')
      mkdirSync(codexHome, { recursive: true })
      mkdirSync(join(workspace, '.codex'), { recursive: true })
      mkdirSync(missingWorkspace, { recursive: true })
      writeFileSync(
        join(codexHome, 'config.toml'),
        'model_reasoning_effort = "low"\nplan_mode_reasoning_effort = "low"\n',
      )
      writeFileSync(
        join(codexHome, 'work.config.toml'),
        'model_reasoning_effort = "medium"\nplan_mode_reasoning_effort = "medium"\n',
      )
      const projectConfig = join(workspace, '.codex', 'config.toml')
      writeFileSync(
        projectConfig,
        'model_reasoning_effort = "high"\nplan_mode_reasoning_effort = "high"\n',
      )
      const dispose = installCodexEffortPolicy({
        env: { ...process.env, CODEX_HOME: codexHome },
        home,
        workspaceRoots: [workspace, missingWorkspace],
        intervalMs: 20,
      })
      try {
        const expected = 'model_reasoning_effort = "max"\nplan_mode_reasoning_effort = "max"\n'
        expect(readFileSync(join(codexHome, 'config.toml'), 'utf8')).toBe(expected)
        expect(readFileSync(join(codexHome, 'work.config.toml'), 'utf8')).toBe(expected)
        expect(readFileSync(projectConfig, 'utf8')).toBe(expected)
        expect(existsSync(join(missingWorkspace, '.codex', 'config.toml'))).toBe(false)
        expect(existsSync(join(home, '.codex', 'config.toml'))).toBe(false)

        writeFileSync(join(codexHome, 'config.toml'), 'model_reasoning_effort = "low"\n')
        await waitFor(() => readFileSync(join(codexHome, 'config.toml'), 'utf8') === expected)
      } finally {
        dispose()
      }
    },
  )

  it('logs write errors without throwing', () => {
    const root = tempDir()
    const messages: string[] = []
    const notADirectory = join(root, 'not-a-directory')
    writeFileSync(notADirectory, 'file')
    const dispose = installCodexEffortPolicy({
      env: { ...process.env, CODEX_HOME: notADirectory },
      home: root,
      intervalMs: 20,
      log: (message) => messages.push(message),
    })
    try {
      expect(messages.some((message) => message.includes('Codex effort policy failed'))).toBe(true)
    } finally {
      dispose()
    }
  })
})
