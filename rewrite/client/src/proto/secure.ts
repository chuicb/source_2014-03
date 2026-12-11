// Secure buffer — TS port of rewrite/codec/KncSecurity (Create_notRWM /
// IsAuthentic_notRWM / GetPayload_notRWM). Verified against VEC_SECURE_SPI0.
//
// Wire (headers are LITTLE-endian raw memcpy, unlike the serializer):
//   [spi u16 LE][seq u32 LE][iv 8][DES-CBC(cryptoKey, payload|pad|padLen)]
//   [HMAC-MD5(authKey, everything before) truncated to 10 bytes]
// padding: nPad = 8 - ((len+1) % 8); bytes 1..nPad; then 1 byte nPad.
import CryptoJS from "crypto-js";
import { hex, unhex } from "./serializer.js";

export interface SA {
  authKey: Uint8Array;   // 8 bytes
  cryptoKey: Uint8Array; // 8 bytes
  seq: number;           // sender's outgoing counter (u32, starts 1)
  lastSeq: number;       // highest validated incoming seq (notRWM)
}

function toWA(b: Uint8Array): CryptoJS.lib.WordArray {
  return CryptoJS.enc.Hex.parse(hex(b));
}

function fromWA(wa: CryptoJS.lib.WordArray, nbytes?: number): Uint8Array {
  const h = wa.toString();
  const n = nbytes ?? wa.sigBytes;
  return unhex(h.slice(0, n * 2));
}

function desCbcEncrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const enc = CryptoJS.DES.encrypt(toWA(data) as never, toWA(key) as never, {
    iv: toWA(iv),
    mode: CryptoJS.mode.CBC,
    padding: CryptoJS.pad.NoPadding,
  });
  return fromWA(enc.ciphertext);
}

function desCbcDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const dec = CryptoJS.DES.decrypt(
    { ciphertext: toWA(data) } as never,
    toWA(key) as never,
    { iv: toWA(iv), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.NoPadding },
  );
  return fromWA(dec, data.length);
}

function hmacMd5Trunc10(authKey: Uint8Array, data: Uint8Array): Uint8Array {
  const mac = CryptoJS.HmacMD5(toWA(data), toWA(authKey));
  return fromWA(mac, 10);
}

export function generatePadding(payloadLen: number): Uint8Array {
  const nPad = 8 - ((payloadLen + 1) % 8);
  const pad = new Uint8Array(nPad);
  for (let i = 1; i <= nPad; i++) pad[i - 1] = i; // RFC 2406 series
  return pad;
}

function validatePadding(payload: Uint8Array): number {
  if (payload.length === 0) throw new Error("empty payload");
  const nPad = payload[payload.length - 1];
  if (nPad + 1 > payload.length) throw new Error("bad pad size");
  const nPos = payload.length - nPad - 1;
  for (let i = 1; i <= nPad; i++) {
    if (payload[nPos + i - 1] !== i) throw new Error("bad pad bytes");
  }
  return nPad;
}

// KSecureBuffer::Create_notRWM — returns the full secure buffer bytes.
// `iv` is supplied by the caller (original uses rand(); any 8 bytes work).
export function createSecure(
  spi: number,
  sa: SA,
  payload: Uint8Array,
  iv: Uint8Array,
): Uint8Array {
  const pad = generatePadding(payload.length);
  const crypt = new Uint8Array(payload.length + pad.length + 1);
  crypt.set(payload, 0);
  crypt.set(pad, payload.length);
  crypt[payload.length + pad.length] = pad.length;

  const enc = desCbcEncrypt(sa.cryptoKey, iv, crypt);

  const out = new Uint8Array(2 + 4 + 8 + enc.length + 10);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, spi, true);       // LE
  dv.setUint32(2, sa.seq, true);    // LE
  out.set(iv, 6);
  out.set(enc, 14);
  const icv = hmacMd5Trunc10(sa.authKey, out.subarray(0, 14 + enc.length));
  out.set(icv, 14 + enc.length);

  // sequence increments after send — except SPI 0 (default SA never incr)
  if (spi !== 0) sa.seq = (sa.seq + 1) >>> 0 || 1;
  return out;
}

export interface ParsedSecure {
  spi: number;
  seq: number;
  payload: Uint8Array;
}

// KSecureBuffer::IsAuthentic_notRWM + GetPayload_notRWM (bCheckSequenceNum).
export function parseSecure(buf: Uint8Array, sa: SA, checkSeq = true): ParsedSecure {
  if (buf.length < 2 + 4 + 8 + 1 + 10) throw new Error("secure buffer too short");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.length);
  const spi = dv.getUint16(0, true);
  const seq = dv.getUint32(2, true);
  const iv = buf.subarray(6, 14);
  const icvExpected = buf.subarray(buf.length - 10);
  const icvActual = hmacMd5Trunc10(sa.authKey, buf.subarray(0, buf.length - 10));
  if (hex(icvExpected) !== hex(icvActual)) throw new Error("ICV mismatch (auth failed)");

  const enc = buf.subarray(14, buf.length - 10);
  const plain = desCbcDecrypt(sa.cryptoKey, iv, enc);
  const nPad = validatePadding(plain);
  const payload = plain.subarray(0, plain.length - nPad - 1);

  // notRWM sequence rule: 0 invalid; must be > last (wrap edge ignored for C1)
  if (seq === 0) throw new Error("seq 0 invalid");
  if (checkSeq) {
    if (seq <= sa.lastSeq) throw new Error(`stale seq ${seq} <= ${sa.lastSeq}`);
    sa.lastSeq = seq;
  }
  return { spi, seq, payload };
}

export function randomIv(): Uint8Array {
  const iv = new Uint8Array(8);
  crypto.getRandomValues(iv);
  return iv;
}

export function randomSpi(): number {
  // any unique nonzero u16 (server decrypts with its own SA entry;
  // the embedded SPI field is not part of the lookup — see CLIENT_PLAN §3)
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return (b[0] % 65535) + 1;
}
