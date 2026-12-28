#!/usr/bin/env node
/**
 * Repository wrapper over the installed mesh-core restore entry point.
 * The compiled entry point under the generated setup bundle is used so this
 * exercises the same code an installed setup runs without a source checkout.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const installedEntry = join(
  rootDir,
  'packages',
  'setup',
  'node_modules',
  '@dsh-studio',
  'mesh-core',
  'lib',
  'restore-cli.js',
)

if (!existsSync(installedEntry)) {
  console.error(
    `restore-mesh-state: installed mesh-core restore entry point was not found at ${installedEntry}; run pnpm gen and pnpm build first`,
  )
  process.exitCode = 1
} else {
  const result = spawnSync(process.execPath, [installedEntry, ...process.argv.slice(2)], {
    cwd: rootDir,
    stdio: 'inherit',
  })
  if (result.error !== undefined) {
    console.error(
      `restore-mesh-state: could not run the installed entry point: ${result.error.message}`,
    )
    process.exitCode = 1
  } else {
    process.exitCode = result.status ?? 1
  }
}
