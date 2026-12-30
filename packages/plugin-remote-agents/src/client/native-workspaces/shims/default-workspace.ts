// @ts-nocheck
/** DSH 0.4.0-rc.2 baseline default-workspace title fold. */
export const DEFAULT_WORKSPACE_DIRECTORY = 'default-workspace'

export function workspaceDisplayTitle(title: string, localizedDefault: string): string {
  return title === DEFAULT_WORKSPACE_DIRECTORY ? localizedDefault : title
}
