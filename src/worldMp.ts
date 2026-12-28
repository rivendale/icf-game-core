export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
export const WORLD_SNAPSHOT_HEADER_BYTES = 15;
export const WORLD_SNAPSHOT_PLAYER_BYTES = 28;
export const MAX_HUMANS_PER_ROOM = 32;

export function normalizeRoomCode(code: string | null | undefined): string | null {
  if (typeof code !== "string") return null;
  const cleaned = code.trim().toUpperCase();
  return ROOM_CODE_RE.test(cleaned) ? cleaned : null;
}

export function generateRoomCode(random: () => number = Math.random): string {
  let out = "";
  for (let i = 0; i < 6; i += 1) {
    const idx = Math.floor(random() * ROOM_CODE_ALPHABET.length) % ROOM_CODE_ALPHABET.length;
    out += ROOM_CODE_ALPHABET[idx]!;
  }
  return out;
}

export function parseJoinRoomFromSearch(search: string | null | undefined): string | null {
  if (typeof search !== "string" || !search) return null;
  const params = new URLSearchParams(search);
  return normalizeRoomCode(params.get("join"));
}

export function buildJoinShareUrl(baseHref: string, roomCode: string): string | null {
  const normalized = normalizeRoomCode(roomCode);
  if (!normalized) return null;
  try {
    const url = new URL(baseHref);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    url.searchParams.set("join", normalized);
    return url.toString();
  } catch {
    return null;
  }
}

export function buildWorldRelayWsUrl(
  baseHttpOrWsUrl: string,
  gameId: string,
  roomCode: string
): string | null {
  const normalized = normalizeRoomCode(roomCode);
  if (!normalized || !gameId) return null;
  try {
    const url = new URL(baseHttpOrWsUrl);
    if (
      url.protocol !== "http:" &&
      url.protocol !== "https:" &&
      url.protocol !== "ws:" &&
      url.protocol !== "wss:"
    ) {
      return null;
    }
    url.protocol = url.protocol === "http:" || url.protocol === "ws:" ? "ws:" : "wss:";
    url.pathname = "/ws";
    url.hash = "";
    url.searchParams.set("game", gameId);
    url.searchParams.set("room", normalized);
    return url.toString();
  } catch {
    return null;
  }
}

export interface ReconnectBackoffOptions {
  baseMs?: number;
  maxMs?: number;
  factor?: number;
  jitterRatio?: number;
}

/**
 * Bounded exponential backoff with optional jitter for WS/relay reconnects.
 */
export function computeReconnectDelayMs(
  attempt: number,
  opts: ReconnectBackoffOptions = {},
  random: () => number = Math.random
): number {
  const baseMs = Math.max(50, opts.baseMs ?? 600);
  const maxMs = Math.max(baseMs, opts.maxMs ?? 15_000);
  const factor = Math.max(1.1, opts.factor ?? 2);
  const exp = Math.min(maxMs, baseMs * Math.pow(factor, Math.max(0, attempt)));
  const jitterRatio = Math.max(0, Math.min(0.5, opts.jitterRatio ?? 0.2));
  const jitter = (random() * 2 - 1) * jitterRatio * exp;
  return Math.min(maxMs, Math.max(baseMs, Math.round(exp + jitter)));
}

export interface BinaryPlayerFrame {
  slotId: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  mode: number;
  vehicleKind: number;
  colorIdx: number;
  flags: number;
}

export interface BinaryWorldSnapshot {
  tick: number;
  serverTime: number;
  players: BinaryPlayerFrame[];
}

const F32_MAX_FINITE = 3.4e38;

function sanitizeFloat32(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(-F32_MAX_FINITE, Math.min(F32_MAX_FINITE, value));
  const rounded = Math.fround(clamped);
  return Number.isFinite(rounded) ? rounded : 0;
}

/** Encode a compact binary multiplayer snapshot (15B Float64-time header + 28B/player). */
export function encodeWorldSnapshot(snap: BinaryWorldSnapshot): Uint8Array {
  const validPlayers = snap.players.slice(0, MAX_HUMANS_PER_ROOM);
  const count = validPlayers.length;
  const serverTime = Number.isFinite(snap.serverTime) ? snap.serverTime : 0;
  const buf = new ArrayBuffer(WORLD_SNAPSHOT_HEADER_BYTES + count * WORLD_SNAPSHOT_PLAYER_BYTES);
  const view = new DataView(buf);
  view.setUint8(0, 1); // version
  view.setUint32(1, snap.tick >>> 0, true);
  view.setFloat64(5, serverTime, true);
  view.setUint16(13, count, true);
  for (let i = 0; i < count; i += 1) {
    const p = validPlayers[i]!;
    const off = WORLD_SNAPSHOT_HEADER_BYTES + i * WORLD_SNAPSHOT_PLAYER_BYTES;
    view.setUint8(off + 0, p.slotId & 0xff);
    view.setFloat32(off + 1, sanitizeFloat32(p.x), true);
    view.setFloat32(off + 5, sanitizeFloat32(p.y), true);
    view.setFloat32(off + 9, sanitizeFloat32(p.z), true);
    view.setFloat32(off + 13, sanitizeFloat32(p.yaw), true);
    view.setFloat32(off + 17, sanitizeFloat32(p.speed), true);
    view.setUint8(off + 21, p.mode & 0xff);
    view.setUint8(off + 22, p.vehicleKind & 0xff);
    view.setUint8(off + 23, p.colorIdx & 0xff);
    view.setUint32(off + 24, p.flags >>> 0, true);
  }
  return new Uint8Array(buf);
}

/** Fail-closed decoder for binary multiplayer snapshots. */
export function decodeWorldSnapshot(bytes: Uint8Array | ArrayBuffer): BinaryWorldSnapshot | null {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength < WORLD_SNAPSHOT_HEADER_BYTES) return null;
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (view.getUint8(0) !== 1) return null;
  const tick = view.getUint32(1, true);
  const serverTime = view.getFloat64(5, true);
  const count = view.getUint16(13, true);
  if (!Number.isFinite(serverTime) || count > MAX_HUMANS_PER_ROOM) return null;
  if (u8.byteLength !== WORLD_SNAPSHOT_HEADER_BYTES + count * WORLD_SNAPSHOT_PLAYER_BYTES) return null;
  const players: BinaryPlayerFrame[] = [];
  for (let i = 0; i < count; i += 1) {
    const off = WORLD_SNAPSHOT_HEADER_BYTES + i * WORLD_SNAPSHOT_PLAYER_BYTES;
    const x = view.getFloat32(off + 1, true);
    const y = view.getFloat32(off + 5, true);
    const z = view.getFloat32(off + 9, true);
    const yaw = view.getFloat32(off + 13, true);
    const speed = view.getFloat32(off + 17, true);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(yaw)) {
      return null;
    }
    players.push({
      slotId: view.getUint8(off + 0),
      x,
      y,
      z,
      yaw,
      speed: Number.isFinite(speed) ? speed : 0,
      mode: view.getUint8(off + 21),
      vehicleKind: view.getUint8(off + 22),
      colorIdx: view.getUint8(off + 23),
      flags: view.getUint32(off + 24, true),
    });
  }
  return { tick, serverTime, players };
}
