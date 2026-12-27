import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pack } from "../content/types.ts";
import type { PickCard } from "../engine/cards.ts";
import { ANSWER_SECONDS, DEFAULT_ROOM_SETTINGS, GRACE_MS, type ClientAction, type RoomSettings, type RoomView } from "../engine/room.ts";
import { CODE_ALPHABET, PROTOCOL, type BusyInfo, type ServerMessage } from "../net/protocol.ts";
import { cleanSettings } from "../engine/room.ts";
import { allBut } from "../engine/game.ts";
import { CLOSE, Hub } from "./rooms.ts";

const opt = (text: string) => ({ text, why: `${text} why` });
export const PACK: Pack = {
  id: "t",
  title: "Test",
  lang: "sk",
  license: "CC0-1.0",
  adult: false,
  version: 1,
  questions: Array.from({ length: 8 }, (_, i) => ({
    id: `p${i}`,
    type: "pick" as const,
    prompt: `Otázka ${i}`,
    difficulty: 1 as const,
    source: "https://example.com",
    correct: ["a", "b", "c", "d", "e"].map(opt),
    wrong: ["v", "w", "x", "y", "z", "q"].map(opt),
  })),
};
const SETTINGS: RoomSettings = { ...DEFAULT_ROOM_SETTINGS, offFormats: allBut("pick"), rounds: 3, packIds: ["t"], lastPicks: false };

/** A connection that records what the hub sends. */
class FakeConn {
  sent: ServerMessage[] = [];
  closed: { code: number; reason: string } | null = null;
  handlers: { message: (raw: string) => void; close: () => void };
  constructor(
    readonly hub: Hub,
    readonly ip = "1.2.3.4",
  ) {
    this.handlers = hub.connect(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code: number, reason: string) {
    this.closed = { code, reason };
    this.handlers?.close();
  }
  msg(m: unknown) {
    this.handlers.message(typeof m === "string" ? m : JSON.stringify(m));
  }
  act(action: ClientAction | Record<string, unknown>) {
    this.msg({ t: "act", action });
  }
  drop() {
    this.handlers.close();
  }
  get view(): RoomView {
    const v = [...this.sent].reverse().find((m) => m.t === "view");
    if (!v || v.t !== "view") throw new Error("no view yet");
    return v.view;
  }
  get seat() {
    const s = this.sent.find((m) => m.t === "seat");
    return s?.t === "seat" ? s : null;
  }
  get lastError() {
    const e = [...this.sent].reverse().find((m) => m.t === "error");
    return e?.t === "error" ? e.error : null;
  }
  get busy(): BusyInfo | undefined {
    const e = [...this.sent].reverse().find((m) => m.t === "error");
    return e?.t === "error" ? e.busy : undefined;
  }
}

function create(hub: Hub, name = "Jano", settings: RoomSettings = SETTINGS, ip?: string) {
  const c = new FakeConn(hub, ip);
  c.msg({ t: "create", v: PROTOCOL, name, settings, packs: [PACK], seen: [] });
  return c;
}

function join(hub: Hub, code: string, name?: string, token?: string) {
  const c = new FakeConn(hub);
  c.msg({ t: "join", v: PROTOCOL, code, name, token });
  return c;
}

const KEY = "0123456789abcdef0123456789abcdef";
const IP = "7.7.7.7";

/** A create with a key, as clients after 1.6.1 send it (and send again after a dropped connection). */
function createKeyed(hub: Hub, key: unknown = KEY, ip = IP) {
  const c = new FakeConn(hub, ip);
  c.msg({ t: "create", v: PROTOCOL, name: "Jano", settings: SETTINGS, packs: [PACK], seen: [], key });
  return c;
}

let hub: Hub;
let logged: string[];
beforeEach(() => {
  logged = [];
  const keep = (...a: unknown[]) => void logged.push(a.join(" "));
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "warn").mockImplementation(keep);
  hub = new Hub();
});
afterEach(() => {
  hub.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("creating rooms", () => {
  it("gives the creator a seat, a secret token and a 4-letter code", () => {
    const host = create(hub);
    const seat = host.seat!;
    expect(seat.code).toMatch(new RegExp(`^[${CODE_ALPHABET}]{4}$`));
    expect(seat.id).toBeTruthy();
    expect(seat.token).toMatch(/^[0-9a-f-]{36}$/);
    expect(host.view.phase).toBe("lobby");
    expect(host.view.you).toBe(seat.id);
    expect(host.view.controller).toBe(seat.id);
    expect(hub.roomCount).toBe(1);
  });

  it("refuses bad input", () => {
    const cases: [unknown, string][] = [
      [{ t: "create", v: PROTOCOL + 1, name: "J", settings: SETTINGS, packs: [PACK], seen: [] }, "proto"],
      [{ t: "create", v: PROTOCOL, name: "J", settings: { ...SETTINGS, rounds: 0 }, packs: [PACK], seen: [] }, "invalid"],
      [{ t: "create", v: PROTOCOL, name: "J", settings: SETTINGS, packs: [{ ...PACK, questions: [] }], seen: [] }, "badPacks"],
      [{ t: "create", v: PROTOCOL, name: "J", settings: SETTINGS, packs: [], seen: [] }, "badPacks"],
      [{ t: "create", v: PROTOCOL, name: "J", settings: SETTINGS, packs: "x", seen: [] }, "badPacks"],
      [{ t: "create", v: PROTOCOL, name: "J", settings: { ...SETTINGS, difficulties: [3] }, packs: [PACK], seen: [] }, "noQuestions"],
      [{ t: "create", v: PROTOCOL, name: "  ", settings: SETTINGS, packs: [PACK], seen: [] }, "badName"],
      [{ t: "create", v: PROTOCOL, name: "J", settings: SETTINGS, packs: [PACK], seen: "x" }, "invalid"],
    ];
    for (const [i, [m, err]] of cases.entries()) {
      // Failed attempts count against the creation limit, so each case gets its own address.
      const c = new FakeConn(hub, `10.0.0.${i}`);
      c.msg(m);
      expect(c.lastError, JSON.stringify(m).slice(0, 80)).toBe(err);
      expect(c.seat).toBeNull();
    }
    expect(hub.roomCount).toBe(0);
  });

  it("ignores packs the room does not play", () => {
    const c = new FakeConn(hub);
    c.msg({ t: "create", v: PROTOCOL, name: "J", settings: SETTINGS, packs: [PACK, { ...PACK, id: "other" }, { id: 5 }], seen: [] });
    expect(c.seat).not.toBeNull();
  });

  it("closes connections that send garbage", () => {
    const c = new FakeConn(hub);
    c.msg("not json");
    expect(c.lastError).toBe("invalid");
    expect(c.closed?.code).toBe(CLOSE.invalid);
    const d = new FakeConn(hub);
    d.msg({ t: "nope" });
    expect(d.closed?.code).toBe(CLOSE.invalid);
  });

  it("limits room creation per address over time", () => {
    const h = new Hub({ roomsPerIp: 100 });
    for (let i = 0; i < h.limits.createsPerWindow; i++) expect(create(h, "J", SETTINGS, "9.9.9.9").seat).not.toBeNull();
    expect(create(h, "J", SETTINGS, "9.9.9.9").lastError).toBe("busy");
    expect(create(h, "J", SETTINGS, "8.8.8.8").seat).not.toBeNull();
    h.close();
  });

  it("limits rooms in use per address; a room everyone left frees the slot at once", () => {
    const rooms = Array.from({ length: hub.limits.roomsPerIp }, () => create(hub, "J", SETTINGS, IP));
    expect(rooms.every((r) => r.seat)).toBe(true);
    const refused = create(hub, "J", SETTINGS, IP);
    expect(refused.lastError).toBe("busy");
    expect(refused.busy).toEqual({ why: "rooms" });
    rooms[0].drop();
    expect(create(hub, "J", SETTINGS, IP).seat).not.toBeNull();
    // The empty room is still there for its player.
    expect(join(hub, rooms[0].seat!.code, undefined, rooms[0].seat!.token!).seat!.id).toBe(rooms[0].seat!.id);
  });

  it("a big screen alone keeps a room in use", () => {
    const h = new Hub({ roomsPerIp: 1 });
    const host = create(h, "J", SETTINGS, IP);
    const tv = new FakeConn(h, IP);
    tv.msg({ t: "watch", v: PROTOCOL, code: host.seat!.code });
    host.drop();
    expect(create(h, "J", SETTINGS, IP).busy).toEqual({ why: "rooms" });
    tv.drop();
    expect(create(h, "J", SETTINGS, IP).seat).not.toBeNull();
    h.close();
  });

  it("empty rooms count towards the total", () => {
    const small = new Hub({ maxRooms: 2 });
    create(small, "A", SETTINGS, "1.1.1.1").drop();
    create(small, "B", SETTINGS, "1.1.1.2").drop();
    const refused = create(small, "C", SETTINGS, "1.1.1.3");
    expect(refused.lastError).toBe("busy");
    // Ten minutes empty, and up to one more until the sweep.
    expect(refused.busy).toEqual({ why: "server", minutes: 11 });
    small.close();
  });

  it("limits creations also when every room is abandoned, and says how long to wait", () => {
    vi.useFakeTimers();
    const h = new Hub();
    for (let i = 0; i < h.limits.createsPerWindow; i++) {
      const c = create(h, "J", SETTINGS, IP);
      expect(c.seat).not.toBeNull();
      c.drop();
    }
    vi.advanceTimersByTime(3.5 * 60_000);
    const refused = create(h, "J", SETTINGS, IP);
    expect(refused.lastError).toBe("busy");
    expect(refused.busy).toEqual({ why: "creates", minutes: 8 });
    expect(h.roomCount).toBe(h.limits.createsPerWindow);
    vi.advanceTimersByTime(8 * 60_000);
    expect(create(h, "J", SETTINGS, IP).seat).not.toBeNull();
    h.close();
  });

  it("an address cannot pile up empty rooms by looking into each now and then", () => {
    vi.useFakeTimers();
    const h = new Hub();
    const seats = Array.from({ length: h.limits.createsPerWindow }, () => {
      const c = create(h, "J", SETTINGS, IP);
      c.drop();
      return c.seat!;
    });
    vi.advanceTimersByTime(8 * 60_000);
    expect(create(h, "J", SETTINGS, IP).busy).toEqual({ why: "creates", minutes: 3 });
    for (const s of seats) join(h, s.code, undefined, s.token!).drop();
    // The creations are out of the window by now, the rooms are not gone.
    vi.advanceTimersByTime(4 * 60_000);
    expect(h.roomCount).toBe(seats.length);
    expect(create(h, "J", SETTINGS, IP).busy).toEqual({ why: "creates", minutes: 7 });
    h.close();
  });

  it("counts only creations that made a room", () => {
    const h = new Hub();
    for (let i = 0; i < h.limits.createsPerWindow + 2; i++) {
      const c = new FakeConn(h, "4.4.4.4");
      c.msg({ t: "create", v: PROTOCOL, name: "J", settings: SETTINGS, packs: [], seen: [] });
      expect(c.lastError).toBe("badPacks");
    }
    expect(create(h, "J", SETTINGS, "4.4.4.4").seat).not.toBeNull();
    h.close();
  });

  it("limits connections in total and per address", () => {
    const h = new Hub({ connectionsPerIp: 3, maxConnections: 5 });
    const a = [1, 2, 3].map(() => new FakeConn(h, "5.5.5.5"));
    expect(a.every((c) => !c.closed)).toBe(true);
    const extra = new FakeConn(h, "5.5.5.5");
    expect(extra.closed?.code).toBe(CLOSE.busy);
    expect(extra.busy).toEqual({ why: "connections" });
    a[0].drop();
    expect(new FakeConn(h, "5.5.5.5").closed).toBeNull();
    new FakeConn(h, "6.6.6.6");
    new FakeConn(h, "6.6.6.7");
    const last = new FakeConn(h, "6.6.6.8");
    expect(last.closed?.code).toBe(CLOSE.busy);
    expect(last.busy).toEqual({ why: "server" });
    h.close();
  });

  it("stores identical packs once and enforces the memory budget", () => {
    const size = JSON.stringify(PACK).length;
    create(hub, "A", SETTINGS, "1.0.0.1");
    create(hub, "B", SETTINGS, "1.0.0.2");
    expect(hub.storedPackBytes).toBe(size);
    const other = { ...PACK, title: "Iný" };
    const tight = new Hub({ maxPackBytes: size + 10 });
    expect(create(tight, "A", SETTINGS, "1.0.0.1").seat).not.toBeNull();
    const c = new FakeConn(tight, "1.0.0.2");
    c.msg({ t: "create", v: PROTOCOL, name: "B", settings: SETTINGS, packs: [other], seen: [] });
    expect(c.lastError).toBe("busy");
    // With no room that could go, there is no wait to tell.
    const tiny = new Hub({ maxPackBytes: size - 1 });
    expect(create(tiny, "A").sent).toEqual([{ t: "error", error: "busy", busy: { why: "server" } }]);
    tiny.close();
    // Freed when the room goes.
    tight.sweep(Date.now() + tight.limits.idleMs + 1);
    expect(tight.storedPackBytes).toBe(0);
    tight.close();
  });

  it("limits the number of rooms", () => {
    const small = new Hub({ maxRooms: 2 });
    create(small, "A", SETTINGS, "1.1.1.1");
    create(small, "B", SETTINGS, "1.1.1.2");
    expect(create(small, "C", SETTINGS, "1.1.1.3").lastError).toBe("busy");
    small.close();
  });

  it("closes connections that flood messages", () => {
    const host = create(hub);
    for (let i = 0; i < 200 && !host.closed; i++) host.msg({ t: "ping" });
    expect(host.closed?.code).toBe(CLOSE.busy);
  });

  it("passes a lobby rename on to everyone", () => {
    const host = create(hub);
    const guest = join(hub, host.view.code, "Zuzka");
    guest.act({ type: "rename", name: "Zuzana" });
    expect(guest.lastError).toBeNull();
    expect(host.view.players.map((p) => p.name)).toEqual(["Jano", "Zuzana"]);
  });

  it("refuses oversized messages other than create", () => {
    const host = create(hub);
    host.act({ type: "kick", id: "x".repeat(20_000) });
    expect(host.closed?.code).toBe(CLOSE.invalid);
  });
});

describe("a create sent again", () => {
  it("returns the same room and host seat", () => {
    const first = createKeyed(hub);
    first.drop();
    const again = createKeyed(hub);
    expect(again.seat).toEqual(first.seat);
    expect(again.view.controller).toBe(first.seat!.id);
    expect(again.view.players).toHaveLength(1);
    expect(again.view.players[0].connected).toBe(true);
    expect(hub.roomCount).toBe(1);
  });

  it("works while the server still thinks the first connection is open, and from another address", () => {
    const first = createKeyed(hub);
    const again = createKeyed(hub, KEY, "8.8.8.8");
    expect(again.seat).toEqual(first.seat);
    first.drop();
    expect(again.view.players[0].connected).toBe(true);
    expect(hub.roomCount).toBe(1);
  });

  it("works at every limit", () => {
    for (const limits of [{ roomsPerIp: 1 }, { createsPerWindow: 1 }, { maxRooms: 1 }, { maxPackBytes: JSON.stringify(PACK).length }]) {
      const h = new Hub(limits);
      const first = createKeyed(h);
      expect(createKeyed(h).seat, JSON.stringify(limits)).toEqual(first.seat);
      expect(h.roomCount).toBe(1);
      h.close();
    }
  });

  it("works after a restart", () => {
    const first = createKeyed(hub);
    const h = new Hub({ createsPerWindow: 1, maxRooms: 1 }, JSON.parse(JSON.stringify(hub.snapshot())));
    expect(createKeyed(h).seat).toEqual(first.seat);
    expect(h.roomCount).toBe(1);
    h.close();
  });

  it("makes a new room once the first one is gone", () => {
    const first = createKeyed(hub);
    first.drop();
    hub.sweep(Date.now() + hub.limits.idleEmptyMs + 1000);
    const again = createKeyed(hub);
    expect(again.seat).not.toBeNull();
    expect(again.seat!.token).not.toBe(first.seat!.token);
  });

  it("does not bring back a creator who was removed from the room", () => {
    const host = createKeyed(hub);
    const guest = join(hub, host.seat!.code, "Zuzka");
    host.drop();
    guest.act({ type: "kick", id: host.seat!.id! });
    const again = createKeyed(hub);
    expect(again.lastError).toBe("kicked");
    expect(again.seat).toBeNull();
    expect(hub.roomCount).toBe(1);
  });

  it("other keys, and creates without one, make their own rooms", () => {
    const seats = [createKeyed(hub), createKeyed(hub, `${KEY}0`), create(hub), create(hub)].map((c) => c.seat!.code);
    expect(new Set(seats).size).toBe(4);
  });

  it("refuses bad keys", () => {
    for (const key of [5, null, {}, [KEY], "", "short", "x".repeat(65), `${KEY} `, `${KEY}\n`]) {
      const c = createKeyed(hub, key);
      expect(c.lastError, JSON.stringify(key)).toBe("invalid");
    }
    expect(hub.roomCount).toBe(0);
  });

  it("the key reaches nobody", () => {
    const host = createKeyed(hub);
    const guest = join(hub, host.seat!.code, "Zuzka");
    const tv = new FakeConn(hub);
    tv.msg({ t: "watch", v: PROTOCOL, code: host.seat!.code });
    host.act({ type: "start" });
    expect(JSON.stringify([host.sent, guest.sent, tv.sent, logged])).not.toContain(KEY);
  });
});

describe("the log", () => {
  it("has one line for each room made and removed, with the reason and no secrets", () => {
    vi.useFakeTimers();
    const h = new Hub({ roomTtlMs: 25 * 60_000 });
    const a = createKeyed(h);
    a.drop();
    createKeyed(h); // resent: no new room, no line
    const b = create(h, "Zuzka", SETTINGS, IP);
    b.drop();
    expect(logged).toEqual([
      `fakt: room created (1 rooms from one address, 1 in use, 1 in total, ${IP})`,
      `fakt: room created (2 rooms from one address, 2 in use, 2 in total, ${IP})`,
    ]);
    const start = Date.now();
    h.sweep(start + h.limits.idleEmptyMs + 1);
    h.sweep(start + h.limits.idleMs + 1);
    expect(logged.slice(2)).toEqual([
      `fakt: room removed: empty (1 rooms from one address, 1 in use, 1 in total, ${IP})`,
      `fakt: room removed: idle (0 rooms from one address, 0 in use, 0 in total, ${IP})`,
    ]);
    create(h, "Miro", SETTINGS, IP);
    h.sweep(start + h.limits.roomTtlMs + 1);
    expect(logged.at(-1)).toContain("fakt: room removed: time limit (");
    for (const secret of [KEY, "Jano", "Zuzka", "Miro", a.seat!.code, a.seat!.token!, b.seat!.code]) expect(logged.join("\n")).not.toContain(secret);
    h.close();
  });
});

describe("cleanSettings", () => {
  it("accepts good settings and drops duplicates", () => {
    expect(cleanSettings({ ...SETTINGS, difficulties: [1, 1, 2], packIds: ["t", "t"] })).toEqual({ ...SETTINGS, difficulties: [1, 2], packIds: ["t"] });
  });
  it("rejects anything odd", () => {
    for (const patch of [{ offFormats: "pick" }, { rounds: 1.5 }, { target: -1 }, { wipe: "never" }, { pace: "slow" }, { difficulties: [] }, { difficulties: [4] }, { packIds: [] }, { packIds: [1] }, { showCorrectCount: "yes" }, { lastPicks: 1 }]) {
      expect(cleanSettings({ ...SETTINGS, ...patch }), JSON.stringify(patch)).toBeNull();
    }
    expect(cleanSettings(null)).toBeNull();
  });
});

describe("joining", () => {
  it("joins by code with a name, in any letter case", () => {
    const host = create(hub);
    const code = host.seat!.code;
    const zuzka = join(hub, code.toLowerCase(), "Zuzka");
    expect(zuzka.seat!.id).toBeTruthy();
    expect(zuzka.view.players.map((p) => p.name)).toEqual(["Jano", "Zuzka"]);
    // Everyone sees the newcomer.
    expect(host.view.players).toHaveLength(2);
  });

  it("reports why a join failed", () => {
    const code = create(hub).seat!.code;
    expect(join(hub, "BBBB", "X").lastError).toBe("noRoom");
    expect(join(hub, "AEIO", "X").lastError).toBe("noRoom");
    expect(join(hub, code, "jano").lastError).toBe("nameTaken");
    expect(join(hub, code, " ").lastError).toBe("badName");
    expect(join(hub, code).lastError).toBe("needName");
    expect(join(hub, code, undefined, "bogus-token").lastError).toBe("needName");
    const old = new FakeConn(hub);
    old.msg({ t: "join", v: 0, code, name: "X" });
    expect(old.lastError).toBe("proto");
  });

  it("a returning player gets their seat back with the token, even with another name", () => {
    const host = create(hub);
    const code = host.seat!.code;
    const z1 = join(hub, code, "Zuzka");
    const { id, token } = z1.seat!;
    z1.drop();
    expect(host.view.players.find((p) => p.id === id)!.connected).toBe(false);
    const z2 = join(hub, code, "Iná", token!);
    expect(z2.seat!.id).toBe(id);
    expect(z2.seat!.token).toBe(token);
    expect(host.view.players.find((p) => p.id === id)).toMatchObject({ name: "Zuzka", connected: true });
    expect(host.view.players).toHaveLength(2);
  });

  it("a seat open on two devices stays connected until both are gone", () => {
    const host = create(hub);
    const code = host.seat!.code;
    const a = join(hub, code, "Zuzka");
    const b = join(hub, code, undefined, a.seat!.token!);
    a.drop();
    expect(host.view.players[1].connected).toBe(true);
    b.drop();
    expect(host.view.players[1].connected).toBe(false);
  });

  it("the room is full at 12 players", () => {
    const code = create(hub).seat!.code;
    for (let i = 1; i < 12; i++) expect(join(hub, code, `P${i}`).seat).not.toBeNull();
    expect(join(hub, code, "P12").lastError).toBe("full");
  });

  it("a connection cannot sit in two rooms", () => {
    const host = create(hub);
    host.msg({ t: "join", v: PROTOCOL, code: host.seat!.code, name: "Again" });
    expect(host.lastError).toBe("invalid");
  });
});

describe("big screen", () => {
  it("watches without a seat and never sees private answers", () => {
    const host = create(hub);
    const code = host.seat!.code;
    const tv = new FakeConn(hub);
    tv.msg({ t: "watch", v: PROTOCOL, code });
    expect(tv.seat).toEqual({ t: "seat", code, id: null, token: null });
    expect(tv.view.you).toBeNull();
    expect(tv.view.players).toHaveLength(1);
    // Phones learn that a big screen shows the standings.
    expect(host.view.screens).toBe(1);
    join(hub, code, "Zuzka"); // keeps the question open whatever the host picks
    host.act({ type: "start" });
    host.act({ type: "pick", option: 0 });
    expect(tv.view.phase).toBe("question");
    expect(tv.view.mine).toBeNull();
    expect(JSON.stringify(tv.sent)).not.toContain('"correct"');
    // A watcher cannot act.
    tv.act({ type: "close" });
    expect(tv.lastError).toBe("invalid");
  });

  it("limits screens per room", () => {
    const code = create(hub).seat!.code;
    for (let i = 0; i < hub.limits.maxWatchers; i++) {
      const tv = new FakeConn(hub);
      tv.msg({ t: "watch", v: PROTOCOL, code });
      expect(tv.lastError).toBeNull();
    }
    const extra = new FakeConn(hub);
    extra.msg({ t: "watch", v: PROTOCOL, code });
    expect(extra.lastError).toBe("full");
  });

  it("tells the phones when the last big screen leaves", () => {
    const host = create(hub);
    expect(host.view.screens).toBe(0);
    const tv = new FakeConn(hub);
    tv.msg({ t: "watch", v: PROTOCOL, code: host.seat!.code });
    expect(host.view.screens).toBe(1);
    tv.drop();
    expect(host.view.screens).toBe(0);
  });
});

describe("playing through the hub", () => {
  function room(n: number, settings: RoomSettings = SETTINGS) {
    const host = create(hub, "Jano", settings);
    const code = host.seat!.code;
    const others = Array.from({ length: n - 1 }, (_, i) => join(hub, code, `Hráč ${i + 1}`));
    return { host, code, all: [host, ...others] };
  }

  it("plays a full game with four phones", () => {
    const { host, code, all } = room(4);
    host.act({ type: "start" });
    let rounds = 0;
    while (host.view.phase !== "over") {
      expect(host.view.phase).toBe("question");
      rounds++;
      const card = hub.room(code)!.card as PickCard;
      const right = card.options.map((o, i) => (o.correct ? i : -1)).filter((i) => i >= 0);
      all.forEach((c, k) => {
        // Player k picks k right options then banks; player 3 busts.
        if (k === 3) return c.act({ type: "pick", option: card.options.findIndex((o) => !o.correct) });
        for (const i of right.slice(0, k + 1)) c.act({ type: "pick", option: i });
        if (c.view.phase === "question") c.act({ type: "bank" });
      });
      expect(host.view.phase).toBe("reveal");
      expect(host.view.full).not.toBeNull();
      expect(host.view.results.map((r) => r.points)).toEqual([1, 3, 6, 0]);
      all.forEach((c) => c.act({ type: "ready" }));
    }
    expect(rounds).toBe(3);
    expect(host.view.players.map((p) => p.score)).toEqual([3, 9, 18, 0]);
    // Again: back to the lobby.
    all[1].act({ type: "again" });
    expect(host.view.phase).toBe("over");
    host.act({ type: "again" });
    expect(all[2].view.phase).toBe("lobby");
    expect(all[2].view.players.every((p) => p.score === 0)).toBe(true);
  });

  it("refuses actions only the server may take, and survives junk actions", () => {
    const { host, code, all } = room(3);
    const zuzka = all[1];
    const miroId = all[2].seat!.id!;
    zuzka.act({ type: "join", id: "fake", name: "Fake" });
    zuzka.act({ type: "connect", id: miroId, connected: false });
    zuzka.act({ type: "tick", now: 1e15 });
    zuzka.act({ type: "explode" });
    zuzka.act({ type: "__proto__" });
    expect(hub.room(code)!.players.map((p) => p.name)).toEqual(["Jano", "Hráč 1", "Hráč 2"]);
    expect(hub.room(code)!.players.every((p) => p.connected)).toBe(true);
    // Junk values in valid actions change nothing and never throw.
    host.act({ type: "start" });
    for (const a of [
      { type: "pick", option: "x" },
      { type: "pick", option: null },
      { type: "pick", option: { length: 1 } },
      { type: "submitOrder", arrangement: "abc" },
      { type: "submitOrder", arrangement: { length: 4 } },
      { type: "submitNumber", value: "5" },
      { type: "submitChoice", option: 1.5 },
      { type: "draft" },
      { type: "draft", arrangement: "abc", value: "5", option: {} },
      { type: "draft", arrangement: { length: 4 } },
      { type: "draft", value: 1e999 },
      { type: "kick", id: { toString: 1 } },
      { type: "kick", id: null },
    ]) {
      expect(() => zuzka.act(a)).not.toThrow();
    }
    expect(hub.room(code)!.answers).toEqual({});
    expect(host.view.phase).toBe("question");
  });

  it("a pick sent as a string cannot score the same option twice", () => {
    const { host, code, all } = room(2);
    host.act({ type: "start" });
    const card = hub.room(code)!.card as PickCard;
    const right = card.options.findIndex((o) => o.correct);
    all[1].act({ type: "pick", option: right });
    all[1].act({ type: "pick", option: String(right) });
    all[1].act({ type: "pick", option: `${right}.0` });
    const a = hub.room(code)!.answers[all[1].seat!.id!];
    expect(a).toEqual({ type: "pick", picks: [right], status: "playing" });
  });

  it("objects that cannot become strings never crash the hub", () => {
    const evil = '{"toString":null,"valueOf":null}';
    const { host, code } = room(2);
    const raws = [
      `{"t":"join","v":1,"code":${evil},"name":"X"}`,
      `{"t":"watch","v":1,"code":${evil}}`,
      `{"t":"join","v":1,"code":"${code}","name":${evil}}`,
      `{"t":"join","v":1,"code":"${code}","token":${evil}}`,
    ];
    for (const raw of raws) {
      const c = new FakeConn(hub, "3.3.3.3");
      expect(() => c.msg(raw)).not.toThrow();
    }
    host.act({ type: "start" });
    for (const a of [`{"t":"act","action":{"type":"pick","option":${evil}}}`, `{"t":"act","action":{"type":"kick","id":${evil}}}`, `{"t":"act","action":{"type":"submitOrder","arrangement":[${evil}]}}`]) {
      expect(() => host.msg(a)).not.toThrow();
    }
    const c = new FakeConn(hub, "4.4.4.4");
    const q = { id: "x", type: "pick", prompt: "p", source: "s", asOf: JSON.parse(evil), tags: [JSON.parse(evil)], correct: [], wrong: [] };
    expect(() => c.msg({ t: "create", v: PROTOCOL, name: "J", settings: { ...SETTINGS, packIds: ["e"] }, packs: [{ ...PACK, id: "e", questions: [q, { ...q, type: JSON.parse(evil) }] }], seen: [] })).not.toThrow();
    expect(c.lastError).toBe("badPacks");
  });

  it("refuses packs that are too big before validating them", () => {
    const many = { ...PACK, id: "many", questions: Array.from({ length: 2001 }, (_, i) => ({ ...PACK.questions[0], id: `q${i}` })) };
    const c = new FakeConn(hub, "6.6.6.6");
    c.msg({ t: "create", v: PROTOCOL, name: "J", settings: { ...SETTINGS, packIds: ["many"] }, packs: [many], seen: [] });
    expect(c.lastError).toBe("badPacks");
  });

  it("validates a pack with many options quickly", () => {
    const big = { ...PACK, id: "big", questions: [{ ...PACK.questions[0], correct: Array.from({ length: 30_000 }, (_, i) => ({ text: `o${i}`, why: "w" })) }] };
    const t = performance.now();
    const c = new FakeConn(hub, "2.2.2.2");
    c.msg({ t: "create", v: PROTOCOL, name: "J", settings: { ...SETTINGS, packIds: ["big"] }, packs: [big], seen: [] });
    expect(performance.now() - t).toBeLessThan(1500);
  });

  it("ignores a spoofed sender, time or seed", () => {
    const { host, all } = room(2);
    const zuzka = all[1];
    zuzka.act({ type: "start", by: host.seat!.id, now: 0, seed: 1 });
    expect(host.view.phase).toBe("lobby");
  });

  it("only sends a view when it changed", () => {
    const { host, all } = room(2);
    host.act({ type: "start" });
    const before = all[1].sent.length;
    host.act({ type: "start" }); // no-op
    host.act({ type: "pick", option: 99 }); // no-op
    expect(all[1].sent.length).toBe(before);
  });

  it("closes the question at the deadline", () => {
    vi.useFakeTimers();
    const { host, all } = room(3, { ...SETTINGS, pace: "fast" });
    host.act({ type: "start" });
    const deadline = host.view.deadline!;
    expect(deadline - Date.now()).toBe(ANSWER_SECONDS.fast.pick * 1000);
    all[1].act({ type: "pick", option: 0 });
    vi.advanceTimersByTime(ANSWER_SECONDS.fast.pick * 1000 + GRACE_MS - 10);
    expect(host.view.phase).toBe("question");
    vi.advanceTimersByTime(50);
    expect(host.view.phase).toBe("reveal");
  });

  it("kicks: the player is told, disconnected and cannot come back with the token", () => {
    const { host, code, all } = room(3);
    const miro = all[2];
    const token = miro.seat!.token!;
    host.act({ type: "kick", id: miro.seat!.id! });
    expect(miro.lastError).toBe("kicked");
    expect(miro.closed?.code).toBe(CLOSE.kicked);
    expect(host.view.players).toHaveLength(2);
    expect(join(hub, code, undefined, token).lastError).toBe("needName");
  });

  it("the next player takes control when the host drops", () => {
    const { host, all } = room(3);
    host.drop();
    expect(all[1].view.controller).toBe(all[1].seat!.id);
    all[1].act({ type: "start" });
    expect(all[2].view.phase).toBe("question");
  });

  it("each phone sees only its own picks during the question", () => {
    const { host, code, all } = room(2);
    host.act({ type: "start" });
    const card = hub.room(code)!.card as PickCard;
    const right = card.options.findIndex((o) => o.correct);
    host.act({ type: "pick", option: right });
    expect(host.view.mine).toMatchObject({ type: "pick", points: 1 });
    expect(all[1].view.mine).toBeNull();
    const zuzkaSaw = JSON.stringify(all[1].sent);
    expect(zuzkaSaw).not.toContain('"correct"');
    expect(zuzkaSaw).not.toContain(card.options[right].why);
    expect(all[1].view.players[0].pick).toEqual({ status: "playing", found: 1 });
  });
});

describe("housekeeping", () => {
  it("removes rooms nobody uses", () => {
    const host = create(hub);
    const now = Date.now();
    hub.sweep(now + hub.limits.idleEmptyMs + 1);
    expect(hub.roomCount).toBe(1); // still connected
    host.drop();
    hub.sweep(now + hub.limits.idleEmptyMs - 1000);
    expect(hub.roomCount).toBe(1);
    hub.sweep(now + hub.limits.idleEmptyMs + 1000);
    expect(hub.roomCount).toBe(0);
  });

  it("removes rooms idle for hours even with someone connected", () => {
    const host = create(hub);
    hub.sweep(Date.now() + hub.limits.idleMs + 1);
    expect(hub.roomCount).toBe(0);
    expect(host.closed?.code).toBe(CLOSE.shutdown);
  });

  it("ends a game after its time limit, telling everyone; a new game restarts the clock", () => {
    vi.useFakeTimers();
    const h = new Hub({ roomTtlMs: 60 * 60 * 1000 });
    const host = create(h, "Jano", { ...SETTINGS, rounds: 1 });
    const code = host.seat!.code;
    host.act({ type: "start" });
    host.act({ type: "close" });
    host.act({ type: "next" });
    expect(host.view.phase).toBe("over");
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(10 * 60 * 1000);
      host.act({ type: "ready" }); // any action keeps the room active
    }
    host.act({ type: "again" });
    vi.advanceTimersByTime(15 * 60 * 1000);
    host.act({ type: "ready" }); // any action keeps the room active
    h.sweep();
    expect(h.room(code)).toBeDefined();
    // Keep it active, but past the hour since the new game.
    for (let i = 0; i < 6 && !host.closed; i++) {
      vi.advanceTimersByTime(9 * 60 * 1000);
      if (!host.closed) host.act({ type: "ready" }); // any action keeps the room active
    }
    h.sweep();
    expect(h.room(code)).toBeUndefined();
    expect(host.sent.some((m) => m.t === "error" && m.error === "expired")).toBe(true);
    expect(host.closed?.code).toBe(CLOSE.shutdown);
    h.close();
  });

  it("carries a game over a restart", () => {
    const host = create(hub, "Jano", { ...SETTINGS, pace: "fast" });
    const code = host.seat!.code;
    const zuzka = join(hub, code, "Zuzka");
    host.act({ type: "start" });
    host.act({ type: "pick", option: 0 });
    const snap = JSON.parse(JSON.stringify(hub.snapshot()));
    hub.close();
    expect(host.closed?.code).toBe(CLOSE.shutdown);

    hub = new Hub({}, snap);
    expect(hub.room(code)!.players.every((p) => !p.connected)).toBe(true);
    expect(hub.room(code)!.deadline! - Date.now()).toBeGreaterThanOrEqual(14_000);
    const back = join(hub, code, undefined, zuzka.seat!.token!);
    expect(back.seat!.id).toBe(zuzka.seat!.id);
    expect(back.view.phase).toBe("question");
    expect(back.view.players.find((p) => p.name === "Jano")!.pick?.found).toBeGreaterThanOrEqual(0);
    const hostBack = join(hub, code, undefined, host.seat!.token!);
    expect(hostBack.view.controller).toBe(host.seat!.id);
  });
});

describe("snapshots from disk", () => {
  it("stores each pack once and restores old snapshots with packs inside rooms", () => {
    const a = create(hub);
    const b = create(hub, "Zuzka");
    const snap = JSON.parse(JSON.stringify(hub.snapshot()));
    expect(Object.keys(snap.packs)).toHaveLength(1);
    expect(snap.rooms[0].packs).toBeUndefined();
    const h = new Hub({}, snap);
    expect(h.roomCount).toBe(2);
    expect(h.storedPackBytes).toBe(hub.storedPackBytes);
    // The format before shared packs.
    const old = { savedAt: 0, rooms: snap.rooms.map((r: { packKeys: string[] }) => ({ ...r, packKeys: undefined, packs: r.packKeys.map((k) => snap.packs[k]) })) };
    const h2 = new Hub({}, old);
    expect(h2.room(a.seat!.code)).toBeDefined();
    expect(h2.room(b.seat!.code)).toBeDefined();
    h.close();
    h2.close();
  });

  it("plays on in a room saved before the comeback rules existed", () => {
    const host = create(hub);
    const code = host.seat!.code;
    host.act({ type: "start" });
    const snap = JSON.parse(JSON.stringify(hub.snapshot()));
    for (const r of snap.rooms) {
      delete r.state.history;
      delete r.state.drafts;
      delete r.state.submitted;
      delete r.state.packChoice;
      delete r.state.pickedBy;
      delete r.state.settings.lastPicks;
    }
    const h = new Hub({}, snap);
    const back = new FakeConn(h, "1.1.1.1");
    back.msg({ t: "join", v: PROTOCOL, code, token: host.seat!.token });
    expect(() => back.act({ type: "close" })).not.toThrow();
    expect(h.room(code)!.phase).toBe("reveal");
    expect(h.room(code)!.history).toHaveLength(1);
    h.close();
  });

  it("turns the Classic mode of an older room into pick cards only", () => {
    const code = create(hub).seat!.code;
    const snap = JSON.parse(JSON.stringify(hub.snapshot()));
    const restored = (mode: string) => {
      snap.rooms[0].state.settings = { ...snap.rooms[0].state.settings, mode, offFormats: undefined };
      const h = new Hub({}, snap);
      const settings = h.room(code)!.settings;
      h.close();
      return settings;
    };
    expect(restored("classic").offFormats).toEqual(allBut("pick"));
    expect(restored("mix").offFormats).toBeUndefined();
    expect(restored("classic")).not.toHaveProperty("mode");
  });

  it("restores rooms saved without a creation key", () => {
    const host = create(hub);
    const snap = JSON.parse(JSON.stringify(hub.snapshot()));
    for (const r of snap.rooms) delete r.createKey;
    const h = new Hub({}, snap);
    const back = new FakeConn(h);
    back.msg({ t: "join", v: PROTOCOL, code: host.seat!.code, token: host.seat!.token });
    expect(back.seat).toEqual(host.seat);
    expect(createKeyed(h).seat!.code).not.toBe(host.seat!.code);
    h.close();
  });

  it("skips broken rooms instead of failing to start", () => {
    const good = create(hub);
    const snap = JSON.parse(JSON.stringify(hub.snapshot()));
    snap.rooms.push({ state: { code: "BBBB", players: "x" }, packs: [], tokens: [] }, null, { state: null }, { state: { code: "CCCC", players: [] }, packs: 5, tokens: [] });
    const h = new Hub({}, snap);
    expect(h.roomCount).toBe(1);
    expect(h.room(good.seat!.code)).toBeDefined();
    expect(() => new Hub({}, { savedAt: 0, rooms: "nope" } as never)).not.toThrow();
    h.close();
  });
});
