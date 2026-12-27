import type { Pack } from "../content/types.ts";
import type { ClientAction, RoomSettings, RoomView } from "../engine/room.ts";

// Wire protocol between a device and the room server: JSON text frames.
// Bump PROTOCOL on any incompatible change; the server refuses other versions,
// and an offline PWA may still run old code for a while.

/** 2: higher-or-lower and map cards (1.1.0). 3: country cards (1.3.0). 4: bets on number cards (1.4.0).
 *  5: question types instead of the Mix and Classic modes. */
export const PROTOCOL = 5;
export const WS_PATH = "/ws";

/** Largest message the server reads, in bytes. `create` is the only big one: it carries every enabled
 *  pack (all 52 built-in ones are 1.7 MiB). Measured in the 256 MB container: at 3 MiB one address with
 *  all its 40 connections stuck in the middle of an upload still fits, at 4 MiB it does not. */
export const MAX_MESSAGE_BYTES = 3 * 1024 * 1024;

/** Room codes: 4 consonants, no vowels (no accidental words), no look-alikes. */
export const CODE_ALPHABET = "BCDFGHJKLMNPRSTVXZ";
export const CODE_LENGTH = 4;

export type ClientMessage =
  /** `key` is random and the same on every resend, so a create sent again after a dropped connection
   *  gets the room it already made. Secret like a seat token. Clients up to 1.6.1 send none. */
  | { t: "create"; v: number; name: string; settings: RoomSettings; packs: Pack[]; seen: string[]; key?: string }
  /** Rejoin with a seat token, or take a new seat with a name. */
  | { t: "join"; v: number; code: string; token?: string; name?: string }
  /** Big screen: a read-only view without a seat. */
  | { t: "watch"; v: number; code: string }
  | { t: "act"; action: ClientAction }
  | { t: "ping" };

export type ErrorCode =
  | "proto" // client and server versions differ: reload
  | "invalid" // malformed message
  | "noRoom"
  | "full"
  | "nameTaken"
  | "badName"
  | "needName" // the token is unknown: ask for a name
  | "noQuestions"
  | "badPacks"
  | "busy" // rate limit or server capacity
  | "kicked"
  | "expired"; // the room reached its time limit

/** Details of a "busy" error. Clients up to 1.6.1 ignore them, and older servers send none. */
export interface BusyInfo {
  /** The whole server is full, or one address has too many rooms in use, new rooms or connections. */
  why: "server" | "rooms" | "creates" | "connections";
  /** Roughly how long until it is worth trying again, when that can be told. */
  minutes?: number;
}

export type ServerMessage =
  | { t: "seat"; code: string; id: string | null; token: string | null }
  | { t: "view"; view: RoomView; now: number }
  | { t: "error"; error: ErrorCode; busy?: BusyInfo }
  | { t: "pong"; now: number };

export function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z]/g, "").slice(0, CODE_LENGTH);
}

export function isCode(code: string): boolean {
  return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c));
}
