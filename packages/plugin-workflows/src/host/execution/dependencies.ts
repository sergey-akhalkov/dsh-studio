/**
 * Dependency and write-conflict facts for continuous execution planning.
 * Prerequisites release at the earliest verified revision: a committed
 * contract can release interface consumers before producer behavior is done.
 */

export type PrerequisiteKind =
  | 'contract_committed'
  | 'implementation_ready'
  | 'review_passed'
  | 'integrated'
  | 'resource_released'
  | 'owner_decision_received'

export interface LanePrerequisite {
  readonly kind: PrerequisiteKind
  readonly targetId: string
  /** Exact revision the consumer agreed to build against, when pinned. */
  readonly requiredRevision?: string
}

export interface DependencyFact {
  readonly kind: PrerequisiteKind
  readonly targetId: string
  readonly revision?: string
  /** Owner decisions and other authenticated facts carry Host provenance. */
  readonly authenticated?: boolean
  readonly verifiedAt?: number
}

export interface DependencyWorld {
  readonly facts: readonly DependencyFact[]
  /** child commit -> parent commits; a checkout contains any ancestor. */
  readonly commitParents?: Readonly<Record<string, readonly string[]>>
  /** Actual worker checkout revision by lane id. */
  readonly checkouts?: Readonly<Record<string, string>>
}

export interface LaneDependencyInput {
  readonly laneId: string
  readonly prerequisites?: readonly LanePrerequisite[]
}

export type BlockerCode =
  | 'PREREQUISITE_UNSATISFIED'
  | 'PREREQUISITE_REVISION_MISMATCH'
  | 'REVISION_UNAVAILABLE'
  | 'CHECKOUT_UNVERIFIED'
  | 'OWNER_DECISION_UNAUTHENTICATED'
  | 'DEPENDENCY_CYCLE'

export interface PrerequisiteBlocker {
  readonly code: BlockerCode
  readonly prerequisite?: LanePrerequisite
  readonly message: string
  readonly releaseCondition: string
}

export interface LaneReadiness {
  readonly laneId: string
  readonly ready: boolean
  readonly satisfied: readonly LanePrerequisite[]
  readonly blockers: readonly PrerequisiteBlocker[]
}

export interface ReadinessReport {
  readonly lanes: readonly LaneReadiness[]
  readonly cycles: readonly (readonly string[])[]
  readonly readyLaneIds: readonly string[]
}

/** Whether `checkoutRevision` is `requiredRevision` or one of its descendants. */
export function revisionContains(
  commitParents: Readonly<Record<string, readonly string[]>> | undefined,
  checkoutRevision: string,
  requiredRevision: string,
): boolean {
  if (checkoutRevision === requiredRevision) return true
  if (checkoutRevision === '' || requiredRevision === '') return false
  const seen = new Set<string>()
  const pending = [checkoutRevision]
  while (pending.length > 0) {
    const commit = pending.pop()
    if (commit === undefined || seen.has(commit)) continue
    seen.add(commit)
    for (const parent of commitParents?.[commit] ?? []) {
      if (parent === requiredRevision) return true
      if (!seen.has(parent)) pending.push(parent)
    }
  }
  return false
}

function releaseConditionFor(prerequisite: LanePrerequisite): string {
  const revision =
    prerequisite.requiredRevision === undefined ? '' : `@${prerequisite.requiredRevision}`
  return `${prerequisite.kind}:${prerequisite.targetId}${revision}`
}

function matchingFact(
  facts: readonly DependencyFact[],
  prerequisite: LanePrerequisite,
): DependencyFact | undefined {
  return facts.find(
    (fact) => fact.kind === prerequisite.kind && fact.targetId === prerequisite.targetId,
  )
}

function checkoutContains(
  world: DependencyWorld,
  laneId: string,
  revision: string,
  prerequisite: LanePrerequisite,
): PrerequisiteBlocker | null {
  const checkout = world.checkouts?.[laneId]
  if (checkout === undefined) {
    return {
      code: 'CHECKOUT_UNVERIFIED',
      prerequisite,
      message: `${prerequisite.kind} for ${prerequisite.targetId} requires a verified checkout revision for ${laneId}`,
      releaseCondition: `verify checkout revision of ${laneId} contains ${revision}`,
    }
  }
  if (!revisionContains(world.commitParents, checkout, revision)) {
    return {
      code: 'REVISION_UNAVAILABLE',
      prerequisite,
      message: `${prerequisite.kind} ${prerequisite.targetId}@${revision} is not available in ${laneId} checkout ${checkout}`,
      releaseCondition: `checkout ${laneId} contains ${revision}`,
    }
  }
  return null
}

/** Check one prerequisite against Host facts and the actual worker checkout. */
export function evaluatePrerequisite(
  prerequisite: LanePrerequisite,
  world: DependencyWorld,
  laneId: string,
): PrerequisiteBlocker | null {
  const fact = matchingFact(world.facts, prerequisite)
  if (fact === undefined) {
    return {
      code: 'PREREQUISITE_UNSATISFIED',
      prerequisite,
      message: `waiting for ${prerequisite.kind}:${prerequisite.targetId}`,
      releaseCondition: releaseConditionFor(prerequisite),
    }
  }
  if (prerequisite.kind === 'owner_decision_received') {
    if (fact.authenticated !== true) {
      return {
        code: 'OWNER_DECISION_UNAUTHENTICATED',
        prerequisite,
        message: `owner decision ${prerequisite.targetId} lacks authenticated provenance`,
        releaseCondition: `authenticated owner_decision_received:${prerequisite.targetId}`,
      }
    }
    return null
  }
  if (prerequisite.kind === 'resource_released') return null
  if (prerequisite.kind === 'integrated') {
    if (
      prerequisite.requiredRevision !== undefined &&
      fact.revision !== prerequisite.requiredRevision
    ) {
      return {
        code: 'PREREQUISITE_REVISION_MISMATCH',
        prerequisite,
        message: `integrated ${prerequisite.targetId} at ${fact.revision ?? 'unknown revision'} does not match required ${prerequisite.requiredRevision}`,
        releaseCondition: releaseConditionFor(prerequisite),
      }
    }
    return null
  }
  if (fact.revision === undefined) {
    return {
      code: 'PREREQUISITE_UNSATISFIED',
      prerequisite,
      message: `${prerequisite.kind}:${prerequisite.targetId} has no verified revision`,
      releaseCondition: releaseConditionFor(prerequisite),
    }
  }
  if (
    prerequisite.requiredRevision !== undefined &&
    fact.revision !== prerequisite.requiredRevision
  ) {
    return {
      code: 'PREREQUISITE_REVISION_MISMATCH',
      prerequisite,
      message: `${prerequisite.kind}:${prerequisite.targetId} is at ${fact.revision}, required ${prerequisite.requiredRevision}`,
      releaseCondition: releaseConditionFor(prerequisite),
    }
  }
  if (prerequisite.kind === 'review_passed') {
    if (prerequisite.requiredRevision !== undefined) return null
    return checkoutContains(world, laneId, fact.revision, prerequisite)
  }
  return checkoutContains(world, laneId, fact.revision, prerequisite)
}

/**
 * Strongly connected lane groups, including self-loops. Only lanes that wait
 * on one another are returned; unrelated lanes stay schedulable.
 */
export function findDependencyCycles(
  edges: Readonly<Record<string, readonly string[]>>,
): readonly (readonly string[])[] {
  const nodes = Object.keys(edges).sort()
  let index = 0
  const indices = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const cycles: string[][] = []
  const visit = (node: string): void => {
    indices.set(node, index)
    low.set(node, index)
    index += 1
    stack.push(node)
    onStack.add(node)
    for (const next of edges[node] ?? []) {
      if (!Object.hasOwn(edges, next)) continue
      if (!indices.has(next)) {
        visit(next)
        low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0))
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) ?? 0, indices.get(next) ?? 0))
      }
    }
    if (low.get(node) !== indices.get(node)) return
    const component: string[] = []
    while (stack.length > 0) {
      const member = stack.pop()
      if (member === undefined) break
      onStack.delete(member)
      component.push(member)
      if (member === node) break
    }
    component.sort()
    if (component.length > 1) {
      cycles.push(component)
    } else {
      const only = component[0]
      if (only !== undefined && (edges[only] ?? []).includes(only)) cycles.push(component)
    }
  }
  for (const node of nodes) {
    if (!indices.has(node)) visit(node)
  }
  cycles.sort((left, right) => left.join('\0').localeCompare(right.join('\0')))
  return cycles
}

/** Evaluate a set of lanes, flagging cycles while releasing unrelated ready lanes. */
export function evaluateReadiness(
  lanes: readonly LaneDependencyInput[],
  world: DependencyWorld,
): ReadinessReport {
  const known = new Set(lanes.map((lane) => lane.laneId))
  const edges: Record<string, string[]> = {}
  const evaluated = new Map<
    string,
    { satisfied: LanePrerequisite[]; blockers: PrerequisiteBlocker[] }
  >()
  for (const lane of lanes) {
    edges[lane.laneId] = []
    const satisfied: LanePrerequisite[] = []
    const blockers: PrerequisiteBlocker[] = []
    for (const prerequisite of lane.prerequisites ?? []) {
      const blocker = evaluatePrerequisite(prerequisite, world, lane.laneId)
      if (blocker === null) {
        satisfied.push(prerequisite)
      } else {
        blockers.push(blocker)
        // Only an unsatisfied prerequisite keeps a dependency waiting edge;
        // an already satisfied contract cannot manufacture a false cycle.
        if (known.has(prerequisite.targetId)) {
          edges[lane.laneId]?.push(prerequisite.targetId)
        }
      }
    }
    evaluated.set(lane.laneId, { satisfied, blockers })
  }
  const cycles = findDependencyCycles(edges)
  const cycleByLane = new Map<string, readonly string[]>()
  for (const cycle of cycles) {
    for (const laneId of cycle) cycleByLane.set(laneId, cycle)
  }
  const results = lanes.map((lane): LaneReadiness => {
    const cycle = cycleByLane.get(lane.laneId)
    if (cycle !== undefined) {
      return {
        laneId: lane.laneId,
        ready: false,
        satisfied: [],
        blockers: [
          {
            code: 'DEPENDENCY_CYCLE',
            message: `dependency cycle among ${cycle.join(', ')}`,
            releaseCondition: `remove or satisfy one prerequisite in cycle ${cycle.join(' -> ')}`,
          },
        ],
      }
    }
    const { satisfied, blockers } = evaluated.get(lane.laneId) ?? {
      satisfied: [],
      blockers: [],
    }
    return { laneId: lane.laneId, ready: blockers.length === 0, satisfied, blockers }
  })
  return {
    lanes: results,
    cycles,
    readyLaneIds: results.filter((result) => result.ready).map((result) => result.laneId),
  }
}

/** Normalize a repository-relative path for containment and conflict checks. */
export function normalizeRepoPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
}

/** Canonical repo-relative forwardslash path, optionally naming a directory. */
export function isCanonicalRepoPath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) return false
  if (path.includes('\\') || path.startsWith('/') || /^[A-Za-z]:/u.test(path)) return false
  if (path.includes('//')) return false
  const body = path.endsWith('/') ? path.slice(0, -1) : path
  if (body.length === 0) return false
  return body.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

/** Whether a child path is equal to or below a permitted parent path. */
export function isPathWithin(child: string, parent: string): boolean {
  const normalizedChild = normalizeRepoPath(child)
  const normalizedParent = normalizeRepoPath(parent)
  if (normalizedChild === '' || normalizedParent === '') return false
  return normalizedChild === normalizedParent || normalizedChild.startsWith(`${normalizedParent}/`)
}

export function pathsOverlap(left: string, right: string): boolean {
  return isPathWithin(left, right) || isPathWithin(right, left)
}

export interface PathClaim {
  readonly laneId: string
  readonly paths: readonly string[]
  readonly mode: 'read' | 'write'
}

export interface WriteConflict {
  readonly path: string
  readonly lanes: readonly string[]
}

export interface ConflictOrder {
  readonly before: string
  readonly after: string
  readonly path: string
}

export interface ConflictAnalysis {
  readonly ordered: readonly ConflictOrder[]
  readonly conflicts: readonly WriteConflict[]
}

/** Transitive prerequisite closure of each lane (cycle-safe). */
export function dependencyClosure(
  dependenciesByLane: Readonly<Record<string, readonly string[]>>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const closure = new Map<string, Set<string>>()
  const visit = (laneId: string, path: Set<string>): Set<string> => {
    const cached = closure.get(laneId)
    if (cached !== undefined) return cached
    const result = new Set<string>()
    for (const target of dependenciesByLane[laneId] ?? []) {
      result.add(target)
      if (path.has(target)) continue
      path.add(target)
      for (const nested of visit(target, path)) result.add(nested)
      path.delete(target)
    }
    closure.set(laneId, result)
    return result
  }
  for (const laneId of Object.keys(dependenciesByLane)) visit(laneId, new Set())
  return closure
}

/** Write claims that overlap either need an ordering edge or a split by ownership. */
export function analyzeWriteConflicts(
  claims: readonly PathClaim[],
  dependenciesByLane: Readonly<Record<string, readonly string[]>> = {},
): ConflictAnalysis {
  const writers = claims.filter((claim) => claim.mode === 'write')
  const closure = dependencyClosure(dependenciesByLane)
  const ordered: ConflictOrder[] = []
  const conflicts: WriteConflict[] = []
  for (let leftIndex = 0; leftIndex < writers.length; leftIndex += 1) {
    const left = writers[leftIndex]
    if (left === undefined) continue
    for (let rightIndex = leftIndex + 1; rightIndex < writers.length; rightIndex += 1) {
      const right = writers[rightIndex]
      if (right === undefined) continue
      const overlapping = left.paths.filter((path) =>
        right.paths.some((other) => pathsOverlap(path, other)),
      )
      if (overlapping.length === 0) continue
      const leftDependsOnRight = closure.get(left.laneId)?.has(right.laneId) === true
      const rightDependsOnLeft = closure.get(right.laneId)?.has(left.laneId) === true
      if (leftDependsOnRight === rightDependsOnLeft) {
        for (const path of [...new Set(overlapping)].sort()) {
          conflicts.push({ path, lanes: [left.laneId, right.laneId].sort() })
        }
      } else {
        for (const path of [...new Set(overlapping)].sort()) {
          ordered.push({
            before: leftDependsOnRight ? right.laneId : left.laneId,
            after: leftDependsOnRight ? left.laneId : right.laneId,
            path,
          })
        }
      }
    }
  }
  return { ordered, conflicts }
}

export function findWriteConflicts(claims: readonly PathClaim[]): readonly WriteConflict[] {
  return analyzeWriteConflicts(claims).conflicts
}

export type SharedOutputPolicy =
  | { readonly ownerChildId: string }
  | { readonly serializedIntegration: string }
