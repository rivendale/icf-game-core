export interface LegalLink {
  id: "privacy" | "terms";
  label: string;
  href: string;
}

export interface LegalLinksConfig {
  brandName: string;
  coppaSafe: true;
  trackingEnabled: false;
  links: readonly LegalLink[];
}

export interface LegalLinksOptions {
  brandName?: string;
  privacyHref?: string;
  termsHref?: string;
}

/**
 * COPPA-safe portal legal footer config (no trackers, no third-party telemetry).
 */
export function createLegalLinks(options: LegalLinksOptions = {}): LegalLinksConfig {
  return {
    brandName: options.brandName ?? "ICF Games",
    coppaSafe: true,
    trackingEnabled: false,
    links: [
      { id: "privacy", label: "Privacy", href: options.privacyHref ?? "/privacy.html" },
      { id: "terms", label: "Terms", href: options.termsHref ?? "/tos.html" },
    ],
  };
}

export interface TuneEntry<T = number> {
  key: string;
  value: T;
  min?: number;
  max?: number;
  step?: number;
}

export interface TuneRegistryOptions {
  isDev: boolean;
  search?: string;
}

/**
 * Dev-only `?tune=1` parameter registry. Completely inert outside dev + `?tune=1`.
 */
export class TuneRegistry {
  readonly enabled: boolean;
  private readonly entries = new Map<string, TuneEntry<unknown>>();

  constructor(options: TuneRegistryOptions) {
    const query =
      options.search ?? (typeof window !== "undefined" ? window.location.search : "");
    const params = new URLSearchParams(query);
    this.enabled = Boolean(options.isDev && params.get("tune") === "1");
  }

  register<T>(key: string, defaultValue: T, bounds?: { min?: number; max?: number; step?: number }): T {
    if (!this.enabled) {
      return defaultValue;
    }
    const existing = this.entries.get(key);
    if (existing) {
      return existing.value as T;
    }
    this.entries.set(key, {
      key,
      value: defaultValue,
      min: bounds?.min,
      max: bounds?.max,
      step: bounds?.step,
    });
    return defaultValue;
  }

  set<T>(key: string, value: T): boolean {
    if (!this.enabled) return false;
    const existing = this.entries.get(key);
    if (!existing) return false;
    if (typeof value !== typeof existing.value) return false;
    let nextValue: unknown = value;
    if (typeof nextValue === "number") {
      if (!Number.isFinite(nextValue)) return false;
      if (existing.min !== undefined) {
        nextValue = Math.max(existing.min, nextValue);
      }
      if (existing.max !== undefined) {
        nextValue = Math.min(existing.max, nextValue as number);
      }
    }
    existing.value = nextValue;
    return true;
  }

  get<T>(key: string, fallback: T): T {
    if (!this.enabled) return fallback;
    const entry = this.entries.get(key);
    return entry ? (entry.value as T) : fallback;
  }

  snapshot(): Record<string, unknown> {
    if (!this.enabled) return {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of this.entries.entries()) {
      out[k] = v.value;
    }
    return out;
  }
}

export interface PoseHookOptions {
  isProd?: boolean;
  target?: Record<string, unknown>;
}

/**
 * Attaches a `window.__qa*` hook ONLY in non-production builds.
 * Fails closed: strictly refuses to attach unless `isProd === false`.
 */
export function registerPoseHook(
  name: string,
  handler: (...args: unknown[]) => unknown,
  options: PoseHookOptions
): (() => void) | null {
  if (!options || options.isProd !== false) {
    return null;
  }
  const target =
    options.target ??
    (typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : undefined);
  if (!target) {
    return null;
  }
  const key = name.startsWith("__qa") ? name : `__qa${name}`;
  target[key] = handler;
  return () => {
    if (target[key] === handler) {
      delete target[key];
    }
  };
}
