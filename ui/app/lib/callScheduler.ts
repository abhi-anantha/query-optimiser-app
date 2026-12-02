// A first-in-first-out limit on how many heavy App Function calls are in flight from this page.
//
// The platform allows a limited number of parallel Grail requests per user, shared by everything
// that user has running (this app's other calls included). A page that fires six calls at once, on
// top of one that is still running, makes them queue behind each other inside Grail, and a query that
// waits there is dropped at its ~20 s ceiling. Holding the extra calls back until a slot frees makes
// each call faster and fails fewer of them, for the same total work.

export interface Scheduler {
  run<T>(task: () => Promise<T>): Promise<T>;
  /** Calls running now. */
  readonly active: number;
  /** Calls waiting for a slot. */
  readonly queued: number;
}

export function createScheduler(limit: number): Scheduler {
  const waiting: Array<() => void> = [];
  let active = 0;

  const release = () => {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  };

  return {
    get active() {
      return active;
    },
    get queued() {
      return waiting.length;
    },
    run<T>(task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const start = () => {
          active += 1;
          task().then(resolve, reject).finally(release);
        };
        if (active < limit) start();
        else waiting.push(start);
      });
    },
  };
}
