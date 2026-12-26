#!/usr/bin/env node
/** Offline cluster bundle generator for automatic Telegram LAN mesh installation. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  type ProvisionedCluster,
  provisionCluster,
  selectLocalNode,
  verifyClusterBundle,
} from '../packages/plugin-telegram/src/host/mesh/pki.ts'

function usage(): never {
  console.error(
    [
      'Usage:',
      '  node scripts/telegram-mesh-cluster.ts init --config <template.json> --out <bundle-dir>',
      '  node scripts/telegram-mesh-cluster.ts verify --out <bundle-dir>',
      '  node scripts/telegram-mesh-cluster.ts select --out <bundle-dir> --computer <name> [--node <id>]',
    ].join('\n'),
  )
  process.exit(2)
}

function options(args: readonly string[]): Map<string, string> {
  const values = new Map<string, string>()
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === undefined || !arg.startsWith('--')) usage()
    const value = args[index + 1]
    if (value === undefined || value.startsWith('--')) usage()
    values.set(arg.slice(2), value)
    index += 1
  }
  return values
}

const [command, ...rest] = process.argv.slice(2)
const parsed = options(rest)
if (command === 'init') {
  const configPath = parsed.get('config')
  const outDir = parsed.get('out')
  if (configPath === undefined || outDir === undefined) usage()
  const template: unknown = JSON.parse(readFileSync(resolve(configPath), 'utf8'))
  const output = resolve(outDir)
  const cluster = provisionCluster(template, output)
  const verified = verifyClusterBundle(output)
  console.log(`cluster bundle: ${output}`)
  console.log(`cluster id: ${verified.clusterId}`)
  for (const node of cluster.nodes) {
    const peers = cluster.nodes.filter((peer) => peer.id !== node.id).map((peer) => peer.id)
    console.log(
      `  node ${node.id}: CN=${node.id}, host=${node.host}, port=${node.port}, peers=${peers.join(',') || '(none)'}`,
    )
  }
  console.log(
    'Install on each computer with: install.ps1 -TelegramMeshBundle <bundle-dir> -TelegramMeshNode <id>',
  )
  console.log(
    'The bundle contains private node keys and the bot token. Restrict access and delete it after installation.',
  )
} else if (command === 'verify') {
  const outDir = parsed.get('out')
  if (outDir === undefined) usage()
  const verified = verifyClusterBundle(resolve(outDir))
  console.log(`verified cluster ${verified.clusterId}: ${verified.nodes.join(', ')}`)
} else if (command === 'select') {
  const outDir = parsed.get('out')
  const computer = parsed.get('computer')
  if (outDir === undefined || computer === undefined) usage()
  const cluster = JSON.parse(
    readFileSync(resolve(outDir, 'cluster.json'), 'utf8'),
  ) as ProvisionedCluster
  const node = selectLocalNode(cluster, computer, parsed.get('node'))
  console.log(JSON.stringify(node))
} else {
  usage()
}
