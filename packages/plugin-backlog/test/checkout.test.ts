import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  provisionAutomationCheckout,
  readCheckoutHead,
  validateAutomationCheckout,
} from '../src/host/checkout.ts'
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

/** A main checkout with the repository remote the automation clone must use. */
async function repository(root: string): Promise<{ main: string; remote: string }> {
  const remote = join(root, 'remote.git')
  const main = join(root, 'main')
  await git(['init', '--quiet', '--bare', '--initial-branch=main', remote], root)
  await mkdir(main)
  await git(['init', '--quiet', '--initial-branch=main'], main)
  await git(['config', 'user.email', 'owner@example.test'], main)
  await git(['config', 'user.name', 'Owner'], main)
  await writeFile(join(main, 'README.md'), '# main\n', 'utf8')
  await git(['add', 'README.md'], main)
  await git(['commit', '--quiet', '-m', 'initial'], main)
  await git(['remote', 'add', 'origin', remote], main)
  await git(['push', '--quiet', '-u', 'origin', 'main'], main)
  return { main, remote }
}

describe('automation checkout', () => {
  it('clones the repository remote once and leaves the main tree and index untouched', async () => {
    const root = await tempRoot()
    const { main, remote } = await repository(root)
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
    // The dedicated clone carries the repository remote, never the local main path.
    expect((await git(['remote', 'get-url', 'origin'], checkout)).trim()).toBe(remote)
    expect((await git(['remote', 'get-url', 'origin'], checkout)).trim()).not.toBe(main)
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

  it('refuses a checkout inside the main checkout', async () => {
    const root = await tempRoot()
    const { main } = await repository(root)
    await expect(
      provisionAutomationCheckout({
        mainRoot: main,
        checkoutPath: join(main, 'automation'),
        git: defaultCommandRunner,
      }),
    ).rejects.toThrow(/must not be inside the main checkout/u)
  })

  it('refuses a main checkout without a repository remote', async () => {
    const root = await tempRoot()
    const main = join(root, 'main')
    await mkdir(main)
    await git(['init', '--quiet'], main)
    await expect(
      provisionAutomationCheckout({
        mainRoot: main,
        checkoutPath: join(root, 'automation'),
        git: defaultCommandRunner,
      }),
    ).rejects.toThrow(/no "origin" remote.*GitHub repository as origin/u)
  })

  it('refuses an existing checkout whose origin is the local main path', async () => {
    const root = await tempRoot()
    const { main } = await repository(root)
    const checkout = join(root, 'automation')
    await provisionAutomationCheckout({
      mainRoot: main,
      checkoutPath: checkout,
      git: defaultCommandRunner,
    })
    await git(['remote', 'set-url', 'origin', main], checkout)
    await expect(
      provisionAutomationCheckout({
        mainRoot: main,
        checkoutPath: checkout,
        git: defaultCommandRunner,
      }),
    ).rejects.toThrow(/origin .* is not the main repository remote/u)
    await expect(
      validateAutomationCheckout({
        mainRoot: main,
        checkoutPath: checkout,
        git: defaultCommandRunner,
      }),
    ).rejects.toThrow(/origin .* is not the main repository remote/u)
  })

  it('refuses a linked worktree as the automation checkout', async () => {
    const root = await tempRoot()
    const { main } = await repository(root)
    const linked = join(root, 'linked')
    await git(['worktree', 'add', '--quiet', linked, 'main'], main).catch(async () => {
      // A bare-remote push leaves no local branch name; create one and retry.
      await git(['worktree', 'add', '--quiet', linked, 'HEAD'], main)
    })
    await expect(
      validateAutomationCheckout({
        mainRoot: main,
        checkoutPath: linked,
        git: defaultCommandRunner,
      }),
    ).rejects.toThrow(/linked worktree/u)
  })

  it('validates a dedicated clone and rejects the main checkout', async () => {
    const root = await tempRoot()
    const { main } = await repository(root)
    const checkout = join(root, 'automation')
    await provisionAutomationCheckout({
      mainRoot: main,
      checkoutPath: checkout,
      git: defaultCommandRunner,
    })
    await expect(
      validateAutomationCheckout({
        mainRoot: main,
        checkoutPath: checkout,
        git: defaultCommandRunner,
      }),
    ).resolves.toBe(checkout)
    await expect(
      validateAutomationCheckout({
        mainRoot: main,
        checkoutPath: main,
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
        if (args[0] === 'remote') {
          return Promise.resolve({
            exitCode: 0,
            stdout: join(root, 'remote.git') + '\n',
            stderr: '',
          })
        }
        return Promise.resolve({ exitCode: 0, stdout: '.git\n', stderr: '' })
      },
    }
    const result = await provisionAutomationCheckout({
      mainRoot: main,
      checkoutPath: join(root, 'automation'),
      git: runner,
    })
    expect(result.created).toBe(true)
    expect(calls.map((call) => call[1])).toEqual(['remote', 'clone', 'rev-parse', 'remote'])
    expect(calls[1]).toContain(join(root, 'remote.git'))
    expect(calls[1]).not.toContain(main)
    for (const call of calls) {
      for (const forbidden of ['worktree', 'checkout', 'reset', 'add', 'commit', 'switch']) {
        expect(call).not.toContain(forbidden)
      }
    }
  })

  it('reads the branch and revision a resumed session verifies', async () => {
    const root = await tempRoot()
    const { main } = await repository(root)
    const first = await readCheckoutHead({ root: main, git: defaultCommandRunner })
    expect(first.branch).toBe('main')
    expect(first.revision).toBe((await git(['rev-parse', 'HEAD'], main)).trim())

    // Another session committed while the owner was away: the shared checkout
    // moved, so a resumed operation can no longer match the revision it selected.
    await writeFile(join(main, 'README.md'), '# moved\n', 'utf8')
    await git(['add', 'README.md'], main)
    await git(['commit', '--quiet', '-m', 'moved'], main)
    const resumed = await readCheckoutHead({ root: main, git: defaultCommandRunner })
    expect(resumed.branch).toBe('main')
    expect(resumed.revision).not.toBe(first.revision)
    expect(resumed.revision).toBe((await git(['rev-parse', 'HEAD'], main)).trim())

    await expect(
      readCheckoutHead({ root: join(root, 'missing'), git: defaultCommandRunner }),
    ).rejects.toThrow(/cannot read the automation checkout branch/u)
  })
})
