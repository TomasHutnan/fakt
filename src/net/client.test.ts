import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ROOM_SETTINGS } from "../engine/room.ts";
import { RoomClient, seatIsDead, type StoredSeat } from "./client.ts";
import { MAX_MESSAGE_BYTES, PROTOCOL, type ClientMessage, type ServerMessage } from "./protocol.ts";

describe("seatIsDead", () => {
  it("is true when the room is gone or the seat cannot be rejoined", () => {
    for (const e of ["noRoom", "kicked", "expired", "needName"] as const) expect(seatIsDead(e)).toBe(true);
  });
  it("is false for errors that leave the seat usable", () => {
    for (const e of [null, "busy", "invalid", "proto", "tooBig"] as const) expect(seatIsDead(e)).toBe(false);
  });
});

/** Stands in for the browser's WebSocket; the test plays the server. */
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  static get last(): FakeSocket {
    return FakeSocket.all.at(-1)!;
  }
  readyState = 0;
  bufferedAmount = 0;
  sent: ClientMessage[] = [];
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: (e: { code: number }) => void;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(m: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  close(code = 1000) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

describe("RoomClient", () => {
  const create = (seen: string[] = []): ClientMessage => ({ t: "create", v: PROTOCOL, name: "Jano", settings: DEFAULT_ROOM_SETTINGS, packs: [], seen });
  let seats: StoredSeat[];
  let clients: RoomClient[];
  const connect = (hello: ClientMessage) => {
    const c = new RoomClient(hello, (s) => seats.push(s), "ws://fakt.test/ws");
    clients.push(c);
    return c;
  };
  const keyOf = (s: FakeSocket) => {
    const m = s.sent[0];
    return m?.t === "create" ? m.key : undefined;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    seats = [];
    clients = [];
    const target = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" };
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("document", target);
    vi.stubGlobal("window", target);
  });
  afterEach(() => {
    for (const c of clients) c.close();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("sends a create again with the same key until the seat arrives, then rejoins the seat", () => {
    const c = connect(create());
    FakeSocket.last.open();
    const key = keyOf(FakeSocket.last);
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    for (let i = 2; i <= 4; i++) {
      FakeSocket.last.close(1006);
      vi.advanceTimersByTime(5000);
      expect(FakeSocket.all).toHaveLength(i);
      FakeSocket.last.open();
      expect(keyOf(FakeSocket.last)).toBe(key);
    }
    // "Try again" by hand is a resend too.
    c.reconnect();
    FakeSocket.last.open();
    expect(keyOf(FakeSocket.last)).toBe(key);

    FakeSocket.last.receive({ t: "seat", code: "BCDF", id: "p1", token: "tok" });
    expect(seats).toEqual([{ code: "BCDF", token: "tok", role: "player" }]);
    FakeSocket.last.close(1006);
    vi.advanceTimersByTime(5000);
    FakeSocket.last.open();
    expect(FakeSocket.last.sent[0]).toEqual({ t: "join", v: PROTOCOL, code: "BCDF", token: "tok" });
  });

  it("uses a new key for every new game", () => {
    connect(create());
    FakeSocket.last.open();
    const first = keyOf(FakeSocket.last);
    connect(create());
    FakeSocket.last.open();
    expect(keyOf(FakeSocket.last)).not.toBe(first);
  });

  it("stops when the server has no room for the upload (close code 1009)", () => {
    const c = connect(create());
    FakeSocket.last.open();
    FakeSocket.last.close(1009);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(c.state).toMatchObject({ status: "closed", error: "busy", busy: { why: "server", minutes: 1 } });
  });

  it("does not even connect with a create over the limit, counted in bytes", () => {
    // Two bytes per letter: under the limit in characters, over it in bytes.
    const c = connect(create(["š".repeat(MAX_MESSAGE_BYTES / 2)]));
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(0);
    expect(c.state).toMatchObject({ status: "closed", error: "tooBig" });
  });

  it("stops on busy and keeps the server's reason", () => {
    const c = connect(create());
    FakeSocket.last.open();
    FakeSocket.last.receive({ t: "error", error: "busy", busy: { why: "creates", minutes: 7 } });
    FakeSocket.last.close(1000);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(c.state).toMatchObject({ error: "busy", busy: { why: "creates", minutes: 7 } });
  });

  it("copes with a server that gives no reason", () => {
    const c = connect(create());
    FakeSocket.last.open();
    FakeSocket.last.receive({ t: "error", error: "busy" });
    expect(c.state).toMatchObject({ error: "busy", busy: null });
  });
});
