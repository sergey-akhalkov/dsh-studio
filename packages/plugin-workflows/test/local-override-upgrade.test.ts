import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installDefinition, loadApprovedDefinitions } from '../src/host/approval-store.ts'
import {
  type Definition,
  loadShippedDefinitions,
  workspaceDraftsDirectory,
} from '../src/host/definitions.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import {
  type ParityReport,
  parityLoadIssues,
  shippedFallbackForRefusedOverrides,
  templateHash,
} from '../src/host/parity.ts'

/**
 * The stale-local-override upgrade: an approved `verify` copy from the
 * pre-removal setup either binds to the removed legacy source or carries the
 * old template. Neither may silently remove the certified shipped gate. The
 * report here is synthetic, so this test does not depend on the tracked
 * artifact or on `pnpm workflows:parity` having run.
 */

const TEMP_DIRECTORIES: string[] = []

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-upgrade-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }),
  )
})

function auth(): HostAuth {
  return HostAuth.fromKey('test-workflows-host-key-0123456789')
}

function shippedVerify(): Definition {
  const found = loadShippedDefinitions().find((definition) => definition.id === 'verify')
  if (found === undefined) throw new Error('the shipped verify definition is missing')
  return found
}

/** A report that certifies the shipped verify template alone. */
function certifyShipped(verify: Definition): ParityReport {
  return {
    v: 1,
    change: 'retire-legacy-gates',
    at: '',
    baseline: 'test-baseline',
    templates: { verify: templateHash(verify) },
    settings: {
      'verify.commands': {
        type: 'non-empty string list',
        cases: [['pnpm check'], ['cargo test']],
      },
      'verify.maxBlocks': {
        type: 'positive safe integer',
        cases: [8, 129],
      },
    },
    gates: { verification: { cases: 1, mismatches: 0, status: 'pass' } },
    retained: {},
    mismatches: [],
  }
}

/** Install an approved local copy of the shipped verify definition. */
async function installVerifyCopy(
  workspace: string,
  mutate: (copy: Record<string, unknown>) => void,
): Promise<string> {
  const copy = JSON.parse(JSON.stringify(shippedVerify())) as Record<string, unknown>
  mutate(copy)
  const directory = workspaceDraftsDirectory(workspace)
  await mkdir(directory, { recursive: true })
  const draft = join(directory, 'verify.json')
  await writeFile(draft, `${JSON.stringify(copy, null, 2)}\n`, 'utf8')
  await installDefinition(workspace, draft, auth())
  return draft
}

/** The local copy with the pre-removal legacy binding in either old form. */
function withLegacyBinding(copy: Record<string, unknown>, ownership: 'own' | 'defer'): void {
  copy.settings = {
    ...(copy.settings as Record<string, unknown>),
    gateOwnership: ownership,
    legacy: { plugin: 'verification-gate', signal: 'verification-gate' },
  }
}

const preUpgradeLegacy = {
  installedLegacy: new Set(['goal-continuity', 'verification-gate']),
  enabledLegacy: new Set(['verification-gate/verification-gate']),
}

describe('stale verify override upgrade', () => {
  it('refuses a defer copy beside the enabled row and keeps the shipped gate', async () => {
    const workspace = await tempWorkspace()
    await installVerifyCopy(workspace, (copy) => withLegacyBinding(copy, 'defer'))
    const verify = shippedVerify()
    const loaded = await loadApprovedDefinitions(workspace, {
      auth: auth(),
      shipped: [verify],
      ...preUpgradeLegacy,
    })
    expect(loaded.errors.join('\n')).toMatch(/legacy ownership binding/u)
    expect(loaded.definitions.find((definition) => definition.id === 'verify')).toBe(verify)
    expect(
      loaded.definitions.find((definition) => definition.id === 'verify')?.settings.legacy,
    ).toBe(undefined)
  })

  it('refuses an own copy with the old template and keeps the shipped gate', async () => {
    const workspace = await tempWorkspace()
    await installVerifyCopy(workspace, (copy) => withLegacyBinding(copy, 'own'))
    const verify = shippedVerify()
    const loaded = await loadApprovedDefinitions(workspace, {
      auth: auth(),
      shipped: [verify],
      ...preUpgradeLegacy,
    })
    expect(loaded.errors.join('\n')).toMatch(/legacy ownership binding/u)
    expect(loaded.definitions.find((definition) => definition.id === 'verify')).toBe(verify)
  })

  it('refuses a local-only delegated step on verify and keeps the shipped gate', async () => {
    const workspace = await tempWorkspace()
    await installVerifyCopy(workspace, (copy) => {
      const steps = copy.steps as Array<Record<string, unknown>>
      steps.push({
        id: 'checkpoint',
        title: 'Legacy checkpoint',
        executor: 'main',
        prompt: 'The legacy checkpoint step.',
        evidence: { kind: 'check', source: 'verify-settings' },
        next: 'end',
        blockTurnClose: true,
        ownership: 'defer',
        legacy: { plugin: 'goal-continuity', signal: 'goal-continuity/work_checkpoint' },
      })
    })
    const verify = shippedVerify()
    const loaded = await loadApprovedDefinitions(workspace, {
      auth: auth(),
      shipped: [verify],
      installedLegacy: new Set(['goal-continuity', 'verification-gate']),
      // checkpoint.automation is off: the delegated step cannot own the gate.
      enabledLegacy: new Set(['verification-gate/verification-gate']),
    })
    expect(loaded.errors.join('\n')).toMatch(/legacy ownership binding/u)
    expect(loaded.definitions.find((definition) => definition.id === 'verify')).toBe(verify)
  })

  it('restores the certified shipped definition after a local-only hash mismatch', async () => {
    const workspace = await tempWorkspace()
    await installVerifyCopy(workspace, (copy) => {
      const steps = copy.steps as Array<Record<string, unknown>>
      steps[0] = { ...steps[0], prompt: 'Run whatever the local copy says.' }
    })
    const verify = shippedVerify()
    const loaded = await loadApprovedDefinitions(workspace, {
      auth: auth(),
      shipped: [verify],
    })
    expect(loaded.errors).toEqual([])
    const local = loaded.definitions.find((definition) => definition.id === 'verify')
    expect(local).not.toBe(verify)

    const report = certifyShipped(verify)
    const refused = parityLoadIssues(loaded.definitions, report, '/plugins/parity.json', undefined)
    expect([...refused.refused]).toContain('verify')
    const fallback = shippedFallbackForRefusedOverrides(
      loaded.definitions,
      [verify],
      refused.refused,
      report,
      '/plugins/parity.json',
      undefined,
    )
    expect([...fallback.replaced]).toEqual(['verify'])
    expect(fallback.definitions).toEqual([verify])
    expect(fallback.issues.join('\n')).toContain('re-save a copy from the installed template')
  })

  it('leaves both refused when the report is missing', async () => {
    const workspace = await tempWorkspace()
    await installVerifyCopy(workspace, (copy) => {
      const steps = copy.steps as Array<Record<string, unknown>>
      steps[0] = { ...steps[0], prompt: 'Run whatever the local copy says.' }
    })
    const verify = shippedVerify()
    const loaded = await loadApprovedDefinitions(workspace, {
      auth: auth(),
      shipped: [verify],
    })
    const path = '/plugins/parity.json'
    const refused = parityLoadIssues(loaded.definitions, undefined, path, 'not found')
    expect([...refused.refused]).toContain('verify')
    const fallback = shippedFallbackForRefusedOverrides(
      loaded.definitions,
      [verify],
      refused.refused,
      undefined,
      path,
      'not found',
    )
    expect(fallback.definitions).toEqual([])
    expect(fallback.issues.join('\n')).toContain('pnpm workflows:parity')
    expect(fallback.issues.join('\n')).toContain('neither the approved local copy')
  })

  it('leaves both refused when the shipped template fails the report', async () => {
    const workspace = await tempWorkspace()
    await installVerifyCopy(workspace, (copy) => {
      const steps = copy.steps as Array<Record<string, unknown>>
      steps[0] = { ...steps[0], prompt: 'Run whatever the local copy says.' }
    })
    const verify = shippedVerify()
    const loaded = await loadApprovedDefinitions(workspace, {
      auth: auth(),
      shipped: [verify],
    })
    const path = '/plugins/parity.json'
    const failed = {
      ...certifyShipped(verify),
      gates: { verification: { cases: 1, mismatches: 1, status: 'fail' as const } },
    }
    const refused = parityLoadIssues(loaded.definitions, failed, path, undefined)
    expect([...refused.refused]).toContain('verify')
    const fallback = shippedFallbackForRefusedOverrides(
      loaded.definitions,
      [verify],
      refused.refused,
      failed,
      path,
      undefined,
    )
    expect(fallback.definitions).toEqual([])
    expect(fallback.issues.join('\n')).toContain('neither the approved local copy')
  })
})
