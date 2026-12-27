import type { ConnectorMedia } from './mesh/protocol.js';
import type { TelegramMessage } from './telegram-client.js';
/** Built-in speech recognizers accept recordings up to two minutes. */
export declare const MAX_VOICE_SECONDS = 120;
/** Telegram Bot API cannot download a file larger than 20 MiB. */
export declare const MAX_INBOUND_MEDIA_BYTES: number;
/** Telegram Bot API cannot upload a document larger than 50 MiB. */
export declare const MAX_OUTBOUND_FILE_BYTES: number;
/** Supported DSH inline image media types. */
export type InlineImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
/** Bound a caption by Telegram's 1024 UTF-16-unit limit without splitting a code point. */
export declare function truncateCaption(text: string, maxUnits?: number): string;
/** Strip path syntax and control characters before using a Telegram name as a local leaf. */
export declare function sanitizeFileName(name: string | undefined, fallback: string): string;
/** Why an outgoing file is refused, or undefined when it may be shared. */
export declare function blockedShareReason(name: string): string | undefined;
/** Detect the supported image formats from their bytes. */
export declare function inlineImageMediaTypeOf(bytes: Uint8Array): InlineImageMediaType | undefined;
/** Extract the single media payload from a Telegram message, if it carries one. */
export declare function telegramMediaOf(message: TelegramMessage): ConnectorMedia | undefined;
/**
 * Decode one Telegram OGG Opus voice message into canonical 16 kHz mono PCM16 WAV
 * for the built-in DSH speech service.
 */
export declare function decodeVoiceToWav(ogg: Uint8Array): Promise<Uint8Array>;
