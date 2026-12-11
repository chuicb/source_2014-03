// TCP framing — TS port of rewrite/server/frame.h.
// wire = [u16 LE totalLen (incl. these 2 bytes)][secure buffer]
export const MAX_PACKET_SIZE = 32768;

export function frame(payload: Uint8Array): Uint8Array {
  const total = payload.length + 2;
  if (total > MAX_PACKET_SIZE) throw new Error(`frame too large: ${total}`);
  const out = new Uint8Array(total);
  out[0] = total & 0xff;
  out[1] = (total >>> 8) & 0xff;
  out.set(payload, 2);
  return out;
}

export class Reassembler {
  private buf: Uint8Array = new Uint8Array(0);

  append(data: Uint8Array): void {
    const merged = new Uint8Array(this.buf.length + data.length);
    merged.set(this.buf, 0);
    merged.set(data, this.buf.length);
    this.buf = merged;
  }

  // 1 = frame ready (payload without length prefix), 0 = need more, -1 = error
  pop(): Uint8Array | null {
    if (this.buf.length < 2) return null;
    const total = this.buf[0] | (this.buf[1] << 8);
    if (total < 2 || total > MAX_PACKET_SIZE) throw new Error(`bad frame length ${total}`);
    if (this.buf.length < total) return null;
    const payload = this.buf.subarray(2, total);
    const out = Uint8Array.from(payload);
    this.buf = this.buf.subarray(total);
    return out;
  }
}
