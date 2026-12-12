// GameClient session driver — the TS twin of rewrite/testclient's
// DoHandshake/DoConnect/DoVerify loop. Transport is abstract so the same
// code runs under node (net socket, e2e) and the browser (ws bridge).
//
// SPI discipline mirrors testclient: incoming packets are decrypted with the
// SA registered under OUR local SPI (same keys the server generated); the
// embedded SPI field of a received frame is never used for lookup
// (see KSecureBuffer::IsValidSPIndex — Find(m_nSPIndex)).
import { decodeEvent, encodeEvent, KEvent, makeEvent } from "./event.js";
import { frame, Reassembler } from "./frame.js";
import { ID } from "./ids.js";
export { ID };
import { connectReq, emptyReq, readConnectAck, readVerifyAck, ConnectAck, VerifyAck } from "./packets.js";
import { Reader, hex } from "./serializer.js";
import { createSecure, parseSecure, randomIv, randomSpi, SA } from "./secure.js";
import { Sadb } from "./sadb.js";

export interface Transport {
  send(bytes: Uint8Array): void;
}

export interface LogLine {
  dir: ">>" | "<<";
  kind: "event" | "raw";
  text: string;
}

export type LogFn = (line: LogLine) => void;

export interface HandshakeInfo {
  serverSPI: number;
  localSPI: number;
}

export class GameClient {
  readonly sadb = new Sadb();
  private spiLocal = 0;
  private rxSpi = 0; // 0 until handshake completes (SPI 0 default SA)
  private reasm = new Reassembler();
  private rxQueue: KEvent[] = [];
  private rxWaiters: ((ev: KEvent) => void)[] = [];
  private rxError: Error | null = null;
  private unmatched: ((ev: KEvent) => void) | null = null;

  constructor(
    private readonly transport: Transport,
    private readonly log: LogFn = () => {},
  ) {}

  /**
   * Handler for events nobody is actively waiting on (asynchronous NOTs:
   * party/trade invites, room broadcasts). Registered handlers receive every
   * packet that no recvUntil/recvAny waiter claimed — including packets a
   * recvUntil skipped past while hunting for its target id. A send →
   * recvUntil action sequence stays safe: the waiter registers in the same
   * synchronous turn as the send, before any network callback can pump.
   */
  onUnmatched(cb: (ev: KEvent) => void): void {
    this.unmatched = cb;
  }

  // raw TCP/ws bytes in — reassemble → decrypt → decode → queue
  feed(bytes: Uint8Array): void {
    this.reasm.append(bytes);
    for (;;) {
      let payload: Uint8Array | null;
      try {
        payload = this.reasm.pop();
      } catch (e) {
        this.rxError = e as Error;
        this.pump();
        return;
      }
      if (!payload) return;
      this.handleFrame(payload);
    }
  }

  private handleFrame(payload: Uint8Array): void {
    try {
      const sa = this.sadb.mustGet(this.rxSpi);
      const parsed = parseSecure(payload, sa);
      const ev = decodeEvent(parsed.payload);
      this.log({
        dir: "<<",
        kind: "event",
        text: `id=${ev.eventId} seq=${parsed.seq} spi=${parsed.spi} payload=${ev.payload.data.length}B`,
      });
      this.rxQueue.push(ev);
      this.pump();
    } catch (e) {
      this.rxError = e as Error;
      this.pump();
    }
  }

  private pump(): void {
    while (this.rxQueue.length) {
      if (this.rxWaiters.length) {
        const wait = this.rxWaiters.shift()!;
        wait(this.rxQueue.shift()!);
      } else if (this.unmatched) {
        this.unmatched(this.rxQueue.shift()!);
      } else {
        break; // nobody waiting — keep buffering (e2e-style polling)
      }
    }
  }

  // ---- sending ----
  sendEvent(eventId: number, payload = emptyReq()): void {
    if (this.spiLocal === 0) throw new Error("not handshaked yet");
    const ev = makeEvent(eventId, payload);
    const encoded = encodeEvent(ev);
    const secure = createSecure(this.spiLocal, this.sadb.mustGet(this.spiLocal), encoded, randomIv());
    this.transport.send(frame(secure));
    this.log({ dir: ">>", kind: "event", text: `id=${eventId} payload=${payload.data.length}B` });
  }

  private recvEvent(timeoutMs = 8000): Promise<KEvent> {
    if (this.rxError) return Promise.reject(this.rxError);
    if (this.rxQueue.length) return Promise.resolve(this.rxQueue.shift()!);
    return new Promise((resolve, reject) => {
      // the waiter must be removed on timeout — a stale entry would swallow
      // the next arrival for a caller that already gave up (C6 field e2e)
      const waiter = (ev: KEvent): void => {
        clearTimeout(timer);
        resolve(ev);
      };
      const timer = setTimeout(() => {
        const i = this.rxWaiters.indexOf(waiter);
        if (i >= 0) this.rxWaiters.splice(i, 1);
        reject(new Error("recv timeout"));
      }, timeoutMs);
      this.rxWaiters.push(waiter);
    });
  }

  /** next event off the wire (for drain-and-count loops) */
  recvAny(timeoutMs = 8000): Promise<KEvent> {
    return this.recvEvent(timeoutMs);
  }

  async recvUntil(want: number, timeoutMs = 8000): Promise<KEvent> {
    for (let i = 0; i < 32; i++) {
      const ev = await this.recvEvent(timeoutMs);
      if (ev.eventId === want) return ev;
      // drain-parse must succeed (mirrors testclient RecvUntil)
      new Reader(ev.payload.data);
      // skipped packets are still interesting to the UI dispatcher; without
      // a dispatcher they go BACK to the queue tail instead of being dropped
      // (C6: the field CHANGE_USER_LIST_NOT can overtake a later recvUntil
      // target during the entry chain and must survive the skip). The yield
      // is required: re-queued packets would otherwise be re-taken in the
      // same microtask chain and starve the I/O that carries the target.
      if (this.unmatched) this.unmatched(ev);
      else {
        this.rxQueue.push(ev);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    throw new Error(`event ${want} not seen within 32 packets`);
  }

  // ---- chain (mirrors testclient DoHandshake / DoConnect / DoVerify) ----
  async handshake(): Promise<HandshakeInfo> {
    const ev = await this.recvEvent(); // E_ACCEPT_CONNECTION_NOT via SPI 0
    if (ev.eventId !== ID.E_ACCEPT_CONNECTION_NOT) {
      throw new Error(`expected E_ACCEPT_CONNECTION_NOT(${ID.E_ACCEPT_CONNECTION_NOT}), got ${ev.eventId}`);
    }
    const parsed = parseHandshakePayload(ev.payload.data);

    // X2ServerProtocol/Socket/Session.cpp:529 — Insert regenerates OUR local
    // SPI (same keys); server ignores the embedded SPI on our packets.
    const sa: SA = {
      authKey: parsed.sa.authKey,
      cryptoKey: parsed.sa.cryptoKey,
      seq: parsed.sa.seq,
      lastSeq: parsed.sa.lastSeq,
    };
    let local = randomSpi();
    local = this.sadb.insert(sa, local);
    this.spiLocal = local;
    this.rxSpi = local;
    this.log({ dir: "<<", kind: "raw", text: `handshake serverSPI=${parsed.spiServer} localSPI=${local}` });
    return { serverSPI: parsed.spiServer, localSPI: local };
  }

  async connect(version: string): Promise<ConnectAck> {
    this.sendEvent(ID.EGS_CONNECT_REQ, connectReq(version));
    const ack = await this.recvUntil(ID.EGS_CONNECT_ACK);
    return readConnectAck(new Reader(ack.payload.data));
  }

  async verify(id: string, pw: string): Promise<VerifyAck> {
    this.sendEvent(ID.EGS_VERIFY_ACCOUNT_REQ, verifyReqPayload(id, pw));
    const ack = await this.recvUntil(ID.EGS_VERIFY_ACCOUNT_ACK);
    return readVerifyAck(new Reader(ack.payload.data));
  }

  heartbeat(): void {
    this.sendEvent(ID.E_HEART_BEAT, makeHeartbeat());
  }
}

// payload builders kept separate so packets.ts stays parse-focused
import { verifyReq } from "./packets.js";
function verifyReqPayload(id: string, pw: string) {
  return verifyReq(id, pw);
}
function makeHeartbeat() {
  // KEvent with char dummy (testclient: SetData(..., E_HEART_BEAT, cDummy))
  return { data: new Uint8Array([0]), compressed: false };
}

export interface ParsedHandshake {
  spiServer: number;
  sa: { authKey: Uint8Array; cryptoKey: Uint8Array; seq: number; lastSeq: number; mask: number };
}

// KEvent kbuff of E_ACCEPT_CONNECTION_NOT:
//   [u16BE spi][string authKey][string cryptoKey][u32BE seq][u32BE last][u32BE mask]
// (KByteStream Put = u32 len + bytes, big-endian via KSerializer)
export function parseHandshakePayload(data: Uint8Array): ParsedHandshake {
  const r = new Reader(data);
  const spiServer = r.u16();
  const authLen = r.u32();
  const authKey = Uint8Array.from(r.raw(authLen));
  const cryptoLen = r.u32();
  const cryptoKey = Uint8Array.from(r.raw(cryptoLen));
  const seq = r.u32();
  const lastSeq = r.u32();
  const mask = r.u32();
  return { spiServer, sa: { authKey, cryptoKey, seq, lastSeq, mask } };
}

export function toHex(b: Uint8Array): string {
  return hex(b);
}
