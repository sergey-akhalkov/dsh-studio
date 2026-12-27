import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { NativeLocator, NativeWindow } from './contracts.js'
import { RecorderError } from './errors.js'
import { packageRootFrom } from './paths.js'

const execFileAsync = promisify(execFile)

export class WindowsNativeLocator implements NativeLocator {
  readonly #script = join(packageRootFrom(import.meta.url), 'scripts', 'locate-windows.ps1')

  async listWindows(): Promise<NativeWindow[]> {
    if (process.platform !== 'win32') return []
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.#script],
        { timeout: 8_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      )
      const parsed = JSON.parse(stdout.trim() || '[]') as unknown
      if (!Array.isArray(parsed)) throw new Error('locator returned a non-array')
      return parsed.map((item) => this.#parse(item))
    } catch (error) {
      throw new RecorderError(
        'window_locator_unavailable',
        `DSH window lookup failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  #parse(value: unknown): NativeWindow {
    if (typeof value !== 'object' || value === null) throw new Error('invalid window entry')
    const item = value as Record<string, unknown>
    const num = (key: string): number => {
      const raw = item[key]
      if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new Error(`invalid ${key}`)
      return raw
    }
    return {
      hwnd: String(item.hwnd ?? ''),
      title: String(item.title ?? ''),
      className: String(item.className ?? ''),
      processId: num('processId'),
      executablePath: String(item.executablePath ?? ''),
      clientX: num('clientX'),
      clientY: num('clientY'),
      clientWidth: num('clientWidth'),
      clientHeight: num('clientHeight'),
      visible: item.visible === true,
      minimized: item.minimized === true,
    }
  }
}
