import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMap, isSeq, parseDocument } from 'yaml'

/** Deterministic tracked document describing one profile's saved selection. */
export interface SelectionSnapshot {
  readonly schemaVersion: 1
  readonly profile: string
  readonly bundles: readonly string[]
  readonly plugins: Readonly<Record<string, boolean>>
}

function readText(filename: string): string | undefined {
  try {
    return readFileSync(filename, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function parsePatch(
  text: string | undefined,
  label: string,
): ReturnType<typeof parseDocument> | undefined {
  if (text === undefined) return undefined
  const document = parseDocument(text)
  const error = document.errors[0]
  if (error !== undefined) throw new Error(`${label} is not valid YAML: ${error.message}`)
  if (document.contents !== null && !isSeq(document.contents)) {
    throw new Error(`${label} must be a YAML array`)
  }
  return document
}

interface PatchRow {
  readonly id?: string
  readonly disabled?: unknown
  readonly insert?: unknown
}

function topLevelRows(document: ReturnType<typeof parseDocument> | undefined): PatchRow[] {
  if (document === undefined || !isSeq(document.contents)) return []
  return document.contents.items.flatMap((item) => {
    if (!isMap(item)) return []
    const id = item.get('id')
    const insert = item.get('insert')
    if (typeof id !== 'string' && insert === undefined) return []
    return [
      {
        ...(typeof id === 'string' ? { id } : {}),
        disabled: item.get('disabled'),
        insert,
      },
    ]
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read the saved plugin selection from the profile files. The setup bundle's
 * own patch supplies every inserted row and its shipped disablement; literal
 * profile overrides are then applied in order, exactly as a restart would
 * compose them. Runtime state is deliberately not consulted: a paused HMR
 * recomposition must not make an older selection overwrite the saved one.
 * @param profileDir - absolute directory of the profile whose files are read.
 * @param profileName - profile identity recorded in the document.
 * @param setupPatch - optional override for the installed setup patch, used by tests.
 * @returns the profile's saved selection.
 */
export function readSelection(
  profileDir: string,
  profileName: string,
  setupPatch?: string,
): SelectionSnapshot {
  const manifestText = readText(join(profileDir, 'package.json'))
  if (manifestText === undefined) throw new Error(`profile manifest is missing in ${profileDir}`)
  const manifest: unknown = JSON.parse(manifestText)
  const dsh = isRecord(manifest) ? manifest.dsh : undefined
  const profile = isRecord(dsh) ? dsh.profile : undefined
  const selected = isRecord(profile) ? profile.bundles : undefined
  const bundles = Array.isArray(selected)
    ? selected.filter((name): name is string => typeof name === 'string')
    : []

  const setupFile =
    setupPatch ?? join(profileDir, 'node_modules', '@dsh-studio', 'setup', 'cordis.patch.yml')
  const setupText = readText(setupFile)
  if (setupText === undefined)
    throw new Error(`installed @dsh-studio/setup patch is missing at ${setupFile}`)
  const setupRows = new Map<string, boolean>()
  for (const entry of topLevelRows(parsePatch(setupText, '@dsh-studio/setup patch'))) {
    if (!isSeq(entry.insert)) continue
    for (const row of entry.insert.items) {
      if (!isMap(row)) continue
      const id = row.get('id')
      if (typeof id !== 'string') continue
      setupRows.set(id, row.get('disabled') !== true)
    }
  }
  for (const entry of topLevelRows(parsePatch(setupText, '@dsh-studio/setup patch'))) {
    if (entry.id === undefined || !setupRows.has(entry.id) || typeof entry.disabled !== 'boolean')
      continue
    setupRows.set(entry.id, !entry.disabled)
  }

  const profileText = readText(join(profileDir, 'cordis.patch.yml'))
  for (const entry of topLevelRows(parsePatch(profileText, 'profile cordis.patch.yml'))) {
    if (entry.id === undefined || !setupRows.has(entry.id) || typeof entry.disabled !== 'boolean')
      continue
    setupRows.set(entry.id, !entry.disabled)
  }

  const plugins = Object.fromEntries(
    [...setupRows.entries()].sort(([left], [right]) => left.localeCompare(right)),
  )
  return { schemaVersion: 1, profile: profileName, bundles, plugins }
}

/**
 * Serialize a selection as the stable tracked JSON document.
 * @param snapshot - selection to render.
 * @returns pretty-printed JSON with one trailing newline.
 */
export function formatSelection(snapshot: SelectionSnapshot): string {
  return `${JSON.stringify(snapshot, null, 2)}\n`
}
