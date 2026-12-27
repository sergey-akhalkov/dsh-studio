interface PathEnvironment {
  get(): string | undefined
  set(value: string): void
  readonly platform: NodeJS.Platform
  readonly delimiter: string
}

interface OwnerState {
  directory: string | null
  revision: number
}

/**
 * Tracks the PATH entries inserted by plugin instances. Only previously
 * inserted entries are removed; unrelated edits made meanwhile stay in place.
 */
export class ProcessPathBook {
  readonly #environment: PathEnvironment
  readonly #owners = new Map<symbol, OwnerState>()
  #inserted: string[] = []
  #revision = 0

  constructor(
    environment: PathEnvironment = {
      get: () => process.env.PATH,
      set: (value) => {
        process.env.PATH = value
      },
      platform: process.platform,
      delimiter: process.platform === 'win32' ? ';' : ':',
    },
  ) {
    this.#environment = environment
  }

  /** Set or replace one plugin instance's managed executable directory. */
  update(owner: symbol, directory: string | null): void {
    this.#revision += 1
    this.#owners.set(owner, { directory, revision: this.#revision })
    this.#reconcile()
  }

  /** Remove one plugin instance's contribution, retaining other owners' entries. */
  remove(owner: symbol): void {
    if (!this.#owners.delete(owner)) return
    this.#reconcile()
  }

  /** Current directory owned by an instance, for diagnostics and tests. */
  directoryOf(owner: symbol): string | undefined {
    return this.#owners.get(owner)?.directory ?? undefined
  }

  #key(entry: string): string {
    return this.#environment.platform === 'win32'
      ? entry.replaceAll('/', '\\').toLowerCase()
      : entry
  }

  #reconcile(): void {
    const delimiter = this.#environment.delimiter
    const current = (this.#environment.get() ?? '').split(delimiter).filter((entry) => entry !== '')
    for (const inserted of this.#inserted) {
      const wanted = this.#key(inserted)
      const index = current.findIndex((entry) => this.#key(entry) === wanted)
      if (index >= 0) current.splice(index, 1)
    }
    const desired: string[] = []
    const seen = new Set<string>()
    const owners = [...this.#owners.values()]
      .filter((owner): owner is OwnerState & { directory: string } => owner.directory !== null)
      .sort((left, right) => right.revision - left.revision)
    for (const owner of owners) {
      const key = this.#key(owner.directory)
      if (seen.has(key)) continue
      seen.add(key)
      desired.push(owner.directory)
    }
    this.#inserted = desired
    const next = [...desired, ...current]
    this.#environment.set(next.join(delimiter))
  }
}

export const defaultProcessPathBook = new ProcessPathBook()
