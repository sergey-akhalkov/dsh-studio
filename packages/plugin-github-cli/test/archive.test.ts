import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  extractGhArchive,
  MAX_ARCHIVE_BYTES,
  MAX_ARCHIVE_ENTRIES,
  MAX_UNPACKED_BYTES,
} from '../src/host/archive.js'
import { makeGhZip, makeTarGz } from './helpers.js'

function patchZipDeclaredSize(zip: Uint8Array, size: number): Uint8Array {
  const copy = zip.slice()
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
  for (let offset = 0; offset + 30 <= copy.length; offset++) {
    const signature = view.getUint32(offset, true)
    if (signature === 0x04034b50) view.setUint32(offset + 22, size, true)
    if (signature === 0x02014b50) view.setUint32(offset + 24, size, true)
  }
  return copy
}

describe('GitHub CLI archive extraction', () => {
  it('extracts only the executable from the real zip and tar layouts', () => {
    const zip = makeGhZip('zip-binary', 'bin/gh.exe', {
      LICENSE: strToU8('license'),
      'share/doc/readme': strToU8('docs'),
    })
    expect(Buffer.from(extractGhArchive('gh_2.108.0_windows_amd64.zip', zip)).toString()).toBe(
      'zip-binary',
    )
    const tar = makeTarGz([
      { name: 'gh_2.108.0_linux_amd64/LICENSE', content: 'license' },
      { name: 'gh_2.108.0_linux_amd64/share/man/man1/gh.1', content: 'man' },
      { name: 'gh_2.108.0_linux_amd64/bin/gh', content: 'tar-binary' },
    ])
    expect(Buffer.from(extractGhArchive('gh_2.108.0_linux_amd64.tar.gz', tar)).toString()).toBe(
      'tar-binary',
    )
  })

  it('extracts gh from macOS ZIP assets for both architectures', () => {
    for (const arch of ['amd64', 'arm64']) {
      const zip = makeGhZip('mac-binary', 'gh_2.108.0_macOS_amd64/bin/gh', {
        'gh_2.108.0_macOS_amd64/LICENSE': strToU8('license'),
      })
      expect(Buffer.from(extractGhArchive(`gh_2.108.0_macOS_${arch}.zip`, zip)).toString()).toBe(
        'mac-binary',
      )
    }
    expect(() =>
      extractGhArchive('gh_2.108.0_windows_amd64.zip', makeGhZip('x', 'bin/gh')),
    ).toThrow('gh.exe')
  })

  it('rejects traversal, absolute paths, missing and ambiguous executables', () => {
    expect(() =>
      extractGhArchive('gh_1.0.0_windows_amd64.zip', makeGhZip('x', '../gh.exe')),
    ).toThrow('unsafe')
    expect(() =>
      extractGhArchive('gh_1.0.0_windows_amd64.zip', makeGhZip('x', '/bin/gh.exe')),
    ).toThrow('unsafe')
    expect(() =>
      extractGhArchive('gh_1.0.0_windows_amd64.zip', makeGhZip('x', 'bin/other.exe')),
    ).toThrow('exactly one')
    const ambiguous = zipSync({ 'a/gh.exe': strToU8('a'), 'b/gh.exe': strToU8('b') })
    expect(() => extractGhArchive('gh_1.0.0_windows_amd64.zip', ambiguous)).toThrow('ambiguous')
  })

  it('rejects unsafe tar entries, links, malformed entries and ambiguity', () => {
    expect(() =>
      extractGhArchive(
        'gh_1.0.0_linux_amd64.tar.gz',
        makeTarGz([{ name: '../bin/gh', content: 'x' }]),
      ),
    ).toThrow('unsafe')
    expect(() =>
      extractGhArchive(
        'gh_1.0.0_linux_amd64.tar.gz',
        makeTarGz([
          { name: 'bin/gh', content: 'x' },
          { name: 'bin/link', content: 'target', type: '2' },
        ]),
      ),
    ).toThrow('link')
    expect(() =>
      extractGhArchive(
        'gh_1.0.0_linux_amd64.tar.gz',
        makeTarGz([
          { name: 'bin/gh', content: 'x' },
          { name: 'other/gh', content: 'y' },
        ]),
      ),
    ).toThrow('exactly one')
    expect(() =>
      extractGhArchive(
        'gh_1.0.0_linux_amd64.tar.gz',
        makeTarGz([{ name: 'bin/other', content: 'x' }]),
      ),
    ).toThrow('exactly one')
    const truncated = makeTarGz([{ name: 'bin/gh', content: 'x' }])
    expect(() =>
      extractGhArchive('gh_1.0.0_linux_amd64.tar.gz', truncated.subarray(0, 20)),
    ).toThrow()
  })

  it('rejects oversized archives, declared unpacked sizes and entry counts', () => {
    expect(() =>
      extractGhArchive('gh_1.0.0_windows_amd64.zip', new Uint8Array(MAX_ARCHIVE_BYTES + 1)),
    ).toThrow('size limit')
    // fflate 0.8.4 rejects declared sizes above its DEFLATE bound before the filter
    // runs, so a stored entry supplies the compressed bytes that bound requires.
    const huge = patchZipDeclaredSize(
      zipSync({ 'bin/gh.exe': new Uint8Array(300_000) }, { level: 0 }),
      MAX_UNPACKED_BYTES + 1,
    )
    expect(() => extractGhArchive('gh_1.0.0_windows_amd64.zip', huge)).toThrow('unpacked size')
    const many: Record<string, Uint8Array> = {}
    for (let index = 0; index <= MAX_ARCHIVE_ENTRIES; index++) many[`f${index}`] = new Uint8Array(0)
    many['bin/gh.exe'] = strToU8('x')
    expect(() => extractGhArchive('gh_1.0.0_windows_amd64.zip', zipSync(many))).toThrow(
      'too many entries',
    )
  })
})
