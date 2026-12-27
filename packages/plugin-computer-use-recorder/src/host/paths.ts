import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Source modules live in src/host; emitted modules live in lib. Both resolve to the package root. */
export function packageRootFrom(moduleUrl: string): string {
  const dir = dirname(fileURLToPath(moduleUrl))
  return basename(dir) === 'lib' ? resolve(dir, '..') : resolve(dir, '..', '..')
}
