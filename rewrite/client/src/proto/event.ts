// KEvent — TS port of rewrite/server/event.{h,cpp} (SERIALIZE_DEFINE_PUT/GET).
// Wire: [KPerformerInfo: u32BE performerID + u32BE count + i64BE uids...]
//       [i64BE trace0][i64BE trace1][u16BE eventID][KSerBuffer payload]
import { getSerBuffer, putSerBuffer, SerBufferData, uncompressPayload } from "./serbuffer.js";
import { Reader, Writer } from "./serializer.js";

export const PI_GS_USER = 0x202; // SC_GAME | PC_USER (KncSend.h)

export interface KEvent {
  performerId: number;
  uids: bigint[];
  trace: [bigint, bigint];
  eventId: number;
  payload: SerBufferData;
}

export function makeEvent(eventId: number, payload: SerBufferData): KEvent {
  return {
    performerId: PI_GS_USER,
    uids: [],
    trace: [-1n, -1n],
    eventId,
    payload,
  };
}

export function encodeEvent(ev: KEvent): Uint8Array {
  const w = new Writer();
  w.u32(ev.performerId);
  w.u32(ev.uids.length);
  for (const u of ev.uids) w.i64(u);
  w.i64(ev.trace[0]);
  w.i64(ev.trace[1]);
  w.u16(ev.eventId);
  putSerBuffer(w, ev.payload);
  return w.bytes();
}

export function decodeEvent(data: Uint8Array, uncompress = true): KEvent {
  const r = new Reader(data);
  const performerId = r.u32();
  const count = r.u32();
  const uids: bigint[] = [];
  for (let i = 0; i < count; i++) uids.push(r.i64());
  const trace: [bigint, bigint] = [r.i64(), r.i64()];
  const eventId = r.u16();
  let payload = getSerBuffer(r);
  if (uncompress && payload.compressed) {
    payload = { data: uncompressPayload(payload.data), compressed: false };
  }
  return { performerId, uids, trace, eventId, payload };
}
