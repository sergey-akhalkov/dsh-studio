import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  blockedShareReason,
  decodeVoiceToWav,
  inlineImageMediaTypeOf,
  isAnimationUpload,
  isSilentH264Mp4,
  sanitizeFileName,
  telegramMediaOf,
} from '../src/host/media.js'
import { makeTelegramMp4 } from './mp4-fixture.js'

describe('Telegram media helpers', () => {
  it('decodes an OGG Opus voice note into canonical 16 kHz mono PCM16 WAV', async () => {
    const ogg = readFileSync(fileURLToPath(new URL('./fixtures/voice.ogg', import.meta.url)))
    const wav = await decodeVoiceToWav(ogg)
    const data = Buffer.from(wav)
    expect(data.toString('ascii', 0, 4)).toBe('RIFF')
    expect(data.readUInt32LE(4)).toBe(data.length - 8)
    expect(data.toString('ascii', 8, 12)).toBe('WAVE')
    expect(data.toString('ascii', 12, 16)).toBe('fmt ')
    expect(data.readUInt32LE(16)).toBe(16)
    expect(data.readUInt16LE(20)).toBe(1)
    expect(data.readUInt16LE(22)).toBe(1)
    expect(data.readUInt32LE(24)).toBe(16000)
    expect(data.readUInt32LE(28)).toBe(32000)
    expect(data.readUInt16LE(32)).toBe(2)
    expect(data.readUInt16LE(34)).toBe(16)
    expect(data.toString('ascii', 36, 40)).toBe('data')
    expect(data.readUInt32LE(40)).toBe(data.length - 44)
    expect((data.length - 44) % 2).toBe(0)
    const seconds = (data.length - 44) / 32000
    expect(seconds).toBeGreaterThan(0.3)
    expect(seconds).toBeLessThan(0.6)
  })

  it('rejects data that is not OGG Opus audio', async () => {
    await expect(decodeVoiceToWav(Buffer.from('not audio'))).rejects.toThrow()
  })

  it('detects the four inline image formats from bytes', () => {
    expect(
      inlineImageMediaTypeOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe('image/png')
    expect(inlineImageMediaTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(inlineImageMediaTypeOf(Buffer.from('GIF89a000000'))).toBe('image/gif')
    expect(inlineImageMediaTypeOf(Buffer.from('RIFF0000WEBP'))).toBe('image/webp')
    expect(inlineImageMediaTypeOf(Buffer.from('<svg></svg>'))).toBeUndefined()
  })

  it('recognizes only a complete single-video-track H.264 MP4 without audio as a silent H.264 MP4', () => {
    const silent = makeTelegramMp4()
    expect(isSilentH264Mp4(silent)).toBe(true)
    expect(isSilentH264Mp4(makeTelegramMp4({ withAudio: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ codec: 'hvc1' }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ codec: 'av01' }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ secondCodec: 'av01' }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ badEntryCount: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ duplicateHdlr: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ duplicateStsd: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ misplacedHdlr: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ misplacedStsd: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ extraTrackHandler: 'meta' }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ strayMdia: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ duplicateContainer: 'mdia' }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ duplicateContainer: 'minf' }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ duplicateContainer: 'stbl' }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ rootMdia: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ highBitFtyp: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ highBitCodec: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ omitMdat: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ omitFtyp: true }))).toBe(false)
    expect(isSilentH264Mp4(makeTelegramMp4({ truncate: true }))).toBe(false)
    expect(isSilentH264Mp4(Buffer.from('not an mp4'))).toBe(false)
    expect(
      isAnimationUpload({ name: 'demo.gif', mimeType: 'image/gif', bytes: Buffer.from('GIF89a') }),
    ).toBe(true)
    expect(isAnimationUpload({ name: 'demo.mp4', mimeType: 'video/mp4', bytes: silent })).toBe(true)
    expect(
      isAnimationUpload({
        name: 'demo.mp4',
        mimeType: 'video/mp4',
        bytes: makeTelegramMp4({ withAudio: true }),
      }),
    ).toBe(false)
    expect(isAnimationUpload({ name: 'demo.bin', bytes: silent })).toBe(false)
  })

  it('blocks source-code and credential files but allows artifacts and HTML', () => {
    expect(blockedShareReason('result.gif')).toBeUndefined()
    expect(blockedShareReason('report.html')).toBeUndefined()
    expect(blockedShareReason('archive.zip')).toBeUndefined()
    expect(blockedShareReason('tool.ts')).toContain('source-code')
    expect(blockedShareReason('src\\main.rs')).toContain('source-code')
    expect(blockedShareReason('script.PS1')).toContain('source-code')
    expect(blockedShareReason('.env')).toContain('credential')
    expect(blockedShareReason('.env.local')).toContain('credential')
    expect(blockedShareReason('server.pem')).toContain('credential')
  })

  it('sanitizes Telegram names into a single safe leaf', () => {
    const sep = String.fromCharCode(92)
    expect(sanitizeFileName(`..${sep}..${sep}evil\u0000name.txt`, 'fallback')).toBe('evilname.txt')
    expect(sanitizeFileName('folder/report.html', 'fallback')).toBe('report.html')
    expect(sanitizeFileName('', 'fallback')).toBe('fallback')
    expect(sanitizeFileName('..', 'fallback')).toBe('fallback')
  })

  it('extracts media descriptors from Telegram messages', () => {
    expect(
      telegramMediaOf({
        message_id: 1,
        chat: { id: -1 },
        voice: { file_id: 'voice-1', file_size: 321, mime_type: 'audio/ogg', duration: 4 },
        caption: '  listen  ',
      }),
    ).toEqual({
      kind: 'voice',
      fileId: 'voice-1',
      fileName: 'voice.ogg',
      mimeType: 'audio/ogg',
      fileSize: 321,
      duration: 4,
      caption: 'listen',
    })
    expect(
      telegramMediaOf({
        message_id: 2,
        chat: { id: -1 },
        photo: [
          { file_id: 'small', width: 90, height: 90 },
          { file_id: 'large', width: 900, height: 900, file_size: 5000 },
        ],
      }),
    ).toMatchObject({ kind: 'attachment', fileId: 'large', fileName: 'photo.jpg', fileSize: 5000 })
    expect(
      telegramMediaOf({
        message_id: 3,
        chat: { id: -1 },
        animation: { file_id: 'anim', mime_type: 'video/mp4', file_name: '../clip.mp4' },
      }),
    ).toMatchObject({ kind: 'attachment', fileId: 'anim', fileName: 'clip.mp4' })
    expect(
      telegramMediaOf({
        message_id: 4,
        chat: { id: -1 },
        document: { file_id: 'doc', file_name: 'folder/report.pdf', mime_type: 'application/pdf' },
      }),
    ).toMatchObject({ fileId: 'doc', fileName: 'report.pdf', mimeType: 'application/pdf' })
    expect(
      telegramMediaOf({
        message_id: 42,
        chat: { id: -1 },
        video: { file_id: 'clip', mime_type: 'video/mp4', file_name: 'demo.mp4' },
      }),
    ).toMatchObject({ kind: 'attachment', fileId: 'clip', fileName: 'demo.mp4' })
    expect(telegramMediaOf({ message_id: 5, chat: { id: -1 }, text: 'hello' })).toBeUndefined()
  })
})
