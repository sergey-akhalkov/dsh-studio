/** Agent-facing guidance that delivers finished artifacts to the session's Telegram topic. */
import type { Context } from '@deepseek-ai/cordis';
export declare const TELEGRAM_PROMPT_SECTION = "dsh-studio:telegram-bridge";
export declare const TELEGRAM_PROMPT_ORDER = 150;
export declare const TELEGRAM_PROMPT_TEXT: string;
/** Register the Telegram artifact guidance once the system-prompt service is available. */
export declare function registerTelegramPromptGuidance(owner: Context): void;
