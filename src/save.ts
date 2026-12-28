export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface VersionedSaveOptions<T> {
  storageKey: string;
  version: number;
  defaultData: () => T;
  migrate?: (raw: unknown, foundVersion: number) => T;
  storage?: StorageLike | null;
}

export interface VersionedSaveEnvelope<T> {
  v: number;
  data: T;
  updatedAt: number;
}

function resolveDefaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** Update a numeric high score / best time safely across min or max objectives. */
export function updateBestRecord(
  current: number | null | undefined,
  candidate: number,
  mode: "min" | "max"
): { best: number | null; improved: boolean } {
  if (!Number.isFinite(candidate)) {
    return { best: typeof current === "number" && Number.isFinite(current) ? current : null, improved: false };
  }
  if (current == null || !Number.isFinite(current)) {
    return { best: candidate, improved: true };
  }
  const better = mode === "min" ? candidate < current : candidate > current;
  return better ? { best: candidate, improved: true } : { best: current, improved: false };
}

/**
 * Quota- and private-browsing-safe JSON save store with explicit schema versioning.
 */
export function createVersionedSaveStore<T>(options: VersionedSaveOptions<T>) {
  const storage = options.storage === undefined ? resolveDefaultStorage() : options.storage;

  function load(): T {
    if (!storage) return options.defaultData();
    try {
      const raw = storage.getItem(options.storageKey);
      if (!raw) return options.defaultData();
      const parsed = JSON.parse(raw) as Partial<VersionedSaveEnvelope<T>> | null;
      if (!parsed || typeof parsed !== "object") return options.defaultData();
      if (parsed.v === options.version && parsed.data !== undefined) {
        return parsed.data;
      }
      if (options.migrate && typeof parsed.v === "number") {
        const payload = "data" in parsed && parsed.data !== undefined ? parsed.data : parsed;
        return options.migrate(payload, parsed.v);
      }
      return options.defaultData();
    } catch {
      return options.defaultData();
    }
  }

  function save(data: T): boolean {
    if (!storage) return false;
    try {
      const payload: VersionedSaveEnvelope<T> = {
        v: options.version,
        data,
        updatedAt: Date.now(),
      };
      storage.setItem(options.storageKey, JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function clear(): boolean {
    if (!storage || !storage.removeItem) return false;
    try {
      storage.removeItem(options.storageKey);
      return true;
    } catch {
      return false;
    }
  }

  return { load, save, clear };
}
