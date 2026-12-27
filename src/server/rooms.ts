import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { Pack } from "../content/types.ts";
import { validatePack } from "../content/validate.ts";
import {
  cleanSettings,
  createRoom,
  GRACE_MS,
  joinError,
  reduceRoom,
  viewFor,
  type ClientAction,
  type RoomAction,
  type RoomSettings,
  type RoomState,
} from "../engine/room.ts";
import { allBut } from "../engine/game.ts";
import { CODE_ALPHABET, CODE_LENGTH, isCode, normalizeCode, PROTOCOL, type BusyInfo, type ClientMessage, type ErrorCode, type ServerMessage } from "../net/protocol.ts";

// All rooms of this process. Transport-agnostic: a connection is anything that can
// send a string and close, so tests drive it without sockets.

export interface Conn {
  send(data: string): void;
  close(code: number, reason: string): void;
  /** Client address, for the room-creation limit. */
  ip: string;
}

export interface Limits {
  maxRooms: number;
  /** Rooms one address may have in use (somebody connected) at once. */
  roomsPerIp: number;
  /** Open connections in total and per address (a party on one Wi-Fi shares an address). */
  maxConnections: number;
  connectionsPerIp: number;
  /** Total size of distinct uploaded packs held in memory (identical packs are stored once). */
  maxPackBytes: number;
  /** A room ends this long after it was created or a new game started in it. */
  roomTtlMs: number;
  /** Big screens per room. */
  maxWatchers: number;
  /** Rooms one address may create per window, and the most it may have in all, empty ones included. */
  createsPerWindow: number;
  createWindowMs: number;
  /** Messages per second per connection (token bucket, burst = 2×). */
  messagesPerSecond: number;
  /** Largest message other than `create`. */
  maxMessage: number;
  maxPacks: number;
  maxSeen: number;
  /** A room nobody is connected to is removed after this long without activity. */
  idleEmptyMs: number;
  /** Any room is removed after this long without activity. */
  idleMs: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxRooms: 200,
  roomsPerIp: 10,
  maxConnections: 600,
  connectionsPerIp: 40,
  // Counted as JSON; parsed objects take a few times more heap.
  maxPackBytes: 12 * 1024 * 1024,
  roomTtlMs: 60 * 60 * 1000,
  maxWatchers: 4,
  createsPerWindow: 20,
  createWindowMs: 10 * 60 * 1000,
  messagesPerSecond: 20,
  maxMessage: 16 * 1024,
  maxPacks: 100,
  maxSeen: 10_000,
  idleEmptyMs: 10 * 60 * 1000,
  idleMs: 20 * 60 * 1000,
};

export const CLOSE = { invalid: 4400, kicked: 4403, busy: 4429, shutdown: 1001 } as const;

interface Room {
  state: RoomState;
  packs: Pack[];
  /** Seat token -> player id. Tokens are secret; player ids are public. */
  tokens: Map<string, string>;
  clients: Set<Client>;
  timer: ReturnType<typeof setTimeout> | null;
  lastActive: number;
  /** When the current game's lifetime started (creation or "again"). */
  born: number;
  /** Address that created the room. */
  ip: string;
  /** The creator's key: a resent create with it gets the host's seat. Secret like a seat token. */
  createKey: string | null;
  /** Interned pack keys, released when the room goes. */
  packKeys: string[];
}

interface Client {
  conn: Conn;
  room: Room | null;
  playerId: string | null;
  watcher: boolean;
  lastView: string;
  tokens: number;
  refilled: number;
}

export interface Snapshot {
  savedAt: number;
  /** Distinct packs by content hash (older snapshots keep packs inside each room). */
  packs?: Record<string, Pack>;
  rooms: { state: RoomState; packs?: Pack[]; packKeys?: string[]; tokens: [string, string][]; lastActive: number; born?: number; ip?: string; createKey?: string | null }[];
}

/** Largest pack a room accepts: real packs have a few dozen questions of up to 12 options. */
const MAX_QUESTIONS_PER_PACK = 2000;
const MAX_QUESTIONS_TOTAL = 10_000;
const MAX_OPTIONS = 40;

/** How often idle rooms are looked for. */
const SWEEP_MS = 60_000;

const isCreateKey = (v: unknown): v is string => typeof v === "string" && /^[\w-]{16,64}$/.test(v);

export class Hub {
  private rooms = new Map<string, Room>();
  private creates = new Map<string, number[]>();
  private connections = new Map<string, number>();
  private connectionCount = 0;
  /** Distinct packs by content hash, shared by all rooms that play them. */
  private packStore = new Map<string, { pack: Pack; bytes: number; refs: number }>();
  private packBytes = 0;
  private sweeper: ReturnType<typeof setInterval>;
  readonly limits: Limits;

  constructor(limits: Partial<Limits> = {}, snapshot?: Snapshot) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    if (snapshot) this.restore(snapshot);
    this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
    this.sweeper.unref?.();
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  /** Room state for tests and diagnostics. */
  room(code: string): RoomState | undefined {
    return this.rooms.get(code)?.state;
  }

  /** Registers a connection; returns its message and close handlers. */
  connect(conn: Conn): { message: (raw: string) => void; close: () => void } {
    const perIp = this.connections.get(conn.ip) ?? 0;
    if (this.connectionCount >= this.limits.maxConnections || perIp >= this.limits.connectionsPerIp) {
      console.warn(`fakt: busy (connections ${this.connectionCount}, ${perIp} from ${conn.ip})`);
      const busy: BusyInfo = { why: this.connectionCount >= this.limits.maxConnections ? "server" : "connections" };
      conn.send(JSON.stringify({ t: "error", error: "busy", busy } satisfies ServerMessage));
      conn.close(CLOSE.busy, "busy");
      return { message: () => {}, close: () => {} };
    }
    this.connectionCount++;
    this.connections.set(conn.ip, perIp + 1);
    let open = true;
    const client: Client = { conn, room: null, playerId: null, watcher: false, lastView: "", tokens: this.limits.messagesPerSecond * 2, refilled: Date.now() };
    return {
      message: (raw) => this.onMessage(client, raw),
      close: () => {
        if (!open) return;
        open = false;
        this.connectionCount--;
        const n = (this.connections.get(conn.ip) ?? 1) - 1;
        if (n > 0) this.connections.set(conn.ip, n);
        else this.connections.delete(conn.ip);
        this.onClose(client);
      },
    };
  }

  private onMessage(c: Client, raw: string): void {
    // Input from the internet must never take the process down.
    try {
      this.handle(c, raw);
    } catch (err) {
      console.error("fakt: message failed:", err);
      this.fail(c, "invalid", true);
    }
  }

  private handle(c: Client, raw: string): void {
    if (!this.allowMessage(c)) return c.conn.close(CLOSE.busy, "busy");
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      return this.fail(c, "invalid", true);
    }
    if (!msg || typeof msg !== "object" || typeof msg.t !== "string") return this.fail(c, "invalid", true);
    if (msg.t !== "create" && raw.length > this.limits.maxMessage) return this.fail(c, "invalid", true);
    // Heartbeats keep the connection, not the room, alive: idle rooms still expire.
    if (c.room && msg.t !== "ping") c.room.lastActive = Date.now();
    switch (msg.t) {
      case "ping":
        return this.send(c, { t: "pong", now: Date.now() });
      case "create":
        return this.create(c, msg);
      case "join":
        return this.join(c, msg);
      case "watch":
        return this.watch(c, msg);
      case "act":
        return this.act(c, msg.action);
      default:
        return this.fail(c, "invalid", true);
    }
  }

  private allowMessage(c: Client): boolean {
    const now = Date.now();
    const rate = this.limits.messagesPerSecond;
    c.tokens = Math.min(rate * 2, c.tokens + ((now - c.refilled) / 1000) * rate);
    c.refilled = now;
    if (c.tokens < 1) return false;
    c.tokens -= 1;
    return true;
  }

  private create(c: Client, msg: Extract<ClientMessage, { t: "create" }>): void {
    if (msg.v !== PROTOCOL) return this.fail(c, "proto");
    if (c.room) return this.fail(c, "invalid");
    if (msg.key !== undefined && !isCreateKey(msg.key)) return this.fail(c, "invalid");
    const key = msg.key ?? null;
    // Sent again because the connection dropped before the seat arrived: no new room, so no limit applies.
    const made = key ? [...this.rooms.values()].find((r) => r.createKey === key) : undefined;
    if (made) return this.reseatHost(c, made);
    const blocked = this.createBlocked(c.conn.ip);
    if (blocked) {
      console.warn(`fakt: busy (${blocked.log}, ${c.conn.ip})`);
      return this.fail(c, "busy", false, blocked.busy);
    }
    const settings = cleanSettings(msg.settings);
    if (!settings || typeof msg.name !== "string") return this.fail(c, "invalid");
    if (!Array.isArray(msg.seen) || msg.seen.length > this.limits.maxSeen || !msg.seen.every((k) => typeof k === "string" && k.length <= 200))
      return this.fail(c, "invalid");
    const cleaned = this.cleanPacks(msg.packs, settings.packIds);
    if (!cleaned) return this.fail(c, "badPacks");
    const hostId = newPlayerId();
    const state = createRoom({ code: this.newCode(), hostId, hostName: msg.name, settings, packs: cleaned, seen: msg.seen, seed: randomInt(2 ** 32) });
    if (!state) return this.fail(c, joinError(emptyRoom(), msg.name) ?? "noQuestions");
    const interned = this.intern(cleaned);
    if (!interned) {
      console.warn(`fakt: busy (pack memory ${this.packBytes} bytes)`);
      return this.fail(c, "busy", false, { why: "server", minutes: this.freesIn([...this.rooms.values()], Date.now()) });
    }
    const now = Date.now();
    this.noteCreate(c.conn.ip, now);
    const room: Room = {
      state,
      packs: interned.packs,
      packKeys: interned.keys,
      tokens: new Map(),
      clients: new Set(),
      timer: null,
      lastActive: now,
      born: now,
      ip: c.conn.ip,
      createKey: key,
    };
    this.rooms.set(state.code, room);
    this.seat(c, room, hostId);
    this.logRoom("created", room.ip);
  }

  /** Gives the creator the seat they already have, with the same token. */
  private reseatHost(c: Client, room: Room): void {
    const { hostId } = room.state;
    const token = [...room.tokens].find(([, id]) => id === hostId)?.[0];
    // Removed from the room in the meantime: their tokens are gone.
    if (!token) return this.fail(c, "kicked");
    this.seat(c, room, hostId, token);
  }

  /** One line per room made or removed: no names, codes, tokens or keys. */
  private logRoom(what: string, ip: string): void {
    const own = this.roomsOf(ip);
    console.log(`fakt: room ${what} (${own.length} rooms from one address, ${inUse(own)} in use, ${this.rooms.size} in total, ${ip})`);
  }

  /** Why a new room is refused, or null. */
  private createBlocked(ip: string): { log: string; busy: BusyInfo } | null {
    const now = Date.now();
    const { maxRooms, roomsPerIp, createsPerWindow, createWindowMs } = this.limits;
    if (this.rooms.size >= maxRooms)
      return { log: `${this.rooms.size} rooms`, busy: { why: "server", minutes: this.freesIn([...this.rooms.values()], now) } };
    // Empty rooms wait for their players to come back, but do not count here.
    const own = this.roomsOf(ip);
    if (inUse(own) >= roomsPerIp) return { log: `${inUse(own)} rooms in use from one address`, busy: { why: "rooms" } };
    const recent = (this.creates.get(ip) ?? []).filter((t) => now - t < createWindowMs);
    this.creates.set(ip, recent);
    // Reconnecting now and then keeps an empty room for its whole lifetime, so without the second
    // check one address could pile up several windows' worth of them.
    const tooMany = recent.length >= createsPerWindow;
    const tooFull = own.length >= createsPerWindow;
    if (!tooMany && !tooFull) return null;
    // Both may hold: the longer wait is the true one.
    const wait = Math.max(tooMany ? minutes(recent[0] + createWindowMs - now) : 0, tooFull ? (this.freesIn(own, now) ?? 0) : 0);
    return { log: `${recent.length} creations in the window, ${own.length} rooms from one address`, busy: { why: "creates", minutes: wait } };
  }

  /** Minutes until the first of these rooms goes if nobody touches it; undefined without rooms. */
  private freesIn(rooms: Room[], now: number): number | undefined {
    if (!rooms.length) return undefined;
    const { idleEmptyMs, idleMs, roomTtlMs } = this.limits;
    const ends = rooms.map((r) => Math.min(r.lastActive + (r.clients.size ? idleMs : idleEmptyMs), r.born + roomTtlMs));
    return minutes(Math.min(...ends) + SWEEP_MS - now);
  }

  /** Counts a creation against the address once the room exists (failed attempts do not count). */
  private noteCreate(ip: string, now: number): void {
    this.creates.set(ip, [...(this.creates.get(ip) ?? []), now]);
  }

  private roomsOf(ip: string): Room[] {
    return [...this.rooms.values()].filter((r) => r.ip === ip);
  }

  /** Stores packs once per content; null when the memory budget would be exceeded. */
  private intern(packs: Pack[]): { packs: Pack[]; keys: string[] } | null {
    const items = packs.map((pack) => {
      const json = JSON.stringify(pack);
      return { pack, json, key: createHash("sha256").update(json).digest("hex") };
    });
    const added = items.filter((x, i) => !this.packStore.has(x.key) && items.findIndex((y) => y.key === x.key) === i);
    const extra = added.reduce((n, x) => n + x.json.length, 0);
    if (this.packBytes + extra > this.limits.maxPackBytes) return null;
    for (const x of items) {
      const e = this.packStore.get(x.key);
      if (e) e.refs++;
      else {
        this.packStore.set(x.key, { pack: x.pack, bytes: x.json.length, refs: 1 });
        this.packBytes += x.json.length;
      }
    }
    return { packs: items.map((x) => this.packStore.get(x.key)!.pack), keys: items.map((x) => x.key) };
  }

  private release(room: Room): void {
    for (const key of room.packKeys) {
      const e = this.packStore.get(key);
      if (!e) continue;
      if (--e.refs <= 0) {
        this.packStore.delete(key);
        this.packBytes -= e.bytes;
      }
    }
    room.packKeys = [];
  }

  /** Memory held by distinct packs, for tests and diagnostics. */
  get storedPackBytes(): number {
    return this.packBytes;
  }

  /** Only the packs the room plays, each validated like an import. */
  private cleanPacks(raw: unknown, ids: string[]): Pack[] | null {
    if (!Array.isArray(raw) || raw.length > this.limits.maxPacks) return null;
    const packs: Pack[] = [];
    let total = 0;
    for (const p of raw) {
      const id = (p as { id?: unknown } | null)?.id;
      if (typeof id !== "string" || !ids.includes(id) || packs.some((x) => x.id === id)) continue;
      // Cheap size checks before validation, whose checks are not all linear.
      const qs = (p as { questions?: unknown }).questions;
      if (!Array.isArray(qs) || qs.length > MAX_QUESTIONS_PER_PACK || (total += qs.length) > MAX_QUESTIONS_TOTAL) return null;
      for (const q of qs) {
        if (!q || typeof q !== "object") return null;
        for (const k of ["correct", "wrong", "items"]) {
          const v = (q as Record<string, unknown>)[k];
          if (Array.isArray(v) && v.length > MAX_OPTIONS) return null;
        }
      }
      const res = validatePack(p);
      if (!res.pack) return null;
      packs.push(res.pack);
    }
    return packs.length ? packs : null;
  }

  private newCode(): string {
    for (;;) {
      let code = "";
      for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
      if (!this.rooms.has(code)) return code;
    }
  }

  private join(c: Client, msg: Extract<ClientMessage, { t: "join" }>): void {
    if (msg.v !== PROTOCOL) return this.fail(c, "proto");
    if (c.room) return this.fail(c, "invalid");
    const code = typeof msg.code === "string" ? normalizeCode(msg.code) : "";
    const room = isCode(code) ? this.rooms.get(code) : undefined;
    if (!room) return this.fail(c, "noRoom");
    const known = typeof msg.token === "string" ? room.tokens.get(msg.token) : undefined;
    if (known && room.state.players.some((p) => p.id === known)) return this.seat(c, room, known, msg.token);
    if (typeof msg.name !== "string") return this.fail(c, "needName");
    const err = joinError(room.state, msg.name);
    if (err) return this.fail(c, err);
    const id = newPlayerId();
    this.dispatch(room, { type: "join", id, name: msg.name });
    this.seat(c, room, id);
  }

  private watch(c: Client, msg: Extract<ClientMessage, { t: "watch" }>): void {
    if (msg.v !== PROTOCOL) return this.fail(c, "proto");
    if (c.room) return this.fail(c, "invalid");
    const code = typeof msg.code === "string" ? normalizeCode(msg.code) : "";
    const room = isCode(code) ? this.rooms.get(code) : undefined;
    if (!room) return this.fail(c, "noRoom");
    if ([...room.clients].filter((x) => x.watcher).length >= this.limits.maxWatchers) return this.fail(c, "full");
    c.room = room;
    c.watcher = true;
    room.clients.add(c);
    this.send(c, { t: "seat", code: room.state.code, id: null, token: null });
    // Phones show the standings only while no big screen does.
    for (const x of room.clients) this.pushView(room, x);
  }

  private seat(c: Client, room: Room, playerId: string, token?: string): void {
    const t = token ?? randomUUID();
    room.tokens.set(t, playerId);
    c.room = room;
    c.playerId = playerId;
    room.clients.add(c);
    room.lastActive = Date.now();
    this.send(c, { t: "seat", code: room.state.code, id: playerId, token: t });
    this.dispatch(room, { type: "connect", id: playerId, connected: true });
    this.pushView(room, c);
  }

  private act(c: Client, action: ClientAction): void {
    if (!c.room || !c.playerId) return this.fail(c, "invalid");
    // Only what a device may ask for: join, connect and tick come from the hub itself.
    if (!action || typeof action !== "object" || !CLIENT_ACTIONS.has(action.type)) return this.fail(c, "invalid");
    // The reducer validates the rest; `by`, `now` and `seed` always come from here.
    const { by: _b, now: _n, seed: _s, ...rest } = action as ClientAction & { by?: unknown; now?: unknown; seed?: unknown };
    const seed = action.type === "start" || action.type === "again" ? randomInt(2 ** 32) : undefined;
    this.dispatch(c.room, { ...(rest as ClientAction), by: c.playerId, now: Date.now(), ...(seed != null ? { seed } : {}) } as RoomAction);
  }

  private onClose(c: Client): void {
    const room = c.room;
    if (!room) return;
    room.clients.delete(c);
    c.room = null;
    if (c.watcher) for (const x of room.clients) this.pushView(room, x);
    if (c.playerId && ![...room.clients].some((x) => x.playerId === c.playerId)) {
      this.dispatch(room, { type: "connect", id: c.playerId, connected: false, now: Date.now() });
    }
  }

  private dispatch(room: Room, action: RoomAction): void {
    const before = room.state;
    room.state = reduceRoom(room.state, action, room.packs);
    if (room.state === before) return;
    room.lastActive = Date.now();
    if (before.phase === "over" && room.state.phase === "lobby") room.born = room.lastActive;
    this.dropRemoved(room, before);
    this.schedule(room);
    for (const c of room.clients) this.pushView(room, c);
  }

  /** Closes connections of players who were removed (kicked). */
  private dropRemoved(room: Room, before: RoomState): void {
    const gone = before.players.filter((p) => !room.state.players.some((q) => q.id === p.id)).map((p) => p.id);
    if (!gone.length) return;
    for (const [t, id] of room.tokens) if (gone.includes(id)) room.tokens.delete(t);
    for (const c of [...room.clients]) {
      if (c.playerId && gone.includes(c.playerId)) {
        this.send(c, { t: "error", error: "kicked" });
        room.clients.delete(c);
        c.room = null;
        c.conn.close(CLOSE.kicked, "kicked");
      }
    }
  }

  /** One timer per room, for the deadline of a question, a pack pick or the answers on show. */
  private schedule(room: Room): void {
    if (room.timer) clearTimeout(room.timer);
    room.timer = null;
    const { phase, deadline } = room.state;
    if ((phase !== "question" && phase !== "bet" && phase !== "choosePack" && phase !== "reveal") || deadline == null) return;
    const wait = Math.max(0, deadline + GRACE_MS + 5 - Date.now());
    room.timer = setTimeout(() => {
      room.timer = null;
      this.dispatch(room, { type: "tick", now: Date.now() });
      // A tick that arrived a little early: try again.
      if (room.timer == null) this.schedule(room);
    }, wait);
    room.timer.unref?.();
  }

  private pushView(room: Room, c: Client): void {
    let screens = 0;
    for (const x of room.clients) if (x.watcher) screens++;
    const view = JSON.stringify({ ...viewFor(room.state, c.playerId, room.packs), screens });
    if (view === c.lastView) return;
    c.lastView = view;
    c.conn.send(`{"t":"view","now":${Date.now()},"view":${view}}`);
  }

  private send(c: Client, msg: ServerMessage): void {
    c.conn.send(JSON.stringify(msg));
  }

  private fail(c: Client, error: ErrorCode, close = false, busy?: BusyInfo): void {
    this.send(c, { t: "error", error, ...(busy ? { busy } : {}) });
    if (close) c.conn.close(CLOSE.invalid, error);
  }

  /** Removes idle rooms. */
  sweep(now = Date.now()): void {
    for (const [code, room] of this.rooms) {
      const idle = now - room.lastActive;
      const expired = now - room.born > this.limits.roomTtlMs;
      const empty = room.clients.size === 0 && idle > this.limits.idleEmptyMs;
      if (empty || idle > this.limits.idleMs || expired) {
        for (const c of [...room.clients]) {
          if (expired) this.send(c, { t: "error", error: "expired" });
          c.room = null;
          c.conn.close(CLOSE.shutdown, "expired");
        }
        if (room.timer) clearTimeout(room.timer);
        this.release(room);
        this.rooms.delete(code);
        this.logRoom(`removed: ${expired ? "time limit" : empty ? "empty" : "idle"}`, room.ip);
      }
    }
    for (const [ip, times] of this.creates) {
      if (times.every((t) => now - t >= this.limits.createWindowMs)) this.creates.delete(ip);
    }
  }

  /** Everything needed to carry running games over a restart. */
  snapshot(): Snapshot {
    const packs: Record<string, Pack> = {};
    for (const [key, e] of this.packStore) packs[key] = e.pack;
    return {
      savedAt: Date.now(),
      packs,
      rooms: [...this.rooms.values()].map((r) => ({ state: r.state, packKeys: r.packKeys, tokens: [...r.tokens], lastActive: r.lastActive, born: r.born, ip: r.ip, createKey: r.createKey })),
    };
  }

  private restore(snap: Snapshot): void {
    const now = Date.now();
    for (const r of Array.isArray(snap?.rooms) ? snap.rooms : []) {
      try {
        this.restoreRoom(r, snap.packs, now);
      } catch (err) {
        console.error("fakt: room not restored:", err);
      }
    }
  }

  private restoreRoom(r: Snapshot["rooms"][number], shared: Snapshot["packs"], now: number): void {
    if (!r?.state?.code || !Array.isArray(r.state.players) || !Array.isArray(r.tokens)) return;
    const packs = Array.isArray(r.packs)
      ? r.packs
      : Array.isArray(r.packKeys) && shared && typeof shared === "object"
        ? r.packKeys.map((k) => (Object.hasOwn(shared, k) ? shared[k] : null))
        : null;
    if (!packs || !packs.length || packs.some((p) => !p)) return;
    // Rooms from before question types could be chosen had a mode; Classic was pick cards only.
    const { mode, ...settings } = (r.state.settings ?? {}) as RoomState["settings"] & { mode?: string };
    // Everyone reconnects; questions get some extra time back for the restart.
    // Rooms saved by an older version lack the newer fields.
    let state: RoomState = {
      ...r.state,
      history: Array.isArray(r.state.history) ? r.state.history : [],
      packChoice: r.state.packChoice ?? null,
      pickedBy: r.state.pickedBy ?? null,
      tiebreak: r.state.tiebreak ?? null,
      paused: r.state.paused ?? null,
      settings: { ...settings, lastPicks: settings.lastPicks ?? false, ...(mode === "classic" ? { offFormats: allBut("pick") } : {}) },
      players: r.state.players.map((p) => ({ ...p, connected: false })),
    };
    if ((state.phase === "question" || state.phase === "bet" || state.phase === "choosePack" || state.phase === "reveal") && state.deadline != null) state = { ...state, deadline: Math.max(state.deadline, now + 15_000) };
    const interned = this.intern(packs as Pack[]);
    if (!interned) return;
    const room: Room = {
      state,
      packs: interned.packs,
      packKeys: interned.keys,
      tokens: new Map(r.tokens),
      clients: new Set(),
      timer: null,
      lastActive: now,
      born: typeof r.born === "number" ? r.born : now,
      ip: typeof r.ip === "string" ? r.ip : "",
      createKey: isCreateKey(r.createKey) ? r.createKey : null,
    };
    this.rooms.set(state.code, room);
    this.schedule(room);
  }

  /** Stops timers and closes every connection (on shutdown, after taking a snapshot). */
  close(): void {
    clearInterval(this.sweeper);
    for (const room of this.rooms.values()) {
      if (room.timer) clearTimeout(room.timer);
      for (const c of room.clients) c.conn.close(CLOSE.shutdown, "restart");
    }
  }
}

/** Rooms with somebody connected; a big screen counts. */
function inUse(rooms: Room[]): number {
  return rooms.filter((r) => r.clients.size > 0).length;
}

/** Whole minutes, rounded up, at least one. */
function minutes(ms: number): number {
  return Math.max(1, Math.ceil(ms / 60_000));
}

function newPlayerId(): string {
  return randomBytes(6).toString("hex");
}

function emptyRoom(): RoomState {
  return { players: [] } as unknown as RoomState;
}

// A record, so adding a ClientAction type without listing it here fails the type check.
const CLIENT_ACTION_TYPES: Record<ClientAction["type"], true> = {
  start: true, pick: true, guess: true, bank: true, submitOrder: true, submitNumber: true, submitChoice: true, submitMap: true, submitCountry: true, draft: true, bet: true, close: true,
  ready: true, next: true, pause: true, resume: true, kick: true, rename: true, settings: true, again: true, choosePack: true,
};
const CLIENT_ACTIONS = new Set<string>(Object.keys(CLIENT_ACTION_TYPES));

