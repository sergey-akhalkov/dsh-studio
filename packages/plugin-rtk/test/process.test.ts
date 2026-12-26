import { describe, expect, it } from 'vitest'
import { runProcess } from '../src/host/process.js'

const node = process.execPath

describe('bounded process runner', () => {
  it('captures a normal exit and output', async () => {
    const result = await runProcess(
      node,
      ['-e', 'process.stdout.write("hello"); process.stderr.write("warn")'],
      {
        timeoutMs: 5_000,
      },
    )
    expect(result.exitCode).toBe(0)
    expect(result.error).toBeUndefined()
    expect(result.stdout.toString('utf8')).toBe('hello')
    expect(result.stderr.toString('utf8')).toBe('warn')
  })

  it('settles after timeout even when the child ignores SIGTERM', async () => {
    const script =
      "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000)"
    const started = Date.now()
    const result = await runProcess(node, ['-e', script], { timeoutMs: 100, killGraceMs: 100 })
    expect(result.timedOut).toBe(true)
    expect(result.error?.message).toBe('process timed out')
    expect(Date.now() - started).toBeLessThan(3_000)
  }, 10_000)

  it('settles after cancellation even when the child ignores SIGTERM', async () => {
    const script =
      "process.on('SIGTERM', () => {}); process.stdout.write('ready'); setInterval(() => {}, 1000)"
    const controller = new AbortController()
    const running = runProcess(node, ['-e', script], {
      timeoutMs: 10_000,
      killGraceMs: 100,
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 100)
    const started = Date.now()
    const result = await running
    expect(result.error?.message).toBe('process run aborted')
    expect(Date.now() - started).toBeLessThan(3_000)
  }, 10_000)

  it('bounds captured output and kills an overflowing child', async () => {
    const result = await runProcess(node, ['-e', 'process.stdout.write("x".repeat(100000))'], {
      timeoutMs: 5_000,
      maxOutputBytes: 1024,
    })
    expect(result.overflowed).toBe(true)
    expect(result.error?.message).toBe('process output limit exceeded')
    expect(Buffer.concat([result.stdout, result.stderr]).byteLength).toBeLessThanOrEqual(
      1024 + 64 * 1024,
    )
  })
})
