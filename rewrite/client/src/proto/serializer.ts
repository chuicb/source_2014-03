// Big-endian serializer — TS port of rewrite/codec/Serializer (KSerializer).
// Wire format facts (verified against tests/golden_vectors.txt):
//   - numbers: big-endian (HTON_*), bool = 1 byte
//   - string: u32BE byte-length + raw bytes
//   - wstring: u32BE byte-length (UTF-16LE units * 2) + UTF-16LE
//   - tags are OFF everywhere on the wire (BeginWriting(buf, false))

export class Writer {
  private buf: number[] = [];

  u8(v: number): void { this.buf.push(v & 0xff); }
  i8(v: number): void { this.u8(v); }
  u16(v: number): void { this.buf.push((v >>> 8) & 0xff, v & 0xff); }
  i16(v: number): void { this.u16(v & 0xffff); }
  u32(v: number): void {
    this.buf.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  }
  i32(v: number): void { this.u32(v | 0); }
  u64(v: bigint): void {
    const b = BigInt.asUintN(64, v);
    this.u32(Number(b >> 32n));
    this.u32(Number(b & 0xffffffffn));
  }
  i64(v: bigint | number): void { this.u64(BigInt(v)); }
  f32(v: number): void {
    const tmp = new DataView(new ArrayBuffer(4));
    tmp.setFloat32(0, v, false); // big-endian
    for (let i = 0; i < 4; i++) this.buf.push(tmp.getUint8(i));
  }
  f64(v: number): void {
    const tmp = new DataView(new ArrayBuffer(8));
    tmp.setFloat64(0, v, false);
    for (let i = 0; i < 8; i++) this.buf.push(tmp.getUint8(i));
  }
  bool(v: boolean): void { this.u8(v ? 1 : 0); }
  raw(bytes: Uint8Array | number[]): void {
    for (let i = 0; i < bytes.length; i++) this.buf.push(bytes[i] & 0xff);
  }
  str(s: string): void {
    // std::string on the wire = raw bytes; C1 sends ASCII (ids, version).
    const b = new TextEncoder().encode(s);
    this.u32(b.length);
    this.raw(b);
  }
  wstr(s: string): void {
    const units: number[] = [];
    for (let i = 0; i < s.length; i++) {
      const u = s.charCodeAt(i);
      units.push(u & 0xff, (u >>> 8) & 0xff); // UTF-16LE (JS strings are UTF-16)
    }
    this.u32(units.length);
    this.raw(units);
  }
  bytes(): Uint8Array { return Uint8Array.from(this.buf); }
  get length(): number { return this.buf.length; }
}

export class Reader {
  private off = 0;
  constructor(private readonly data: Uint8Array) {}

  private need(n: number): void {
    if (this.off + n > this.data.length) {
      throw new Error(`reader overrun: need ${n} at ${this.off}/${this.data.length}`);
    }
  }
  u8(): number { this.need(1); return this.data[this.off++]; }
  i8(): number { const v = this.u8(); return v > 127 ? v - 256 : v; }
  u16(): number { this.need(2); const v = (this.data[this.off] << 8) | this.data[this.off + 1]; this.off += 2; return v >>> 0; }
  i16(): number { const v = this.u16(); return v > 32767 ? v - 65536 : v; }
  u32(): number {
    this.need(4);
    const v = ((this.data[this.off] << 24) | (this.data[this.off + 1] << 16) |
      (this.data[this.off + 2] << 8) | this.data[this.off + 3]) >>> 0;
    this.off += 4;
    return v;
  }
  i32(): number { return this.u32() | 0; }
  u64(): bigint {
    const hi = BigInt(this.u32());
    const lo = BigInt(this.u32());
    return (hi << 32n) | lo;
  }
  i64(): bigint { return BigInt.asIntN(64, this.u64()); }
  f32(): number {
    this.need(4);
    const v = new DataView(this.data.buffer, this.data.byteOffset + this.off, 4).getFloat32(0, false);
    this.off += 4;
    return v;
  }
  f64(): number {
    this.need(8);
    const v = new DataView(this.data.buffer, this.data.byteOffset + this.off, 8).getFloat64(0, false);
    this.off += 8;
    return v;
  }
  bool(): boolean { return this.u8() !== 0; }
  raw(n: number): Uint8Array {
    this.need(n);
    const v = this.data.subarray(this.off, this.off + n);
    this.off += n;
    return v;
  }
  str(): string {
    const n = this.u32();
    return new TextDecoder().decode(this.raw(n));
  }
  wstr(): string {
    const n = this.u32(); // byte length
    if (n % 2 !== 0) throw new Error("wstring odd byte length");
    const bytes = this.raw(n);
    let s = "";
    for (let i = 0; i < n; i += 2) s += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
    return s;
  }
  get remaining(): number { return this.data.length - this.off; }
  get offset(): number { return this.off; }
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function unhex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}
