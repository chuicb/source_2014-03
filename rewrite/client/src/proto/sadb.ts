// SADB — TS port of rewrite/codec/KncSecurity/SADatabase + SecurityAssociation.
// SPI 0 default SA keys are the original EUC-KR string literals' first 8
// bytes (exact values verified from SecurityAssociation.cpp — see
// CLIENT_PLAN.md §3).
import { SA } from "./secure.js";

export const SPI0_AUTH_KEY = new Uint8Array([
  0xc0, 0xd3, 0xbd, 0xc3, 0xb7, 0xce, 0xb8, 0xb8,
]);
export const SPI0_CRYPTO_KEY = new Uint8Array([
  0xc7, 0xd8, 0xc4, 0xbf, 0xb5, 0xe9, 0xc0, 0xfd,
]);

export function makeSA(authKey: Uint8Array, cryptoKey: Uint8Array): SA {
  return { authKey, cryptoKey, seq: 1, lastSeq: 0 };
}

export class Sadb {
  private map = new Map<number, SA>();

  constructor() {
    this.map.set(0, makeSA(SPI0_AUTH_KEY, SPI0_CRYPTO_KEY));
  }

  // KSADatabase::Insert — register `sa` under a fresh local SPI.
  insert(sa: SA, spi?: number): number {
    let s = spi ?? 0;
    if (s === 0) {
      do {
        s = Math.floor(Math.random() * 65535) + 1;
      } while (this.map.has(s));
    }
    this.map.set(s, sa);
    return s;
  }

  get(spi: number): SA | undefined {
    return this.map.get(spi);
  }

  mustGet(spi: number): SA {
    const sa = this.map.get(spi);
    if (!sa) throw new Error(`no SA for spi ${spi}`);
    return sa;
  }
}
