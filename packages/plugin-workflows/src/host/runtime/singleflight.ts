/** Keyed in-memory single-flight for background workspace/history/snapshot work. */
export class SingleFlight {
  private readonly flights = new Map<
    string,
    { promise: Promise<unknown>; controller: AbortController }
  >()
  private joins = 0
  private completed = 0

  joinCount(): number {
    return this.joins
  }

  completedCount(): number {
    return this.completed
  }

  pending(): number {
    return this.flights.size
  }

  has(key: string): boolean {
    return this.flights.has(key)
  }

  run<T>(key: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const existing = this.flights.get(key)
    if (existing !== undefined) {
      this.joins += 1
      return existing.promise as Promise<T>
    }
    const controller = new AbortController()
    const promise = Promise.resolve()
      .then(() => work(controller.signal))
      .then((value) => {
        this.completed += 1
        return value
      })
      .finally(() => {
        if (this.flights.get(key)?.controller === controller) this.flights.delete(key)
      })
    this.flights.set(key, { promise, controller })
    return promise
  }

  cancel(key: string): boolean {
    const flight = this.flights.get(key)
    if (flight === undefined) return false
    flight.controller.abort()
    this.flights.delete(key)
    return true
  }

  clear(): void {
    for (const flight of this.flights.values()) flight.controller.abort()
    this.flights.clear()
  }
}
