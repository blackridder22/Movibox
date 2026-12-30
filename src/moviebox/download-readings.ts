import { useEffect, useState, useSyncExternalStore } from "react";
import { backend, native } from "./backend";
import type { Job } from "./types";

export type SpeedReading = { at: number; total: number; jobs: Record<string, number> };
const minute = 60_000;
let readings: SpeedReading[] = [];
let lastJobs: Job[] | undefined;
const listeners = new Set<() => void>();

// The store reports every change of the downloads, so a reading is taken before the page renders
// instead of in an effect after it, which rendered the Downloads page twice per progress report.
export function recordSpeeds(jobs: Job[]) {
  if (jobs === lastJobs) return;
  lastJobs = jobs;
  const at = Date.now();
  const active = jobs.filter((j) => j.status === "active");
  const recent = readings.filter((item) => at - item.at < minute);
  const last = recent.at(-1);
  // Updates often arrive in bursts, so each second keeps only its latest speeds.
  const same = last && at - last.at < 1000;
  const reading = {
    at: same ? last.at : at,
    total: active.reduce((sum, j) => sum + j.speed, 0),
    jobs: Object.fromEntries(active.map((j) => [j.id, j.speed])),
  };
  readings = [...(same ? recent.slice(0, -1) : recent), reading];
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Speeds seen over the last minute, one reading each time the downloads change. */
export const useSpeedReadings = () => useSyncExternalStore(subscribe, () => readings);

/** The preview has no disk to measure; its pages describe the same made-up volume. */
const previewFree = 357.4;

export type DiskSpace = { free: number; total: number };

/** Free space at the library folder, read again when the folder or `revision` changes. */
export function useDiskSpace(folder: string, revision: number) {
  const [disk, setDisk] = useState<DiskSpace>();
  useEffect(() => {
    if (!native) return;
    let current = true;
    void backend<DiskSpace>("storage.space")
      .then((value) => current && setDisk(value))
      .catch(() => current && setDisk(undefined));
    return () => {
      current = false;
    };
  }, [folder, revision]);
  return disk;
}

/** Free space in GB. Undefined until the desktop app has measured it. */
export function useFreeSpace(folder: string, revision: number) {
  const disk = useDiskSpace(folder, revision);
  return native ? disk && disk.free / 1e9 : previewFree;
}
