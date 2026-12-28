import z from '@deepseek-ai/schemastery'
import type { ReviewerId } from './reviewers.js'

/** Row configuration; `reviewers` defaults to Codex for every review kind. */
export interface OpenSpecPluginConfig {
  autoInstall?: boolean
  cacheDir?: string
  executable?: string
  updateIntervalHours?: number
  alwaysOn?: boolean
  reviewers?: {
    spec?: ReviewerId
    lane?: ReviewerId
    integration?: ReviewerId
  }
}

const reviewer = z
  .union([z.const('codex'), z.const('claude'), z.const('subagent')])
  .description('Reviewer tool: Codex, Claude or Subagent')

const configSchema = z.object({
  autoInstall: z
    .boolean()
    .description('Automatically install and refresh the managed OpenSpec CLI'),
  cacheDir: z.string().description('Private directory for the managed OpenSpec runtime and skills'),
  executable: z.string().description('Explicit OpenSpec CLI executable path'),
  updateIntervalHours: z
    .number()
    .min(1)
    .description('Hours between managed OpenSpec CLI update checks'),
  alwaysOn: z.boolean().description('Show the always-on OpenSpec change-delegation section'),
  reviewers: z
    .object({
      spec: reviewer.default('codex').volatile().description('Reviewer for spec and plan review'),
      lane: reviewer.default('codex').volatile().description('Reviewer for lane reviews'),
      integration: reviewer
        .default('codex')
        .volatile()
        .description('Reviewer for integration review'),
    })
    .default({ spec: 'codex', lane: 'codex', integration: 'codex' })
    .description('Reviewer tool preferences; models stay with each provider'),
})

/** Cordis schema hook consumed by the Plugins page configuration form. */
export const Config: ReturnType<typeof z.object> = configSchema
