import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NodeProcessRunner } from '../src/host/process.js'

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe.skipIf(process.platform !== 'win32')('Windows process cleanup', () => {
  it('kills the capture process and its child process tree', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-process-'))
    const pidFile = join(directory, 'child.pid')
    const script = [
      "const {spawn}=require('node:child_process')",
      "const fs=require('node:fs')",
      "const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'})",
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid))`,
      'setInterval(()=>{},1000)',
    ].join(';')
    const runner = new NodeProcessRunner()
    const processHandle = runner.spawn(process.execPath, ['-e', script], { stdio: 'pipe' })
    processHandle.stdout?.resume?.()
    processHandle.stderr?.resume?.()
    let childPid = 0
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        childPid = Number(await readFile(pidFile, 'utf8'))
        if (childPid > 0) break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
    expect(childPid).toBeGreaterThan(0)
    const parentPid = processHandle.pid ?? 0
    expect(alive(childPid)).toBe(true)
    try {
      processHandle.kill()
      await processHandle.exited
      for (let attempt = 0; attempt < 50 && (alive(parentPid) || alive(childPid)); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(alive(parentPid)).toBe(false)
      expect(alive(childPid)).toBe(false)
    } finally {
      if (parentPid > 0 && alive(parentPid)) process.kill(parentPid, 'SIGKILL')
      if (childPid > 0 && alive(childPid)) process.kill(childPid, 'SIGKILL')
    }
  })

  it('aborts a running command and resolves only after the process exits', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recorder-run-abort-'))
    const pidFile = join(directory, 'run.pid')
    const script = [
      "const fs=require('node:fs')",
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`,
      'setInterval(()=>{},1000)',
    ].join(';')
    const runner = new NodeProcessRunner()
    const controller = new AbortController()
    const pending = runner.run(process.execPath, ['-e', script], {
      timeoutMs: 10_000,
      signal: controller.signal,
    })
    let pid = 0
    for (let attempt = 0; attempt < 100 && pid === 0; attempt += 1) {
      try {
        pid = Number(await readFile(pidFile, 'utf8'))
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
    expect(pid).toBeGreaterThan(0)
    controller.abort()
    const result = await pending
    expect(result.code).toBeNull()
    expect(alive(pid)).toBe(false)
  })
})
