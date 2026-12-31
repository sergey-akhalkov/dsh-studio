function box(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(8 + payload.length, 0)
  header.write(type, 4, 4, 'ascii')
  return Buffer.concat([header, payload])
}

export interface Mp4FixtureOptions {
  width?: number
  height?: number
  durationMs?: number
  codec?: string
  withAudio?: boolean
  omitFtyp?: boolean
  omitMoov?: boolean
  truncateMoov?: boolean
}

/** Minimal complete ISO BMFF fixture accepted by the structural MP4 validator. */
export function makeMp4(options: Mp4FixtureOptions = {}): Buffer {
  const width = options.width ?? 640
  const height = options.height ?? 360
  const durationMs = options.durationMs ?? 80
  const codec = options.codec ?? 'avc1'
  const ftypPayload = Buffer.alloc(16)
  ftypPayload.write('isom', 0, 4, 'ascii')
  ftypPayload.writeUInt32BE(0x200, 4)
  ftypPayload.write('isom', 8, 4, 'ascii')
  ftypPayload.write('avc1', 12, 4, 'ascii')
  const ftyp = box('ftyp', ftypPayload)

  const mvhdPayload = Buffer.alloc(100)
  mvhdPayload.writeUInt32BE(1000, 12)
  mvhdPayload.writeUInt32BE(durationMs, 16)
  mvhdPayload.writeUInt32BE(2, 96)
  const mvhd = box('mvhd', mvhdPayload)

  const tkhdPayload = Buffer.alloc(84)
  tkhdPayload.writeUInt32BE(1, 12)
  tkhdPayload.writeUInt32BE(Math.round(width * 65536), 76)
  tkhdPayload.writeUInt32BE(Math.round(height * 65536), 80)
  const tkhd = box('tkhd', tkhdPayload)

  const mdhdPayload = Buffer.alloc(24)
  mdhdPayload.writeUInt32BE(1000, 12)
  mdhdPayload.writeUInt32BE(durationMs, 16)
  const mdhd = box('mdhd', mdhdPayload)

  const makeTrack = (handler: string, sampleCodec: string): Buffer => {
    const hdlrPayload = Buffer.alloc(24)
    hdlrPayload.write(handler, 8, 4, 'ascii')
    const hdlr = box('hdlr', hdlrPayload)
    const stsdPayload = Buffer.alloc(24)
    stsdPayload.writeUInt32BE(1, 4)
    stsdPayload.writeUInt32BE(16, 8)
    stsdPayload.write(sampleCodec, 12, 4, 'ascii')
    const stsd = box('stsd', stsdPayload)
    const stbl = box('stbl', stsd)
    const minf = box('minf', stbl)
    const mdia = box('mdia', Buffer.concat([mdhd, hdlr, minf]))
    const trackTkhd = handler === 'vide' ? tkhd : box('tkhd', tkhdPayload)
    return box('trak', Buffer.concat([trackTkhd, mdia]))
  }

  const traks = [makeTrack('vide', codec)]
  if (options.withAudio) traks.push(makeTrack('soun', 'mp4a'))
  const moov = box('moov', Buffer.concat([mvhd, ...traks]))
  const parts = options.omitFtyp ? [] : [ftyp]
  if (!options.omitMoov) parts.push(options.truncateMoov ? moov.subarray(0, moov.length - 4) : moov)
  return Buffer.concat(parts)
}
