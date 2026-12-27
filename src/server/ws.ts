import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { MAX_MESSAGE_BYTES, WS_PATH } from "../net/protocol.ts";
import type { Hub } from "./rooms.ts";

// Connects WebSocket clients at /ws to the hub. Caddy terminates TLS and forwards
// the upgrade; X-Forwarded-For is trusted only from a private or loopback peer.

export interface WsOptions {
  /** Exact allowed Origin (https://fakt.hutnan.dev). Empty: the Origin's host must equal the Host header. */
  publicOrigin: string;
  /** Largest message; `create` carries the room's packs. */
  maxPayload: number;
  /** Connections that may send one that big at the same time, in total and per address. Unfinished
   *  messages stay in memory, and a few compressed kilobytes can unpack to the full size, so each
   *  one counts as maxPayload. The right ends with the first message, which is where clients send
   *  their create; after it, and without the right, SMALL_MESSAGE_BYTES is the limit. */
  maxUploads: number;
  uploadsPerIp: number;
  /** The first message must be complete by then, or a stalled upload would keep its place for good. */
  uploadMs: number;
  /** Interval of protocol pings that detect dead connections. */
  heartbeatMs: number;
}

export const DEFAULT_WS: WsOptions = { publicOrigin: "", maxPayload: MAX_MESSAGE_BYTES, maxUploads: 12, uploadsPerIp: 6, uploadMs: 120_000, heartbeatMs: 25_000 };

/** Plenty for every message but `create` (the hub takes 16 K characters). Every connection may hold
 *  this much, so it counts too. */
export const SMALL_MESSAGE_BYTES = 32 * 1024;

export function attachRooms(server: Server, hub: Hub, opts: Partial<WsOptions> = {}): WebSocketServer {
  const o = { ...DEFAULT_WS, ...opts };
  const wss = new WebSocketServer({ noServer: true, maxPayload: o.maxPayload, perMessageDeflate: { threshold: 1024 } });
  const alive = new WeakMap<WebSocket, boolean>();
  /** Connections with the right to a big message, by address. */
  const uploads = new Map<string, number>();
  /** All sockets by address, also those the hub refused, until they are really closed. */
  const sockets = new Map<string, number>();
  const allUploads = () => [...uploads.values()].reduce((a, b) => a + b, 0);

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? "").split("?")[0];
    if (path !== WS_PATH || !originAllowed(req, o.publicOrigin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    // The hub refuses connections politely (with a reason), and until such a socket closes it still
    // reads. An address that keeps opening more is cut off here.
    const ip = clientIp(req);
    if ((sockets.get(ip) ?? 0) >= 2 * hub.limits.connectionsPerIp) return void socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      alive.set(ws, true);
      count(sockets, ip, 1);
      let uploading = (uploads.get(ip) ?? 0) < o.uploadsPerIp && allUploads() < o.maxUploads;
      if (uploading) count(uploads, ip, 1);
      else limitMessages(ws);
      const late = uploading ? setTimeout(() => ws.terminate(), o.uploadMs) : undefined;
      late?.unref();
      const release = () => {
        clearTimeout(late);
        if (uploading) count(uploads, ip, -1);
        uploading = false;
      };
      const endUpload = () => {
        if (uploading && limitMessages(ws)) release();
      };
      ws.on("pong", () => alive.set(ws, true));
      const handlers = hub.connect({
        ip,
        send: (data) => {
          if (ws.readyState === ws.OPEN) ws.send(data);
        },
        close: (code, reason) => {
          // Refused: nothing big will be read from it, however long it takes to close.
          endUpload();
          ws.close(code, reason);
        },
      });
      ws.on("message", (data, isBinary) => {
        endUpload();
        if (isBinary) return ws.close(4400, "binary");
        try {
          handlers.message(data.toString());
        } catch (err) {
          console.error("fakt: socket message failed:", err);
          ws.close(4400, "invalid");
        }
      });
      ws.on("close", () => {
        count(sockets, ip, -1);
        release();
        handlers.close();
      });
      ws.on("error", (err) => {
        // A message over maxPayload: ws has sent close code 1009 and discards the rest of the upload.
        // Cutting the socket now would lose that code, and the client would send it all again.
        if ((err as NodeJS.ErrnoException).code !== "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH") ws.terminate();
      });
    });
  });

  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.get(ws)) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, o.heartbeatMs);
  beat.unref();
  wss.on("close", () => clearInterval(beat));
  return wss;
}

function count(map: Map<string, number>, ip: string, by: number): void {
  const n = (map.get(ip) ?? 0) + by;
  if (n > 0) map.set(ip, n);
  else map.delete(ip);
}

/** Lowers one connection's size limit to SMALL_MESSAGE_BYTES. ws has a limit per server only, so this
 *  sets its internal fields; false when they are not there (a test notices if an update of ws moves them). */
function limitMessages(ws: WebSocket): boolean {
  type Limited = { _maxPayload?: number } | undefined;
  const receiver = (ws as unknown as { _receiver?: Limited & { _extensions?: Record<string, Limited> } })._receiver;
  // The compression extension has its own copy for unpacked data; there is none without compression.
  const parts: Limited[] = [receiver, ...Object.values(receiver?._extensions ?? {})];
  if (parts.some((p) => typeof p?._maxPayload !== "number")) return false;
  for (const p of parts) p!._maxPayload = SMALL_MESSAGE_BYTES;
  return true;
}

export function originAllowed(req: IncomingMessage, publicOrigin: string): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  if (publicOrigin) return origin === publicOrigin;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|::ffff:(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\.)/i;

export function clientIp(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? "";
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && PRIVATE.test(peer)) {
    const last = fwd.split(",").pop()?.trim();
    if (last) return last;
  }
  return peer;
}
