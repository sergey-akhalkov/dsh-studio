/** Remote-agents Host half. Cluster services are implemented by the Host lane. */
import type { Context } from '@deepseek-ai/cordis'

export const name = '@dsh-studio/plugin-remote-agents'

export const inject: readonly string[] = []

/** Host plugin entry; the cluster service attaches here in the Host implementation lane. */
export function apply(_ctx: Context): void {
  // Scaffold: no listener, discovery, tools or admin surface before Host task 3.2.
}
