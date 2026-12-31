/** Agent-facing guidance that delivers finished artifacts to the session's Telegram topic. */
import type { Context } from '@deepseek-ai/cordis'
import type { SystemPromptLike } from './surfaces.js'

export const TELEGRAM_PROMPT_SECTION = 'dsh-studio:telegram-bridge'
export const TELEGRAM_PROMPT_ORDER = 150
export const TELEGRAM_PROMPT_TEXT = [
  "Telegram bridge: replies in this root session mirror to the user's Telegram topic.",
  'When you finish a user-facing file (an HTML report or page, a GIF, a video, a screenshot, an image, or a PDF), call `telegram_send_file` with its path to send it there before ending the turn; `present` alone does not send files to Telegram.',
].join('\n')

/** Register the Telegram artifact guidance once the system-prompt service is available. */
export function registerTelegramPromptGuidance(owner: Context): void {
  const systemPrompt = owner.get('systemPrompt') as SystemPromptLike | undefined
  if (systemPrompt === undefined || typeof systemPrompt.section !== 'function') return
  owner.effect(() => {
    const dispose = systemPrompt.section({
      name: TELEGRAM_PROMPT_SECTION,
      order: TELEGRAM_PROMPT_ORDER,
      text: TELEGRAM_PROMPT_TEXT,
      interpolate: false,
    })
    return () => {
      if (typeof dispose === 'function') dispose()
    }
  }, 'telegram artifact sharing guidance')
}
