import { existsSync, readFileSync } from 'node:fs'

// Synthetic local owner-only login/MFA dependency probe. The production
// resolver executes this configured command as an independent OS process.
const [, , challengePath, approvalPath] = process.argv

function read(path) {
  if (path === undefined || !existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

const challenge = read(challengePath)
const approval = read(approvalPath)
const action = process.env.GOAL_CONTROLLER_BLOCKER_ACTION
const category = process.env.GOAL_CONTROLLER_BLOCKER_CATEGORY
const ok =
  challenge?.state === 'awaiting-owner' &&
  challenge?.category === category &&
  challenge?.action === action &&
  typeof challenge?.nonce === 'string' &&
  challenge.nonce.length > 0 &&
  approval?.approvedBy === 'local-owner' &&
  approval?.nonce === challenge.nonce &&
  approval?.action === action

process.exit(ok ? 0 : 1)
