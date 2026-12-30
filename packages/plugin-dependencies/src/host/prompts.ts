import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export type PromptAsset = 'bootstrap.md' | 'maintenance.md' | 'escalation.md'

/** Private first-line marker identifying plugin-owned bootstrap tasks. */
export const BOOTSTRAP_MARKER = '<!-- dsh-studio:dependencies bootstrap=1 -->'

const cache = new Map<PromptAsset, string>()

/** Read a packaged prompt asset from source or built-lib layouts. */
export function loadPromptAsset(name: PromptAsset): string {
  const cached = cache.get(name)
  if (cached !== undefined) return cached
  const candidates = [
    fileURLToPath(new URL(`../../assets/${name}`, import.meta.url)),
    fileURLToPath(new URL(`../assets/${name}`, import.meta.url)),
  ]
  for (const file of candidates) {
    if (!existsSync(file)) continue
    const text = readFileSync(file, 'utf8')
    cache.set(name, text)
    return text
  }
  throw new Error(`dependencies: packaged prompt asset ${name} is missing`)
}

export function bootstrapPrompt(): string {
  return loadPromptAsset('bootstrap.md').trim()
}

/** True when a Schedule task prompt is a plugin-owned bootstrap instruction. */
export function isBootstrapPrompt(prompt: string): boolean {
  return prompt.trimStart().startsWith(BOOTSTRAP_MARKER) || prompt.trim() === bootstrapPrompt()
}

export function maintenancePrompt(): string {
  return loadPromptAsset('maintenance.md').trim()
}

export function escalationPrompt(): string {
  return loadPromptAsset('escalation.md').trim()
}

export function promptHash(prompt: string): string {
  return createHash('sha256').update(prompt).digest('hex').slice(0, 24)
}

export const TASK_TITLE_PREFIX = 'Dependencies — '
const MAX_TITLE_LENGTH = 120

/** Task title bounded to Schedule's 120-character limit. */
export function taskTitleFor(repositoryTitle: string): string {
  const clean = repositoryTitle.trim().replace(/\s+/gu, ' ') || 'Repository'
  const available = MAX_TITLE_LENGTH - TASK_TITLE_PREFIX.length
  const suffix = clean.length <= available ? clean : `${clean.slice(0, available - 1).trimEnd()}…`
  return `${TASK_TITLE_PREFIX}${suffix}`
}
