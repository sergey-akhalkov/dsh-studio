import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

/**
 * A copied setup lives inside `<profile>/node_modules/@dsh-studio/setup/...`.
 * The adapter must resolve the native package installed in that same profile,
 * not a same-named package reachable by walking above the profile.
 */

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'answer-page-installed-profile-'))
const profile = join(root, 'profile')
const otherProfile = join(root, 'profiles', 'other-profile')
const missingProfile = join(root, 'profiles', 'missing-profile')
const installedAdapter = join(
  profile,
  'node_modules',
  '@dsh-studio',
  'setup',
  'node_modules',
  '@dsh-studio',
  'plugin-answer-page',
  'lib',
  'index.js',
)

function writeNative(profileRoot: string, label: string): string {
  const packageDirectory = join(profileRoot, 'node_modules', 'answer-me-with-html')
  const skillDirectory = join(packageDirectory, 'skills', 'answer-me-with-html')
  mkdirSync(skillDirectory, { recursive: true })
  writeFileSync(
    join(packageDirectory, 'package.json'),
    JSON.stringify({ name: 'answer-me-with-html', version: `0.0.0-${label}` }),
  )
  writeFileSync(
    join(skillDirectory, 'SKILL.md'),
    `---\nname: answer-me-with-html\ndescription: ${label}\n---\n# ${label}\n`,
  )
  return skillDirectory
}

mkdirSync(join(installedAdapter, '..'), { recursive: true })
copyFileSync(join(packageDir, 'lib', 'index.js'), installedAdapter)
const foreignSkill = writeNative(root, 'foreign')
const otherSkill = writeNative(otherProfile, 'other')

interface PluginModule {
  resolveUpstreamDirectory: (env?: NodeJS.ProcessEnv) => string | undefined
  createSkillProvider: (directory: string) => {
    list: () => Promise<Array<{ description: string; resourceBase?: { path?: string } }>>
  }
}

async function loadInstalled(): Promise<PluginModule> {
  if (!existsSync(installedAdapter)) throw new Error('run `pnpm build` before this test')
  return (await import(pathToFileURL(installedAdapter).href)) as unknown as PluginModule
}

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('installed profile upstream resolution', () => {
  it('ignores a same-named package above the profile when the profile has none', async () => {
    const plugin = await loadInstalled()
    expect(existsSync(join(profile, 'node_modules', 'answer-me-with-html'))).toBe(false)
    expect(existsSync(foreignSkill)).toBe(true)
    expect(plugin.resolveUpstreamDirectory({})).toBeUndefined()
  })

  it('resolves the native package directly inside the profile carrying this setup', async () => {
    const skillDirectory = writeNative(profile, 'local')
    const plugin = await loadInstalled()
    expect(plugin.resolveUpstreamDirectory({})).toBe(skillDirectory)
    const provider = plugin.createSkillProvider(skillDirectory)
    const candidates = await provider.list()
    expect(candidates).toHaveLength(1)
    expect(candidates[0]?.resourceBase?.path?.replaceAll('\\', '/')).toBe(
      skillDirectory.replaceAll('\\', '/'),
    )
    expect(candidates[0]?.description).toContain('Before composing a reply')
  })

  it('prefers an explicitly named host profile over the module location', async () => {
    const plugin = await loadInstalled()
    expect(plugin.resolveUpstreamDirectory({ DSH_PROFILE_DIR: otherProfile })).toBe(otherSkill)
    expect(plugin.resolveUpstreamDirectory({ DSH_HOME: root, DSH_PROFILE: 'other-profile' })).toBe(
      otherSkill,
    )
    // An explicitly named profile is authoritative even when it carries no native bundle.
    expect(plugin.resolveUpstreamDirectory({ DSH_PROFILE_DIR: missingProfile })).toBeUndefined()
    expect(
      plugin.resolveUpstreamDirectory({ DSH_HOME: root, DSH_PROFILE: 'missing-profile' }),
    ).toBeUndefined()
  })
})
