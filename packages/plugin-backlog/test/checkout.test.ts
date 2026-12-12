import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { provisionAutomationCheckout } from '../src/host/checkout.ts'
import { type CommandRunner, defaultCommandRunner } from '../src/host/command.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    if (cleanup !== undefined) await cleanup()
  }
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'backlog-checkout-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true })
  })
  return root
}

async function git(args: readonly string[], cwd: string): Promise<string> {
  const result = await defaultCommandRunner.run('git', args, { cwd })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout
}

describe('automation checkout', () => {
  it('clones the main checkout once and leaves its tree and index untouched', async () => {
    const root = await tempRoot()
    const main = join(root, 'main')
    await mkdir(main)
    await git(['init', '--quiet'], main)
    await git(['config', 'user.email', 'owner@example.test'], main)
    await git(['config', 'user.name', 'Owner'], main)
    await writeFile(join(main, 'README.md'), '# main\n', 'utf8')
    await git(['add', 'README.md'], main)
    await git(['commit', '--quiet', '-m', 'initial'], main)

    const beforeStatus = await git(['status', '--porcelain'], main)
    const beforeHead = await git(['rev-parse', 'HEAD'], main)
    const checkout = join(root, 'automation')
    const first = await provisionAutomationCheckout({
      mainRoot: main,
      checkoutPath: checkout,
      git: defaultCommandRunner,
    })
    expect(first).toEqual({ path: checkout, created: true })
    expect((await readFile(join(checkout, 'README.md'), 'utf8')).replaceAll('\r\n', '\n')).toBe(
      '# main\n',
    )
    expect(await git(['status', '--porcelain'], main)).toBe(beforeStatus)
    expect(await git(['rev-parse', 'HEAD'], main)).toBe(beforeHead)

    const second = await provisionAutomationCheckout({
      mainRoot: main,
      checkoutPath: checkout,
      git: defaultCommandRunner,
    })
    expect(second).toEqual({ path: checkout, created: false })
  })

  it('refuses a configured path that is not a Git checkout', async () => {
    const root = await tempRoot()
    const occupied = join(root, 'occupied')
    await mkdir(occupied)
    await writeFile(join(occupied, 'note.txt'), 'not a repo\n', 'utf8')
    await expect(
      provisionAutomationCheckout({
        mainRoot: join(root, 'main'),
        checkoutPath: occupied,
        git: defaultCommandRunner,
      }),
    ).rejects.toThrow(/not a Git checkout.*"checkout"/u)
  })

  it('refuses the main checkout itself as the automation checkout', async () => {
    const root = await tempRoot()
    await expect(
      provisionAutomationCheckout({
        mainRoot: root,
        checkoutPath: join(root, '.'),
        git: defaultCommandRunner,
      }),
    ).rejects.toThrow(/separate directory from the main checkout/u)
  })

  it('uses a plain clone and read-only probes, never a worktree or index write', async () => {
    const root = await tempRoot()
    const main = join(root, 'main')
    await mkdir(main)
    const calls: string[][] = []
    const runner: CommandRunner = {
      run(command, args) {
        calls.push([command, ...args])
        if (args[0] === 'clone') return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
        return Promise.resolve({ exitCode: 0, stdout: '.git\n', stderr: '' })
      },
    }
    const result = await provisionAutomationCheckout({
      mainRoot: main,
      checkoutPath: join(root, 'automation'),
      git: runner,
    })
    expect(result.created).toBe(true)
    expect(calls.map((call) => call[1])).toEqual(['clone', 'rev-parse'])
    for (const call of calls) {
      for (const forbidden of ['worktree', 'checkout', 'reset', 'add', 'commit', 'switch']) {
        expect(call).not.toContain(forbidden)
      }
    }
  })
})
