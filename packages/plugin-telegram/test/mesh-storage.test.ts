import { describe, expect, it } from 'vitest'
import { replaceFileWithRetry } from '../src/host/mesh/runtime.js'

describe('Raft file replacement', () => {
  it('retries transient Windows replace failures', async () => {
    let attempts = 0
    await replaceFileWithRetry(
      async () => {
        attempts += 1
        if (attempts < 3) {
          throw Object.assign(new Error('file is locked'), { code: 'EBUSY' })
        }
      },
      'raft.tmp',
      'raft.json',
    )
    expect(attempts).toBe(3)
  })

  it('fails fast for a permanent replace error', async () => {
    let attempts = 0
    await expect(
      replaceFileWithRetry(
        async () => {
          attempts += 1
          throw Object.assign(new Error('missing directory'), { code: 'ENOENT' })
        },
        'raft.tmp',
        'raft.json',
      ),
    ).rejects.toThrow('missing directory')
    expect(attempts).toBe(1)
  })
})
