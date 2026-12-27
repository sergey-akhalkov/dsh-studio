import { describe, expect, it } from 'vitest'
import {
  currentOpenSpecCli,
  invalidateOpenSpecCli,
  OpenSpecRuntimeStaleError,
  withOpenSpecCli,
} from '../src/host/cli-context.ts'

const selection = {
  executable: '/opt/openspec/openspec',
  version: '2.4.2',
  source: 'managed' as const,
  generation: 1,
}

describe('immutable Host CLI selection', () => {
  it('binds one selection to an operation and marks in-flight operations stale on invalidation', async () => {
    expect(currentOpenSpecCli()).toBeUndefined()
    await withOpenSpecCli(selection, async () => {
      expect(currentOpenSpecCli()).toEqual(selection)
      const nested = await withOpenSpecCli(
        { ...selection, executable: '/opt/openspec/next', generation: 2 },
        async () => currentOpenSpecCli(),
      )
      expect(nested?.generation).toBe(2)
      expect(currentOpenSpecCli()).toEqual(selection)
      invalidateOpenSpecCli()
      expect(() => currentOpenSpecCli()).toThrow(OpenSpecRuntimeStaleError)
    })
  })

  it('starts later operations with a fresh valid selection', async () => {
    const stale = withOpenSpecCli(selection, async () => {
      await Promise.resolve()
      return currentOpenSpecCli()
    })
    invalidateOpenSpecCli()
    const fresh = await withOpenSpecCli({ ...selection, generation: 2 }, async () =>
      currentOpenSpecCli(),
    )
    expect(fresh?.generation).toBe(2)
    await expect(stale).rejects.toBeInstanceOf(OpenSpecRuntimeStaleError)
  })
})
