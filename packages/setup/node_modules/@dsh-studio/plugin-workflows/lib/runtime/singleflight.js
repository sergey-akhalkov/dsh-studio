/** Keyed in-memory single-flight for background workspace/history/snapshot work. */
export class SingleFlight {
    flights = new Map();
    joins = 0;
    completed = 0;
    joinCount() {
        return this.joins;
    }
    completedCount() {
        return this.completed;
    }
    pending() {
        return this.flights.size;
    }
    has(key) {
        return this.flights.has(key);
    }
    run(key, work) {
        const existing = this.flights.get(key);
        if (existing !== undefined) {
            this.joins += 1;
            return existing.promise;
        }
        const controller = new AbortController();
        const promise = Promise.resolve()
            .then(() => work(controller.signal))
            .then((value) => {
            this.completed += 1;
            return value;
        })
            .finally(() => {
            if (this.flights.get(key)?.controller === controller)
                this.flights.delete(key);
        });
        this.flights.set(key, { promise, controller });
        return promise;
    }
    cancel(key) {
        const flight = this.flights.get(key);
        if (flight === undefined)
            return false;
        flight.controller.abort();
        this.flights.delete(key);
        return true;
    }
    clear() {
        for (const flight of this.flights.values())
            flight.controller.abort();
        this.flights.clear();
    }
}
