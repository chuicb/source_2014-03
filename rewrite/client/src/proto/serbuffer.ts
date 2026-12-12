// KSerBuffer — TS port of rewrite/codec/Serializer/SerBuffer.
// Put: u32BE innerLen; if > 0: u8 compressFlag + raw bytes.
// Compressed raw = [u32 LE originSize][zlib stream, compress2 level 1].
import { deflate, inflate } from "pako";
import { Reader, Writer } from "./serializer.js";

export interface SerBufferData {
  data: Uint8Array;
  compressed: boolean;
}

export function putSerBuffer(w: Writer, buf: SerBufferData): void {
  w.u32(buf.data.length);
  if (buf.data.length === 0) return;
  w.u8(buf.compressed ? 1 : 0);
  w.raw(buf.data);
}

export function defaultSerBufferData(): SerBufferData {
  return { data: new Uint8Array(0), compressed: false };
}

export function getSerBuffer(r: Reader): SerBufferData {
  const len = r.u32();
  if (len === 0) return { data: new Uint8Array(0), compressed: false };
  const flag = r.u8();
  const raw = r.raw(len);
  if (flag === 0) return { data: Uint8Array.from(raw), compressed: false };
  // decompress on read (mirrors KSerBuffer::UnCompress done by callers;
  // we return the raw stored bytes + flag so callers can uncompress lazily)
  return { data: Uint8Array.from(raw), compressed: true };
}

// KSerBuffer::Compress — [u32 LE originSize][zlib level 1]
export function compressPayload(raw: Uint8Array): Uint8Array {
  const z = deflate(raw, { level: 1 });
  const out = new Uint8Array(4 + z.length);
  new DataView(out.buffer).setUint32(0, raw.length, true); // LE origin size
  out.set(z, 4);
  return out;
}

// KSerBuffer::UnCompress for stored compressed bytes
export function uncompressPayload(stored: Uint8Array): Uint8Array {
  const origin = new DataView(stored.buffer, stored.byteOffset, 4).getUint32(0, true);
  const out = inflate(stored.subarray(4));
  if (out.length !== origin) {
    throw new Error(`uncompress size mismatch: ${out.length} != ${origin}`);
  }
  return out;
}

// Convenience: serialize an event payload into compressed-or-not form.
export function makePayload(write: (w: Writer) => void, compress = false): SerBufferData {
  const w = new Writer();
  write(w);
  const raw = w.bytes();
  if (compress) return { data: compressPayload(raw), compressed: true };
  return { data: raw, compressed: false };
}
