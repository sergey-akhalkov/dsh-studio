import { describe, expect, it } from 'vitest'
import { parseRecorderArgs } from '../src/host/tools.js'

describe('computer_recording arguments', () => {
  it('accepts only the documented operation fields', () => {
    expect(
      parseRecorderArgs({
        operation: 'start',
        requestId: 'req-1',
        target: 'preview-1',
        maxDurationSeconds: 10,
        maxOutputBytes: 1_000_000,
      }),
    ).toEqual({
      operation: 'start',
      requestId: 'req-1',
      target: 'preview-1',
      maxDurationSeconds: 10,
      maxOutputBytes: 1_000_000,
    })
  })

  it('rejects caller-supplied native handles, paths and unknown fields', () => {
    expect(() => parseRecorderArgs({ operation: 'start', requestId: 'x', hwnd: '1234' })).toThrow(
      /does not accept hwnd/,
    )
    expect(() =>
      parseRecorderArgs({ operation: 'stop', recordingId: 'x', executable: 'x.exe' }),
    ).toThrow(/does not accept executable/)
    expect(() => parseRecorderArgs({ operation: 'launch' })).toThrow(/operation must be/)
    expect(() =>
      parseRecorderArgs({ operation: 'start', requestId: 'x', maxOutputBytes: 1.5 }),
    ).toThrow(/must be an integer/)
  })
})
