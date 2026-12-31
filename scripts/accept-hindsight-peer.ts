#!/usr/bin/env node
/**
 * Test-PC operator agent for the real two-voter Hindsight acceptance.
 *
 * Run from a clean candidate checkout on each remote test PC:
 *   HINDSIGHT_ACCEPT_OPERATOR_KEY=<owner secret, >= 32 chars>
 *   node scripts/accept-hindsight-peer.ts --node-id pc-b --listen-port 47910
 *
 * The agent never prints or reports the operator key or the cluster PSK. It
 * owns a throwaway temp root, starts the candidate's production Remote Agents
 * runtime and Hindsight Host controller on operator request, and blocks all
 * commands from any identity except the PSK-authenticated operator.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { hostname, tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  type AcceptanceNodeHandle,
  type AcceptanceNodeOptions,
  type AcceptanceNodeStatus,
  type AcceptanceOwnerVerification,
  startAcceptanceNode,
} from './lib/hindsight-acceptance-node.ts'
import {
  deriveOperatorKey,
  OPERATOR_KEY_ENV,
  OPERATOR_METHODS,
  openMeshOperatorServer,
} from './lib/hindsight-acceptance-operator.ts'

const USAGE = `usage: node scripts/accept-hindsight-peer.ts --node-id <id> [--listen-host <host>] [--listen-port <port>] [--repo <candidate-checkout>]

Environment:
  ${OPERATOR_KEY_ENV}  owner-provided operator secret (at least 32 characters); never printed.

The owner runs this agent on each remote test PC and passes <id>=<host>:<port>
to scripts/accept-hindsight.ts --cluster-pcs. The agent listens on the LAN;
expose it only on a trusted test network.`

interface PeerArgs {
  readonly nodeId: string
  readonly listenHost: string
  readonly listenPort: number
  readonly repo: string
}

function parseArgs(argv: readonly string[]): PeerArgs | { readonly error: string } {
  const values = new Map<string, string>()
  let help = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    if (arg === '--help' || arg === '-h') {
      help = true
      continue
    }
    if (!arg.startsWith('--')) return { error: `unexpected argument: ${arg}` }
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) return { error: `missing value for ${arg}` }
    values.set(arg.slice(2), value)
    index += 1
  }
  if (help) return { error: '__help__' }
  const nodeId = values.get('node-id') ?? ''
  if (!/^[A-Za-z0-9._-]{1,64}$/u.test(nodeId)) return { error: '--node-id is required and valid' }
  const listenHost = values.get('listen-host') ?? '0.0.0.0'
  if (listenHost.trim() === '') return { error: '--listen-host is invalid' }
  const portRaw = values.get('listen-port') ?? '47910'
  const listenPort = Number(portRaw)
  if (!Number.isSafeInteger(listenPort) || listenPort < 1 || listenPort > 65535) {
    return { error: '--listen-port is invalid' }
  }
  const repo = resolve(values.get('repo') ?? process.cwd())
  if (!existsSync(join(repo, 'packages', 'plugin-hindsight', 'lib', 'index.js'))) {
    return { error: '--repo must be a built candidate checkout' }
  }
  return { nodeId, listenHost, listenPort, repo }
}

function gitText(repo: string, args: readonly string[]): string | null {
  const result = spawnSync('git', [...args], { cwd: repo, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : null
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer()
    server.once('error', rejectPort)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => resolvePort(port))
    })
  })
}

interface PeerPrepareConfig {
  readonly expectedCommit: string
  readonly nodeId: string
  readonly clusterId: string
  readonly voters: readonly string[]
  readonly network: {
    readonly listenHost: string
    readonly listenPort: number
    readonly pskKeyBase64: string
    readonly peers: readonly {
      readonly id: string
      readonly host: string
      readonly port: number
    }[]
    readonly requestTimeoutMs?: number
  }
  readonly rpId: string
  readonly origin: string
  readonly absenceTimeoutMs?: number
  readonly raft?: AcceptanceNodeOptions['raft']
  readonly probe: AcceptanceNodeOptions['probe']
  readonly hasOwnerUi?: boolean
  readonly ownerBroker?: boolean
  readonly ownerBootstrap?: AcceptanceNodeOptions['ownerBootstrap']
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function peerConfig(value: unknown, args: PeerArgs, repoHead: string | null): PeerPrepareConfig {
  const input = record(value)
  if (input === undefined) throw new Error('prepare configuration must be an object')
  if (input.expectedCommit !== repoHead) {
    throw new Error('peer candidate checkout does not match the expected commit')
  }
  if (input.nodeId !== args.nodeId) throw new Error('prepare node id does not match the peer id')
  if (typeof input.clusterId !== 'string' || input.clusterId.trim() === '') {
    throw new Error('prepare configuration is missing a cluster id')
  }
  if (!Array.isArray(input.voters) || input.voters.length < 2) {
    throw new Error('prepare configuration requires at least two voters')
  }
  const network = record(input.network)
  if (
    network === undefined ||
    typeof network.listenHost !== 'string' ||
    typeof network.listenPort !== 'number' ||
    typeof network.pskKeyBase64 !== 'string' ||
    !Array.isArray(network.peers)
  ) {
    throw new Error('prepare configuration has an invalid cluster network')
  }
  if (typeof input.rpId !== 'string' || typeof input.origin !== 'string') {
    throw new Error('prepare configuration is missing the owner relying-party settings')
  }
  const probe = record(input.probe)
  if (
    probe === undefined ||
    typeof probe.bankId !== 'string' ||
    typeof probe.query !== 'string' ||
    typeof probe.expectedText !== 'string'
  ) {
    throw new Error('prepare configuration is missing the recall probe')
  }
  return input as unknown as PeerPrepareConfig
}

async function ownerVerification(
  args: PeerArgs,
  origin: string,
  rpId: string,
): Promise<AcceptanceOwnerVerification> {
  const module = (await import(
    pathToFileURL(
      join(args.repo, 'packages', 'plugin-remote-agents', 'lib', 'owner-verification.js'),
    ).href
  )) as {
    OwnerVerificationService: new (options: { origin: string; rpId: string }) => unknown
  }
  return new module.OwnerVerificationService({ origin, rpId }) as AcceptanceOwnerVerification
}

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2))
  if ('error' in parsed) {
    if (parsed.error === '__help__') {
      process.stdout.write(`${USAGE}\n`)
      return 0
    }
    process.stderr.write(`accept-hindsight-peer: ${parsed.error}\n${USAGE}\n`)
    return 2
  }
  const key = deriveOperatorKey(process.env[OPERATOR_KEY_ENV])
  if (key === undefined) {
    process.stderr.write(
      `accept-hindsight-peer: ${OPERATOR_KEY_ENV} must contain at least 32 characters; refusing to start\n`,
    )
    return 2
  }
  const repoHead = gitText(parsed.repo, ['rev-parse', 'HEAD'])
  if (repoHead === null) {
    process.stderr.write('accept-hindsight-peer: candidate checkout is not a git repository\n')
    return 2
  }
  let state:
    | {
        config: PeerPrepareConfig
        node: AcceptanceNodeHandle
      }
    | undefined
  let pending: PeerPrepareConfig | undefined
  const ownedRoot = mkdtempSync(join(tmpdir(), 'dsh-accept-peer-'))
  let peerClusterPort: number | undefined
  const startNode = async (config: PeerPrepareConfig): Promise<AcceptanceNodeStatus> => {
    const gatewayPort = await freePort()
    const hindsightPort = await freePort()
    const verification = await ownerVerification(parsed, config.origin, config.rpId)
    const node = await startAcceptanceNode({
      repoRoot: parsed.repo,
      nodeId: config.nodeId,
      clusterId: config.clusterId,
      voters: config.voters,
      network: config.network,
      stateDir: join(ownedRoot, 'node-state'),
      dataDir: join(ownedRoot, 'hindsight'),
      gatewayPort,
      hindsightPort,
      rpId: config.rpId,
      origin: config.origin,
      ...(config.ownerBootstrap === undefined ? {} : { ownerBootstrap: config.ownerBootstrap }),
      hasOwnerUi: config.hasOwnerUi === true,
      ownerBroker: config.ownerBroker === true,
      verification,
      credentialFile: join(ownedRoot, 'credentials.yaml'),
      ...(config.absenceTimeoutMs === undefined
        ? {}
        : { absenceTimeoutMs: config.absenceTimeoutMs }),
      ...(config.raft === undefined ? {} : { raft: config.raft }),
      probe: config.probe,
    })
    state = { config, node }
    return await node.status()
  }
  const server = await openMeshOperatorServer({
    repoRoot: parsed.repo,
    nodeId: parsed.nodeId,
    host: parsed.listenHost,
    port: parsed.listenPort,
    key,
    onRequest: async (method, params) => {
      if (method === OPERATOR_METHODS.describe) {
        const dirty = gitText(parsed.repo, ['status', '--porcelain', '--untracked-files=no'])
        peerClusterPort ??= await freePort()
        return {
          nodeId: parsed.nodeId,
          hostname: hostname(),
          platform: process.platform,
          arch: process.arch,
          repoHead,
          repoDirty: dirty === null ? null : dirty !== '',
          nodeRunning: state !== undefined,
          clusterPort: peerClusterPort,
        }
      }
      if (method === OPERATOR_METHODS.prepare) {
        if (state !== undefined) throw new Error('peer node is already prepared')
        const config = peerConfig(params, parsed, repoHead)
        if (config.ownerBootstrap !== undefined || config.hasOwnerUi === true) {
          throw new Error('remote peers cannot bootstrap owner authority')
        }
        pending = config
        try {
          return await startNode(config)
        } catch (error) {
          pending = undefined
          throw error
        }
      }
      if (method === OPERATOR_METHODS.start) {
        if (state !== undefined) return await state.node.status()
        const config = pending
        if (config === undefined) throw new Error('peer node has not been prepared')
        return await startNode(config)
      }
      if (method === OPERATOR_METHODS.stop) {
        if (state === undefined) return { nodeId: parsed.nodeId, running: false }
        const config = state.config
        await state.node.stop()
        state = undefined
        pending = config
        return { nodeId: parsed.nodeId, running: false }
      }
      if (method === OPERATOR_METHODS.status) {
        if (state === undefined) return { nodeId: parsed.nodeId, running: false }
        return await state.node.status()
      }
      if (method === OPERATOR_METHODS.dispose) {
        if (state !== undefined) {
          await state.node.stop()
          state = undefined
        }
        pending = undefined
        return { nodeId: parsed.nodeId, disposed: true }
      }
      throw new Error('operator method is not supported')
    },
  })
  process.stdout.write(
    `accept-hindsight-peer: ready node=${parsed.nodeId} listen=${parsed.listenHost}:${String(server.port)} repo=${relative(process.cwd(), parsed.repo) || '.'}\n`,
  )
  const shutdown = async (): Promise<void> => {
    try {
      if (state !== undefined) await state.node.stop()
    } catch {
      // Best-effort shutdown.
    }
    await server.close().catch(() => undefined)
    try {
      rmSync(resolve(ownedRoot), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    } catch {
      // Best-effort cleanup of the peer-owned temp root.
    }
  }
  await new Promise<void>((resolvePromise) => {
    const stop = (): void => {
      void shutdown().finally(resolvePromise)
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
  return 0
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error: unknown) => {
    process.stderr.write(
      `accept-hindsight-peer: fatal: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    process.exitCode = 1
  })
