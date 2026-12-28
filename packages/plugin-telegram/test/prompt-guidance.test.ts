import { describe, expect, it } from 'vitest'
import {
  registerTelegramPromptGuidance,
  TELEGRAM_PROMPT_ORDER,
  TELEGRAM_PROMPT_SECTION,
  TELEGRAM_PROMPT_TEXT,
} from '../src/host/guidance.js'

interface PromptSectionShape {
  readonly name: string
  readonly order: number
  readonly text: string
  readonly interpolate: boolean
}

describe('telegram artifact prompt guidance', () => {
  it('names the finished artifacts, the present caveat, and stays bounded', () => {
    expect(TELEGRAM_PROMPT_SECTION).toBe('dsh-studio:telegram-bridge')
    expect(TELEGRAM_PROMPT_ORDER).toBe(150)
    for (const token of [
      'HTML',
      'GIF',
      'screenshot',
      'image',
      'PDF',
      'telegram_send_file',
      'present',
    ]) {
      expect(TELEGRAM_PROMPT_TEXT).toContain(token)
    }
    expect(TELEGRAM_PROMPT_TEXT).toContain('does not send')
    expect(Buffer.byteLength(TELEGRAM_PROMPT_TEXT, 'utf8')).toBeLessThanOrEqual(600)
  })

  it('registers one literal section on the system prompt service', () => {
    const sections: PromptSectionShape[] = []
    const disposers: (() => void)[] = []
    const ctx = {
      get: (name: string) =>
        name === 'systemPrompt'
          ? {
              section(section: PromptSectionShape) {
                sections.push(section)
                return () => undefined
              },
            }
          : undefined,
      effect(execute: () => (() => void) | undefined) {
        const dispose = execute()
        if (typeof dispose === 'function') disposers.push(dispose)
      },
    }
    registerTelegramPromptGuidance(ctx as never)
    expect(sections).toEqual([
      {
        name: TELEGRAM_PROMPT_SECTION,
        order: TELEGRAM_PROMPT_ORDER,
        text: TELEGRAM_PROMPT_TEXT,
        interpolate: false,
      },
    ])
    expect(disposers).toHaveLength(1)
  })

  it('does nothing when the system prompt service is absent', () => {
    let effects = 0
    const ctx = {
      get: () => undefined,
      effect() {
        effects += 1
      },
    }
    registerTelegramPromptGuidance(ctx as never)
    expect(effects).toBe(0)
  })
})
