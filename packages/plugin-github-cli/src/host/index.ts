import type { Context } from '@deepseek-ai/cordis'
import { createSkillProvider } from './skill.js'

/**
 * GitHub CLI plugin: registers the on-demand capability guide here; the managed
 * runtime, tools, guard, and process PATH ownership are wired in this module.
 */

export const name = '@dsh-studio/plugin-github-cli'
export const inject = ['tools', 'skills']

export function apply(ctx: Context): void {
  ctx.skills.registerProvider(() => createSkillProvider())
}
