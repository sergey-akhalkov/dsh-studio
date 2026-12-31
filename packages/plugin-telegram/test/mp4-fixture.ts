function box(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(8 + payload.length, 0)
  header.write(type, 4, 4, 'ascii')
  return Buffer.concat([header, payload])
}

export interface TelegramMp4FixtureOptions {
  codec?: string
  secondCodec?: string
  audioCodec?: string
  withAudio?: boolean
  omitFtyp?: boolean
  omitMdat?: boolean
  highBitFtyp?: boolean
  highBitCodec?: boolean
  badEntryCount?: boolean
  duplicateHdlr?: boolean
  duplicateStsd?: boolean
  duplicateContainer?: 'mdia' | 'minf' | 'stbl'
  misplacedHdlr?: boolean
  misplacedStsd?: boolean
  extraTrackHandler?: string
  strayMdia?: boolean
  rootMdia?: boolean
  truncate?: boolean
}

/** Minimal standalone MP4 bytes understood by the bounded Telegram upload classifier. */
export function makeTelegramMp4(options: TelegramMp4FixtureOptions = {}): Buffer {
  const codec = options.codec ?? 'avc1'
  const ftypPayload = Buffer.alloc(16)
  ftypPayload.write('isom', 0, 4, 'ascii')
  ftypPayload.write('isom', 8, 4, 'ascii')
  ftypPayload.write('avc1', 12, 4, 'ascii')
  const ftyp = box('ftyp', ftypPayload)
  const makeEntry = (sampleCodec: string, highBit = false): Buffer => {
    const entry = Buffer.alloc(16)
    entry.writeUInt32BE(16, 0)
    entry.write(sampleCodec, 4, 4, 'ascii')
    if (highBit) entry[4] = (entry[4] ?? 0) | 0x80
    return entry
  }
  const makeTrack = (handler: string, sampleCodecs: string[], withDescription = true): Buffer => {
    const hdlr = box(
      'hdlr',
      Buffer.concat([Buffer.alloc(8), Buffer.from(handler, 'ascii'), Buffer.alloc(12)]),
    )
    const entries = sampleCodecs.map((sampleCodec, index) =>
      makeEntry(sampleCodec, options.highBitCodec === true && handler === 'vide' && index === 0),
    )
    const count =
      options.badEntryCount && handler === 'vide' ? sampleCodecs.length + 1 : sampleCodecs.length
    const countBytes = Buffer.alloc(4)
    countBytes.writeUInt32BE(count, 0)
    const stsd = box('stsd', Buffer.concat([Buffer.alloc(4), countBytes, ...entries]))
    const stbl = box(
      'stbl',
      options.duplicateStsd && handler === 'vide' ? Buffer.concat([stsd, stsd]) : stsd,
    )
    const minfPayload = !withDescription
      ? Buffer.alloc(0)
      : options.misplacedStsd && handler === 'vide'
        ? stsd
        : options.duplicateContainer === 'stbl' && handler === 'vide'
          ? Buffer.concat([stbl, box('stbl', Buffer.alloc(0))])
          : stbl
    const minf = box('minf', minfPayload)
    const mdiaPayload = Buffer.concat([
      ...(options.misplacedHdlr && handler === 'vide' ? [] : [hdlr]),
      ...(options.duplicateHdlr && handler === 'vide' ? [hdlr] : []),
      minf,
      ...(options.duplicateContainer === 'minf' && handler === 'vide'
        ? [box('minf', Buffer.alloc(0))]
        : []),
    ])
    const mdia = box('mdia', mdiaPayload)
    const trakPayload = Buffer.concat([
      ...(options.misplacedHdlr && handler === 'vide' ? [hdlr] : []),
      mdia,
      ...(options.duplicateContainer === 'mdia' && handler === 'vide'
        ? [box('mdia', Buffer.alloc(0))]
        : []),
    ])
    return box('trak', trakPayload)
  }
  const videoCodecs = options.secondCodec === undefined ? [codec] : [codec, options.secondCodec]
  const traks = [makeTrack('vide', videoCodecs)]
  if (options.withAudio) traks.push(makeTrack('soun', [options.audioCodec ?? 'mp4a']))
  if (options.extraTrackHandler !== undefined) {
    traks.push(makeTrack(options.extraTrackHandler, [], false))
  }
  if (options.strayMdia) traks.push(box('mdia', Buffer.alloc(0)))
  const moov = box('moov', Buffer.concat(traks))
  const mdat = box('mdat', Buffer.from('fake-h264-samples'))
  const parts: Buffer[] = []
  if (!options.omitFtyp) parts.push(ftyp)
  parts.push(moov)
  if (!options.omitMdat) parts.push(mdat)
  if (options.rootMdia) parts.push(box('mdia', Buffer.alloc(0)))
  const data = Buffer.concat(parts)
  if (options.highBitFtyp) data[4] = (data[4] ?? 0) | 0x80
  return options.truncate ? data.subarray(0, data.length - 3) : data
}
