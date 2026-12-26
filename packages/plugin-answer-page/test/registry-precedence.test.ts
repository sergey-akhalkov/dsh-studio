import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import SkillRegistry, { BUNDLED_SKILL_RANK } from '@deepseek-ai/dsh-skill'
import { afterAll, describe, expect, it } from 'vitest'

/**
 * The shipped registry decides the duplicate `answer-me-with-html` name, so the
 * precedence runs against the real registry and its constants: our adapter wins
 * over the upstream bundled candidate but loses to a project or user skill.
 */

const packageDir = fileURLToPath(new URL('..', import.meta.url))
/** `USER_AGENTS_RANK` in `@deepseek-ai/dsh-skill-filesystem`, not exported there. */
const USER_SKILL_RANK = 500
const UPSTREAM_BODY = '# Installed upstream skill\n\nRenderer instructions.\n'

const installed = mkdtempSync(join(tmpdir(), 'answer-page-registry-'))
mkdirSync(join(installed, 'skills', 'answer-me-with-html'), { recursive: true })
writeFileSync(
  join(installed, 'package.json'),
  JSON.stringify({ name: 'answer-me-with-html', version: '0.0.0-fixture' }),
)
writeFileSync(
  join(installed, 'skills', 'answer-me-with-html', 'SKILL.md'),
  `---\nname: answer-me-with-html\ndescription: upstream catalog line\n---\n${UPSTREAM_BODY}`,
)

afterAll(() => {
  rmSync(installed, { recursive: true, force: true })
})

interface PluginModule {
  createSkillProvider: (directory: string) => SkillProvider
}

async function loadPlugin(): Promise<PluginModule> {
  const file = join(packageDir, 'lib', 'index.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  return (await import(pathToFileURL(file).href)) as unknown as PluginModule
}

/** One competing candidate for the same skill name. */
function competingProvider(
  provider: string,
  rank: number,
  description: string,
  content: string,
): SkillProvider {
  const candidate: SkillCandidate = {
    name: 'answer-me-with-html',
    description,
    invocation: { modelInvocable: true, userInvocable: true },
    provider,
    source: 'bundled',
    rank,
    locator: content,
  }
  return {
    name: provider,
    list: () => Promise.resolve([candidate]),
    get: (loaded) =>
      Promise.resolve({
        name: loaded.name,
        description: loaded.description,
        invocation: loaded.invocation,
        provider: loaded.provider,
        source: loaded.source,
        content,
      }),
  }
}

describe('answer-page catalog precedence in the shipped registry', () => {
  it('shadows the upstream bundled candidate and appends the DSH policy', async () => {
    const plugin = await loadPlugin()
    const registry = new SkillRegistry(new Context())
    registry.registerProvider(() =>
      competingProvider('filesystem', BUNDLED_SKILL_RANK, 'upstream catalog line', UPSTREAM_BODY),
    )
    registry.registerProvider(() =>
      plugin.createSkillProvider(join(installed, 'skills', 'answer-me-with-html')),
    )

    const entries = await registry.list()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.name).toBe('answer-me-with-html')
    expect(entries[0]?.provider).toBe('dsh-studio-answer-page')
    expect(entries[0]?.description).toContain('Before composing a reply')

    const loaded = await registry.get('answer-me-with-html')
    expect(loaded?.provider).toBe('dsh-studio-answer-page')
    expect(loaded?.content.startsWith('---\nname: answer-me-with-html')).toBe(true)
    expect(loaded?.content).toContain(UPSTREAM_BODY)
    expect(loaded?.content).toContain('DeepSeek Harness adapter:')
    expect(loaded?.content).toContain('<workspace>/.tmp/answers/<slug>.md')
  })

  it('loses to a user skill, so a local override still wins', async () => {
    const plugin = await loadPlugin()
    const registry = new SkillRegistry(new Context())
    registry.registerProvider(() =>
      plugin.createSkillProvider(join(installed, 'skills', 'answer-me-with-html')),
    )
    registry.registerProvider(() =>
      competingProvider('filesystem', USER_SKILL_RANK, 'Local copy', '# local body\n'),
    )

    const entries = await registry.list()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.description).toBe('Local copy')
    expect(entries[0]?.provider).toBe('filesystem')
    expect((await registry.get('answer-me-with-html'))?.content).toBe('# local body\n')
  })
})
