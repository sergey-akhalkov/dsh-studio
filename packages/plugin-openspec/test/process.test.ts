import { describe, expect, it } from 'vitest'
import { runProcess } from '../src/host/process.ts'

const node = process.execPath

describe('bounded process runner', () => {
  it('captures a normal exit and output without a shell', async () => {
    const result = await runProcess(
      node,
      ['-e', 'process.stdout.write("hello"); process.stderr.write("warn")'],
      { timeoutMs: 5000 },
    )
    expect(result.exitCode).toBe(0)
    expect(result.error).toBeUndefined()
    expect(result.stdout.toString('utf8')).toBe('hello')
    expect(result.stderr.toString('utf8')).toBe('warn')
  })

  it('settles on timeout and terminates the process', async () => {
    const started = Date.now()
    const result = await runProcess(
      node,
      ['-e', 'process.stdout.write("ready"); setInterval(() => {}, 1000)'],
      { timeoutMs: 100, maxOutputBytes: 1024 },
    )
    expect(result.timedOut).toBe(true)
    expect(result.error?.message).toBe('process timed out')
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('settles on abort', async () => {
    const controller = new AbortController()
    const running = runProcess(node, ['-e', 'setInterval(() => {}, 1000)'], {
      timeoutMs: 10_000,
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 50)
    const result = await running
    expect(result.error?.message).toBe('process run aborted')
  })

  it('bounds output and kills the overflowing child', async () => {
    const result = await runProcess(node, ['-e', 'process.stdout.write("x".repeat(100000))'], {
      timeoutMs: 5000,
      maxOutputBytes: 1024,
    })
    expect(result.overflowed).toBe(true)
    expect(result.error?.message).toBe('process output limit exceeded')
    expect(Buffer.concat([result.stdout, result.stderr]).byteLength).toBeLessThanOrEqual(1024)
  })
})
