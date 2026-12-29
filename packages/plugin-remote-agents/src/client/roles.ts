export type NodeRole = 'voter' | 'worker' | 'both'
export type NodeRoleState = NodeRole | 'none'
export type RoleChangeKind = 'voter.add' | 'voter.remove' | 'worker.add' | 'worker.remove'

export function roleOfNode(
  voters: readonly string[] | undefined,
  workers: readonly string[] | undefined,
  nodeId: string,
): NodeRoleState {
  const voter = voters?.includes(nodeId) === true
  const worker = workers?.includes(nodeId) === true
  if (voter && worker) return 'both'
  if (voter) return 'voter'
  if (worker) return 'worker'
  return 'none'
}

export function roleLabel(role: NodeRoleState): string {
  if (role === 'both') return 'Participant and worker'
  if (role === 'voter') return 'Participant'
  if (role === 'worker') return 'Worker'
  return 'Paired only'
}

/** Proofs required by `changeNodeRole` for a current to target transition. */
export function roleChangeKinds(current: NodeRoleState, target: NodeRole): RoleChangeKind[] {
  const currentVoter = current === 'voter' || current === 'both'
  const currentWorker = current === 'worker' || current === 'both'
  const wantVoter = target !== 'worker'
  const wantWorker = target !== 'voter'
  const kinds: RoleChangeKind[] = []
  if (currentVoter && !wantVoter) kinds.push('voter.remove')
  if (currentWorker && !wantWorker) kinds.push('worker.remove')
  if (!currentVoter && wantVoter) kinds.push('voter.add')
  if (!currentWorker && wantWorker) kinds.push('worker.add')
  return kinds
}
