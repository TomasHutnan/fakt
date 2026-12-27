import type { ClientAction, RoomView } from "../engine/room.ts";
import { MAX_MESSAGE_BYTES, PROTOCOL, WS_PATH, type BusyInfo, type ClientMessage, type ErrorCode, type ServerMessage } from "./protocol.ts";

// One device's connection to a room. Reconnects on its own (phones lock, Wi-Fi drops)
// and rejoins with the seat token; the room resends the full view each time.

export type Role = "player" | "screen";

/** What a device remembers to get back into its room after a reload. */
export interface StoredSeat {
  code: string;
  token: string | null;
  role: Role;
}

/** The server's errors, plus `tooBig`: the enabled packs do not fit into one message. */
export type ClientError = ErrorCode | "tooBig";

export interface ClientState {
  status: "connecting" | "open" | "closed";
  code: string | null;
  you: string | null;
  view: RoomView | null;
  /** Server clock minus local clock, in ms. */
  offset: number;
  /** Last error; fatal ones stop reconnecting. */
  error: ClientError | null;
  /** What exactly is full, when the error is "busy" and the server says so. */
  busy: BusyInfo | null;
}

/** Errors after which reconnecting cannot help. */
const FATAL: ClientError[] = ["tooBig", "proto", "noRoom", "kicked", "expired", "full", "nameTaken", "badName", "needName", "noQuestions", "badPacks", "busy", "invalid"];

/** How long a first connection may take before the UI offers a retry. */
export const CONNECT_TIMEOUT_MS = 12_000;

/** Errors after which this device no longer has a seat in the room (a seat that cannot be rejoined). */
const DEAD_SEAT: ClientError[] = ["noRoom", "kicked", "expired", "needName"];

export function seatIsDead(error: ClientError | null): boolean {
  return error != null && DEAD_SEAT.includes(error);
}

export function roomUrl(): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${WS_PATH}`;
}

/** Close code of a message over the server's size limit. A create over the real limit is never sent, so
 *  it means that too many others are uploading: the server then takes only small messages. */
const TOO_BIG = 1009;

/** 128 random bits. Not randomUUID, which needs HTTPS (the dev server on a phone has none). */
function newKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export class RoomClient {
  state: ClientState = { status: "connecting", code: null, you: null, view: null, offset: 0, error: null, busy: null };
  private ws: WebSocket | null = null;
  private hello: ClientMessage;
  private stopped = false;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastMessage = 0;
  private offsets: number[] = [];
  private listeners = new Set<(s: ClientState) => void>();

  constructor(
    hello: ClientMessage,
    private onSeat: (seat: StoredSeat) => void,
    private url = roomUrl(),
  ) {
    // One key for all resends of this create, so that they cannot make a second room.
    this.hello = hello.t === "create" ? { ...hello, key: newKey() } : hello;
    this.state.code = "code" in hello ? hello.code : null;
    // Checked here as well as by the server: a proxy may drop the connection before its close code arrives,
    // and that looks like a bad network, worth uploading everything again.
    if (hello.t === "create" && new TextEncoder().encode(JSON.stringify(this.hello)).length > MAX_MESSAGE_BYTES) {
      this.stopped = true;
      this.state = { ...this.state, status: "closed", error: "tooBig" };
      return;
    }
    this.open();
    document.addEventListener("visibilitychange", this.onVisible);
    window.addEventListener("online", this.onVisible);
  }

  subscribe(fn: (s: ClientState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  send(action: ClientAction): void {
    this.raw({ t: "act", action });
  }

  /** Local time corrected to the server's clock. */
  now(): number {
    return Date.now() + this.state.offset;
  }

  close(): void {
    this.stopped = true;
    document.removeEventListener("visibilitychange", this.onVisible);
    window.removeEventListener("online", this.onVisible);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.ws?.close(1000, "bye");
    this.ws = null;
  }

  /** Drops the current socket and tries again right away (after a connection that never opened). */
  reconnect(): void {
    if (this.stopped) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retries = 0;
    const old = this.ws;
    this.ws = null;
    if (this.pingTimer) clearInterval(this.pingTimer);
    old?.close();
    this.open();
  }

  /** Bytes are still on their way to the server (the create message carries every enabled pack). */
  get sending(): boolean {
    return (this.ws?.bufferedAmount ?? 0) > 0;
  }

  private set(patch: Partial<ClientState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  private raw(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private open(): void {
    if (this.stopped) return;
    this.set({ status: "connecting" });
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      return this.retry();
    }
    this.ws = ws;
    ws.onopen = () => {
      this.retries = 0;
      this.offsets = [];
      this.lastMessage = Date.now();
      this.set({ status: "open", error: null, busy: null });
      ws.send(JSON.stringify(this.hello));
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        // No word from the server for a while: the connection is dead even if the browser has not noticed.
        // A big create message (all enabled packs) can take a minute on a slow uplink: still sending is
        // not dead, and the server's answer gets its full time from the end of the upload.
        if (ws.bufferedAmount > 0) this.lastMessage = Date.now();
        if (Date.now() - this.lastMessage > 45_000) return ws.close();
        this.raw({ t: "ping" });
      }, 15_000);
    };
    ws.onmessage = (e) => {
      this.lastMessage = Date.now();
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(e.data)) as ServerMessage;
      } catch {
        return;
      }
      this.onMessage(msg);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      // Closed for sending too fast: wait the longest before trying again.
      if (e.code === 4429) this.retries = 10;
      this.ws = null;
      if (this.pingTimer) clearInterval(this.pingTimer);
      if (e.code === TOO_BIG) {
        // Uploading everything again right away would not help.
        this.stopped = true;
        return this.set({ status: "closed", error: "busy", busy: { why: "server", minutes: 1 } });
      }
      this.set({ status: "closed" });
      if (!this.state.error || !FATAL.includes(this.state.error)) this.retry();
    };
  }

  private onMessage(msg: ServerMessage): void {
    switch (msg.t) {
      case "seat": {
        // From now on, reconnects rejoin this seat (or keep watching).
        this.hello = msg.id && msg.token ? { t: "join", v: PROTOCOL, code: msg.code, token: msg.token } : { t: "watch", v: PROTOCOL, code: msg.code };
        this.onSeat({ code: msg.code, token: msg.token, role: msg.id ? "player" : "screen" });
        this.set({ code: msg.code, you: msg.id });
        return;
      }
      case "view":
        this.clock(msg.now);
        this.set({ view: msg.view });
        return;
      case "pong":
        this.clock(msg.now);
        return;
      case "error":
        this.set({ error: msg.error, busy: msg.busy ?? null });
        if (FATAL.includes(msg.error)) this.stopped = true;
        return;
    }
  }

  /** Offset estimate: the smallest network delay gives the best one, so keep the largest of recent samples. */
  private clock(serverNow: number): void {
    this.offsets = [...this.offsets.slice(-9), serverNow - Date.now()];
    const offset = Math.max(...this.offsets);
    if (offset !== this.state.offset) this.set({ offset });
  }

  private retry(): void {
    if (this.stopped || this.retryTimer) return;
    const wait = Math.min(5000, 300 * 2 ** this.retries++);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, wait);
  }

  private onVisible = (): void => {
    if (document.visibilityState !== "visible" || this.stopped) return;
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) {
      // Back from the lock screen: make sure the socket is still alive.
      this.raw({ t: "ping" });
      return;
    }
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retries = 0;
    this.open();
  };
}
