declare module 'ogg-opus-decoder' {
  export interface OpusDecodedAudio {
    channelData: Float32Array[]
    samplesDecoded: number
    sampleRate: number
    errors: { message: string }[]
  }

  export class OggOpusDecoder {
    constructor(options?: { forceStereo?: boolean; sampleRate?: 16000 | 48000 })
    ready: Promise<void>
    reset(): Promise<void>
    free(): void
    decodeFile(data: Uint8Array): Promise<OpusDecodedAudio>
  }
}
