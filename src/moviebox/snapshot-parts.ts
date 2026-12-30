import type { Job } from "./types";

export type PartialSnapshot<S> = Partial<S> & { revisions?: Record<string, string> };

// The backend answers a refresh with only the parts that changed. Holding on to the rest keeps
// their identity, so a page that shows history does not render again for download progress.
export class SnapshotParts<S extends object> {
  private current = {} as S;
  /** Sent with the next request so the backend knows what this side already has. */
  known: Record<string, string> = {};

  receive({ revisions, ...changed }: PartialSnapshot<S>) {
    this.current = { ...this.current, ...changed } as S;
    this.known = revisions ?? {};
    return { snapshot: this.current, changed: new Set(Object.keys(changed)) as Set<keyof S> };
  }
}

/** True when both objects hold the very same value under every key. */
export function sameParts<T extends object>(a: T, b: T) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof T>;
  for (const key of keys) if (!Object.is(a[key], b[key])) return false;
  return true;
}

/** Transfer speed in MB/s, from the bytes received since the previous snapshot of each job. */
export function withSpeeds(jobs: Job[], prior: Job[]): Job[] {
  const before = new Map(prior.map((job) => [job.id, job]));
  return jobs.map((job) => {
    const old = before.get(job.id);
    const elapsed = (job.updatedAt ?? 0) - (old?.updatedAt ?? 0);
    const speed =
      job.status === "active" && elapsed > 0
        ? Math.max(
            0,
            ((job.receivedBytes ?? 0) - (old?.receivedBytes ?? job.receivedBytes ?? 0)) /
              elapsed /
              1000,
          )
        : job.status === "active"
          ? (old?.speed ?? 0)
          : 0;
    return { ...job, speed: Math.round(speed * 10) / 10 };
  });
}

/**
 * Turns a burst of backend change events into one refresh per `delay`. A hidden window skips
 * them: nobody is watching, and the periodic resync still brings it up to date.
 */
export function changeRefresher(refresh: () => void, hidden: () => boolean, delay = 200) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    if (timer || hidden()) return;
    timer = setTimeout(() => {
      timer = undefined;
      refresh();
    }, delay);
  };
}
