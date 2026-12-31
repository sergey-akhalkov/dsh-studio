import { describe, expect, it } from 'vitest'
import {
  registerTelegramPromptGuidance,
  TELEGRAM_PROMPT_ORDER,
  TELEGRAM_PROMPT_SECTION,
  TELEGRAM_PROMPT_TEXT,
} from '../src/host/guidance.js'
import { wireMeshRuntimeContext } from '../src/host/index.js'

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
      'video',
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

  it('registers the section when a mesh runtime is wired into the host', () => {
    const sections: PromptSectionShape[] = []
    const listeners: string[] = []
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
      on: (name: string) => {
        listeners.push(name)
      },
      effect(execute: () => (() => void) | undefined) {
        execute()
      },
    }
    let active: unknown
    const connector = {
      observeEvent: () => undefined,
      sessionStarted: () => undefined,
      sessionArchived: () => undefined,
      onQuestion: () => undefined,
      onApproval: () => undefined,
    }
    wireMeshRuntimeContext(
      ctx as never,
      (runtime) => {
        active = runtime
      },
      { connector } as never,
    )
    expect(active).toBeDefined()
    expect(sections.map((section) => section.name)).toEqual([TELEGRAM_PROMPT_SECTION])
    expect(sections[0]?.order).toBe(TELEGRAM_PROMPT_ORDER)
    expect(listeners).toContain('session/event')
  })
})
