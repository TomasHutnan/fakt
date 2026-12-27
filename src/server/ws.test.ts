import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { PickCard } from "../engine/cards.ts";
import { DEFAULT_ROOM_SETTINGS, type RoomSettings, type RoomView } from "../engine/room.ts";
import { MAX_MESSAGE_BYTES, PROTOCOL, WS_PATH, type ServerMessage } from "../net/protocol.ts";
import { Hub } from "./rooms.ts";
import { PACK } from "./rooms.test.ts";
import { allBut } from "../engine/game.ts";
import { attachRooms, DEFAULT_WS, SMALL_MESSAGE_BYTES } from "./ws.ts";

const ORIGIN = "https://fakt.test";
const SETTINGS: RoomSettings = { ...DEFAULT_ROOM_SETTINGS, offFormats: allBut("pick"), rounds: 2, packIds: ["t"], lastPicks: false };

let server: Server;
let hub: Hub;
let url: string;

beforeAll(async () => {
  hub = new Hub();
  server = createServer((_req, res) => res.end("ok"));
  attachRooms(server, hub, { publicOrigin: ORIGIN });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}${WS_PATH}`;
});
afterAll(async () => {
  hub.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

/** A test phone: a socket plus the last view and seat. */
class Phone {
  ws: WebSocket;
  msgs: ServerMessage[] = [];
  waiters: (() => void)[] = [];
  opened: Promise<void>;
  closed: Promise<number>;
  /** `ip`: the address the proxy would report. */
  constructor(origin = ORIGIN, ip = "10.1.1.1", compress = true) {
    this.ws = new WebSocket(url, { origin, headers: { "x-forwarded-for": ip }, perMessageDeflate: compress });
    this.closed = new Promise((r) => this.ws.once("close", (code) => r(code)));
    this.ws.on("message", (d) => {
      this.msgs.push(JSON.parse(d.toString()));
      this.waiters.splice(0).forEach((w) => w());
    });
    this.opened = new Promise((res, rej) => {
      this.ws.once("open", () => res());
      this.ws.once("error", rej);
      this.ws.once("unexpected-response", (_req, r) => rej(new Error(`HTTP ${r.statusCode}`)));
    });
  }
  send(m: unknown) {
    this.ws.send(JSON.stringify(m));
  }
  async until<T>(pick: () => T | undefined | null | false, ms = 3000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const v = pick();
      if (v) return v;
      if (Date.now() > end) throw new Error("timeout");
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 50);
      });
    }
  }
  get view(): RoomView | null {
    const v = [...this.msgs].reverse().find((m) => m.t === "view");
    return v?.t === "view" ? v.view : null;
  }
  get seat() {
    const s = this.msgs.find((m) => m.t === "seat");
    return s?.t === "seat" ? s : null;
  }
  close() {
    this.ws.close();
  }
}

const phone = async (ip: string, compress = true) => {
  const p = new Phone(ORIGIN, ip, compress);
  await p.opened;
  p.ws.on("error", () => {});
  return p;
};
const CREATE = { t: "create", v: PROTOCOL, name: "Jano", settings: SETTINGS, packs: [PACK], seen: [] };
/** A create that is too big for a connection without the right to upload. */
const BIG_CREATE = { ...CREATE, pad: "x".repeat(2 * SMALL_MESSAGE_BYTES) };

describe("rooms over WebSocket", () => {
  it("refuses other origins and paths", async () => {
    await expect(new Phone("https://evil.example").opened).rejects.toThrow("403");
    const wrong = new WebSocket(url.replace(WS_PATH, "/other"), { origin: ORIGIN });
    await expect(new Promise((res, rej) => (wrong.once("open", res), wrong.once("unexpected-response", (_q, r) => rej(new Error(String(r.statusCode))))))).rejects.toThrow("403");
  });

  it("plays a whole game with three phones and a big screen, with a reconnect in the middle", async () => {
    const host = new Phone();
    await host.opened;
    host.send({ t: "create", v: PROTOCOL, name: "Jano", settings: SETTINGS, packs: [PACK], seen: [] });
    const { code } = await host.until(() => host.seat);

    const zuzka = new Phone();
    const miro = new Phone();
    const tv = new Phone();
    await Promise.all([zuzka.opened, miro.opened, tv.opened]);
    zuzka.send({ t: "join", v: PROTOCOL, code, name: "Zuzka" });
    miro.send({ t: "join", v: PROTOCOL, code, name: "Miro" });
    tv.send({ t: "watch", v: PROTOCOL, code });
    await host.until(() => host.view?.players.length === 3);
    await tv.until(() => tv.view?.players.length === 3);

    host.send({ t: "act", action: { type: "start" } });
    await tv.until(() => tv.view?.phase === "question");

    // Miro's phone drops and comes back with its token.
    const token = (await miro.until(() => miro.seat)).token!;
    miro.close();
    await host.until(() => host.view?.players.find((p) => p.name === "Miro")?.connected === false);
    const miro2 = new Phone();
    await miro2.opened;
    miro2.send({ t: "join", v: PROTOCOL, code, token });
    await miro2.until(() => miro2.view?.phase === "question");

    for (let round = 1; round <= 2; round++) {
      const card = hub.room(code)!.card as PickCard;
      const right = card.options.findIndex((o) => o.correct);
      for (const p of [host, zuzka, miro2]) {
        p.send({ t: "act", action: { type: "pick", option: right } });
        p.send({ t: "act", action: { type: "bank" } });
      }
      await tv.until(() => tv.view?.phase === "reveal" && tv.view.round === round);
      for (const p of [host, zuzka, miro2]) p.send({ t: "act", action: { type: "ready" } });
      await tv.until(() => tv.view?.phase === (round === 2 ? "over" : "question"));
    }
    expect(tv.view!.players.map((p) => p.score)).toEqual([2, 2, 2]);
    expect(JSON.stringify(tv.msgs.filter((m) => m.t === "view" && m.view.phase === "question"))).not.toContain('"correct"');
    for (const p of [host, zuzka, miro2, tv]) p.close();
  });

  it("answers pings and reports protocol mismatches", async () => {
    const p = new Phone();
    await p.opened;
    p.send({ t: "ping" });
    await p.until(() => p.msgs.find((m) => m.t === "pong"));
    p.send({ t: "join", v: 999, code: "BCDF", name: "X" });
    await p.until(() => p.msgs.find((m) => m.t === "error" && m.error === "proto"));
    p.close();
  });

  it("takes a create just under the size limit", async () => {
    const p = new Phone();
    await p.opened;
    const msg = { t: "create", v: PROTOCOL, name: "Jano", settings: SETTINGS, packs: [PACK], seen: [], pad: "" };
    p.send({ ...msg, pad: "x".repeat(MAX_MESSAGE_BYTES - Buffer.byteLength(JSON.stringify(msg))) });
    await p.until(() => p.seat);
    p.close();
  });

  it("tells a client that its message is too big, also when the upload is far from finished", async () => {
    // Random text barely compresses, so most of it is still on its way when the server gives up.
    for (const pad of ["x".repeat(MAX_MESSAGE_BYTES), randomBytes(12 * 1024 * 1024).toString("base64")]) {
      const p = new Phone();
      await p.opened;
      const closed = new Promise<number>((r) => p.ws.once("close", (code) => r(code)));
      p.ws.on("error", () => {});
      p.send({ t: "create", pad });
      expect(await closed).toBe(1009);
    }
  });

  it("closes connections that send binary frames or garbage", async () => {
    const p = new Phone();
    await p.opened;
    const closed = new Promise<number>((r) => p.ws.once("close", (code) => r(code)));
    p.ws.send(Buffer.from([1, 2, 3]));
    expect(await closed).toBe(4400);
  });
});

describe("memory for uploads", () => {
  /** Connections that start a message and never finish it. */
  const hang = (n: number, ip: string) =>
    Promise.all(
      Array.from({ length: n }, async () => {
        const p = await phone(ip);
        p.ws.send("x".repeat(100_000), { fin: false });
        return p;
      }),
    );
  const drop = async (ps: Phone[]) => {
    for (const p of ps) p.ws.terminate();
    await Promise.all(ps.map((p) => p.closed));
    // The server hears of it a moment later.
    await new Promise((r) => setTimeout(r, 50));
  };

  it("one address gets only so many uploads at a time; joining and others' uploads still work", async () => {
    const host = await phone("10.2.0.9");
    host.send(BIG_CREATE);
    const { code } = await host.until(() => host.seat);

    const stuck = await hang(DEFAULT_WS.uploadsPerIp, "10.2.0.1");
    const late = await phone("10.2.0.1");
    late.send(BIG_CREATE);
    expect(await late.closed).toBe(1009);
    const guest = await phone("10.2.0.1");
    guest.send({ t: "join", v: PROTOCOL, code, name: "Zuzka" });
    await guest.until(() => guest.view?.players.length === 2);
    const other = await phone("10.2.0.2");
    other.send(BIG_CREATE);
    await other.until(() => other.seat);

    // A place is free again when one of them goes.
    await drop(stuck.splice(0, 1));
    const again = await phone("10.2.0.1");
    again.send(BIG_CREATE);
    await again.until(() => again.seat);
    await drop([...stuck, host, guest, other, again]);
  });

  it("limits uploads in total", async () => {
    const stuck = (await Promise.all(Array.from({ length: DEFAULT_WS.maxUploads / DEFAULT_WS.uploadsPerIp }, (_, i) => hang(DEFAULT_WS.uploadsPerIp, `10.3.0.${i}`)))).flat();
    const late = await phone("10.3.0.99");
    late.send(BIG_CREATE);
    expect(await late.closed).toBe(1009);
    await drop(stuck);
    const next = await phone("10.3.0.99");
    next.send(BIG_CREATE);
    await next.until(() => next.seat);
    await drop([next]);
  });

  it("the first message ends the right to upload, whatever became of it", async () => {
    // Phones that show "no such game" stay connected; they must not keep others from creating one.
    const lost: Phone[] = [];
    for (let i = 0; i <= DEFAULT_WS.uploadsPerIp; i++) {
      const p = await phone("10.4.0.1");
      p.send({ t: "join", v: PROTOCOL, code: "ZZZZ", name: "X" });
      await p.until(() => p.msgs.some((m) => m.t === "error" && m.error === "noRoom"));
      lost.push(p);
    }
    const hosts: Phone[] = [];
    for (let i = 0; i <= DEFAULT_WS.uploadsPerIp; i++) {
      const p = await phone("10.4.0.1", i % 2 === 0);
      p.send(BIG_CREATE);
      await p.until(() => p.seat);
      hosts.push(p);
    }
    // Compressed and not; compressed, this is a few hundred bytes on the wire.
    for (const p of hosts.slice(0, 2)) {
      p.send({ t: "ping", pad: "x".repeat(SMALL_MESSAGE_BYTES) });
      expect(await p.closed).toBe(1009);
    }
    await drop([...hosts.slice(2), ...lost]);
  });

  it("a stalled upload loses its place after a while, a phone in a room does not", async () => {
    const srv = createServer();
    attachRooms(srv, hub, { publicOrigin: ORIGIN, maxUploads: 2, uploadMs: 300 });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const before = url;
    url = `ws://127.0.0.1:${(srv.address() as AddressInfo).port}${WS_PATH}`;
    try {
      const host = await phone("10.6.0.1");
      host.send(BIG_CREATE);
      await host.until(() => host.seat);
      const stuck = await hang(2, "10.6.0.1");
      const start = Date.now();
      await Promise.all(stuck.map((p) => p.closed));
      expect(Date.now() - start).toBeLessThan(2000);
      const next = await phone("10.6.0.1");
      next.send(BIG_CREATE);
      await next.until(() => next.seat);
      expect(host.ws.readyState).toBe(WebSocket.OPEN);
      await drop([host, next]);
    } finally {
      url = before;
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    }
  });

  it("connections the hub refuses give their place back at once", async () => {
    // Joins first, so that they hold no place themselves; then the address is full.
    const all: Phone[] = [];
    for (let i = 0; i < hub.limits.connectionsPerIp; i++) {
      const p = await phone("10.7.0.1");
      p.send({ t: "ping" });
      await p.until(() => p.msgs.length);
      all.push(p);
    }
    const refused: Phone[] = [];
    for (let i = 0; i < DEFAULT_WS.uploadsPerIp; i++) {
      const p = await phone("10.7.0.1");
      p.ws.pause(); // never answers the close
      refused.push(p);
    }
    await drop(all.splice(0, 1));
    const host = await phone("10.7.0.1");
    host.send(BIG_CREATE);
    await host.until(() => host.seat);
    await drop([...all, ...refused, host]);
  });

  it("cuts off an address that keeps opening connections beyond the limit", async () => {
    const all: Phone[] = [];
    for (let i = 0; i < 2 * hub.limits.connectionsPerIp; i++) {
      const p = await phone("10.5.0.1");
      // Never answers the server's close, so the refused ones stay half open.
      p.ws.pause();
      all.push(p);
    }
    await expect(phone("10.5.0.1")).rejects.toThrow();
    const other = await phone("10.5.0.2");
    await drop([...all, other]);
    const back = await phone("10.5.0.1");
    await drop([back]);
  });
});
