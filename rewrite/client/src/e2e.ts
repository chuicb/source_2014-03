// C2 node E2E — drives the TS protocol core through the FULL field-entry
// chain against the live rewrite_server. Raw TCP by default; set
// WS_URL=ws://127.0.0.1:9413 to run the identical chain over the ws bridge
// (the exact browser transport).
//
// handshake → heartbeat → CONNECT → VERIFY → STATE_CHANGE_SERVER_SELECT →
// CURRENT_TIME → GET_SERVER_SET_DATA → SELECT_SERVER_SET → MY_UNIT list →
// (CREATE_UNIT if empty) → SELECT_UNIT (+5 NOTs) → STATE_CHANGE_FIELD →
// FIELD_LOADING_COMPLETE (= S_FIELD_MAP) → GET_MY_INVENTORY (in-field gate)
import { createConnection, Socket } from "node:net";
import { GameClient, LogLine } from "./proto/client.js";
import { ID } from "./proto/ids.js";
import { Reader, Writer, hex } from "./proto/serializer.js";
import {
  readKEGS_CURRENT_TIME_ACK,
  readKEGS_CREATE_UNIT_ACK,
  readKEGS_FIELD_LOADING_COMPLETE_ACK,
  readKEGS_GET_MY_INVENTORY_ACK,
  readKEGS_GET_SERVER_SET_DATA_ACK,
  readKEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK,
  readKEGS_SELECT_SERVER_SET_ACK,
  readKEGS_SELECT_UNIT_ACK,
  readKEGS_STATE_CHANGE_FIELD_ACK,
  readKEGS_STATE_CHANGE_SERVER_SELECT_ACK,
  writeKEGS_CREATE_UNIT_REQ,
  writeKEGS_SELECT_UNIT_REQ,
  writeKEGS_SELECT_SERVER_SET_REQ,
  writeKEGS_STATE_CHANGE_FIELD_REQ,
} from "./proto/wire.js";

const HOST = process.env.GS_HOST ?? "127.0.0.1";
const PORT = Number(process.env.GS_PORT ?? 9410);
const VERSION = "20140313";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) console.log(`  PASS: ${name}`);
  else {
    failures++;
    console.log(`  FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function log(line: LogLine): void {
  if (process.env.VERBOSE) console.log(`    ${line.dir} ${line.text}`);
}

function payloadOf(build: (w: Writer) => void): { data: Uint8Array; compressed: boolean } {
  const w = new Writer();
  build(w);
  return { data: w.bytes(), compressed: false };
}

async function main(): Promise<void> {
  // transport: raw TCP to GS_HOST:GS_PORT by default; WS_URL=ws://… routes the
  // same chain through the ws↔tcp bridge (the exact browser path).
  const wsUrl = process.env.WS_URL;
  let client: GameClient;
  let closeTransport: () => void;

  if (wsUrl) {
    console.log(`[C2 e2e] connect ws ${wsUrl}`);
    const ws = new WebSocket(wsUrl);
    ws.binaryType = "arraybuffer";
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("ws connect failed")), { once: true });
    });
    client = new GameClient({ send: (b) => ws.send(b) }, log);
    ws.addEventListener("message", (ev) => client.feed(new Uint8Array(ev.data as ArrayBuffer)));
    closeTransport = () => ws.close();
  } else {
    console.log(`[C2 e2e] connect ${HOST}:${PORT}`);
    const sock: Socket = createConnection({ host: HOST, port: PORT });
    sock.setNoDelay(true);
    client = new GameClient({ send: (b) => sock.write(Buffer.from(b)) }, log);
    sock.on("data", (d) => client.feed(new Uint8Array(d)));
    sock.on("error", (e) => {
      console.error("socket error:", e.message);
      process.exit(1);
    });
    closeTransport = () => sock.end();
  }

  // a dropped frame must fail the run, not stall it
  const guard = setTimeout(() => {
    console.error("[C2 e2e] TIMEOUT waiting for a packet");
    process.exit(3);
  }, 30_000);

  const hs = await client.handshake();
  check("handshake", hs.serverSPI > 0 && hs.localSPI > 0);

  client.heartbeat();
  const cack = await client.connect(VERSION);
  check("CONNECT iOK==0", cack.iOK === 0, `iOK=${cack.iOK}`);

  const account = process.env.E2E_ID ?? "webuser1";
  const vacc = await client.verify(account, process.env.E2E_PW ?? "webpass1");
  check("VERIFY iOK==0", vacc.iOK === 0, `iOK=${vacc.iOK}`);
  check("VERIFY AccountInfo.id matches", vacc.account.id === account);

  client.sendEvent(ID.EGS_STATE_CHANGE_SERVER_SELECT_REQ);
  const ss = await client.recvUntil(ID.EGS_STATE_CHANGE_SERVER_SELECT_ACK);
  check("STATE_CHANGE_SERVER_SELECT ACK",
    readKEGS_STATE_CHANGE_SERVER_SELECT_ACK(new Reader(ss.payload.data)).m_iOK === 0);

  client.sendEvent(ID.EGS_CURRENT_TIME_REQ);
  const ct = await client.recvUntil(ID.EGS_CURRENT_TIME_ACK);
  const time = readKEGS_CURRENT_TIME_ACK(new Reader(ct.payload.data));
  check("CURRENT_TIME populated", time.m_wstrCurrentTime.length > 0 && time.m_tCurrentTime > 0n,
    `t=${time.m_tCurrentTime}`);

  client.sendEvent(ID.EGS_GET_SERVER_SET_DATA_REQ);
  const gs = await client.recvUntil(ID.EGS_GET_SERVER_SET_DATA_ACK);
  const sets = readKEGS_GET_SERVER_SET_DATA_ACK(new Reader(gs.payload.data));
  check("GET_SERVER_SET_DATA: 1 set (id=1)",
    sets.m_iOK === 0 && sets.m_ServerSetList.length === 1 && sets.m_ServerSetList[0].serverSetID === 1,
    `n=${sets.m_ServerSetList.length}`);

  client.sendEvent(ID.EGS_SELECT_SERVER_SET_REQ,
    payloadOf((w) => writeKEGS_SELECT_SERVER_SET_REQ(w, { m_ServerSetID: 1 })));
  const sel = await client.recvUntil(ID.EGS_SELECT_SERVER_SET_ACK);
  const selAck = readKEGS_SELECT_SERVER_SET_ACK(new Reader(sel.payload.data));
  check("SELECT_SERVER_SET -> ip + masterPort",
    selAck.m_iOK === 0 && selAck.m_wstrIP.length > 0 && selAck.m_usPort === 9410,
    `ip=${selAck.m_wstrIP} port=${selAck.m_usPort}`);

  // ---- MY_UNIT list ----
  client.sendEvent(ID.EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_REQ);
  const myu = await client.recvUntil(ID.EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK);
  if (process.env.DUMP) {
    console.log(`DUMP MY_UNIT payload ${myu.payload.data.length}B: ${hex(myu.payload.data)}`);
  }
  const units = readKEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK(new Reader(myu.payload.data));
  check("MY_UNIT list iOK==0", units.m_iOK === 0, `iOK=${units.m_iOK}`);
  let unitUid = units.m_vecUnitInfo.length > 0 ? units.m_vecUnitInfo[0].m_nUnitUID : 0n;
  console.log(`    (slot=${units.m_nUnitSlot} units=${units.m_vecUnitInfo.length} firstUid=${unitUid})`);

  // ---- CREATE_UNIT when empty ----
  if (unitUid === 0n) {
    const nick = process.env.E2E_NICK ?? "WebVillager";
    client.sendEvent(ID.EGS_CREATE_UNIT_REQ,
      payloadOf((w) => writeKEGS_CREATE_UNIT_REQ(w, { m_wstrNickName: nick, m_iClass: 2 })));
    const ca = await client.recvUntil(ID.EGS_CREATE_UNIT_ACK);
    const cAck = readKEGS_CREATE_UNIT_ACK(new Reader(ca.payload.data));
    check(`CREATE_UNIT(${nick}) ok`, cAck.m_iOK === 0 && cAck.m_kUnitInfo.m_nUnitUID > 0n,
      `iOK=${cAck.m_iOK} uid=${cAck.m_kUnitInfo.m_nUnitUID} nick=${cAck.m_kUnitInfo.m_wstrNickName}`);
    unitUid = cAck.m_kUnitInfo.m_nUnitUID;
  } else {
    console.log(`  INFO: unit exists (${unitUid}), skipping CREATE_UNIT`);
  }

  // ---- SELECT_UNIT: drain NOT_1..NOT_5 then ACK ----
  client.sendEvent(ID.EGS_SELECT_UNIT_REQ,
    payloadOf((w) => writeKEGS_SELECT_UNIT_REQ(w, { m_iUnitUID: unitUid, m_setCodeEventScriptID: [] })));
  let notCount = 0;
  let selectIOk = -1;
  for (let i = 0; i < 16; i++) {
    const ev = await client.recvAny();
    if (ev.eventId >= ID.EGS_SELECT_UNIT_1_NOT && ev.eventId <= ID.EGS_SELECT_UNIT_5_NOT) {
      notCount++;
      continue;
    }
    if (ev.eventId === ID.EGS_SELECT_UNIT_ACK) {
      selectIOk = readKEGS_SELECT_UNIT_ACK(new Reader(ev.payload.data)).m_iOK;
      break;
    }
    throw new Error(`unexpected event ${ev.eventId} while waiting for SELECT_UNIT ACK`);
  }
  check("SELECT_UNIT ACK after NOTs", selectIOk === 0, `iOK=${selectIOk}`);
  check("all 5 SELECT_UNIT_NOTs delivered", notCount === 5, `nots=${notCount}`);

  // ---- STATE_CHANGE_FIELD (map 1 = village) ----
  client.sendEvent(ID.EGS_STATE_CHANGE_FIELD_REQ,
    payloadOf((w) => writeKEGS_STATE_CHANGE_FIELD_REQ(w, { m_iMapID: 1, m_bUseWarpItem: false })));
  const fack = await client.recvUntil(ID.EGS_STATE_CHANGE_FIELD_ACK);
  const fieldAck = readKEGS_STATE_CHANGE_FIELD_ACK(new Reader(fack.payload.data));
  check("STATE_CHANGE_FIELD iOK==0", fieldAck.m_iOK === 0, `iOK=${fieldAck.m_iOK}`);

  // ---- FIELD_LOADING_COMPLETE -> S_FIELD_MAP ----
  client.sendEvent(ID.EGS_FIELD_LOADING_COMPLETE_REQ, payloadOf((w) => {
    w.f32(0); w.f32(0); w.f32(0); // m_vPos VECTOR3
    w.u8(0); // m_ucLastTouchLineIndex
    w.u16(0); // m_usLastPosValue
  }));
  const lAck = await client.recvUntil(ID.EGS_FIELD_LOADING_COMPLETE_ACK);
  const loadAck = readKEGS_FIELD_LOADING_COMPLETE_ACK(new Reader(lAck.payload.data));
  check("FIELD_LOADING_COMPLETE iOK==0 (village)", loadAck.m_iOK === 0, `iOK=${loadAck.m_iOK}`);

  // ---- GET_MY_INVENTORY: original gate is S_FIELD_MAP only ----
  client.sendEvent(ID.EGS_GET_MY_INVENTORY_REQ);
  const inv = await client.recvUntil(ID.EGS_GET_MY_INVENTORY_ACK);
  const invAck = readKEGS_GET_MY_INVENTORY_ACK(new Reader(inv.payload.data));
  check("GET_MY_INVENTORY iOK==0 in-field", invAck.m_iOK === 0, `iOK=${invAck.m_iOK}`);

  clearTimeout(guard);
  closeTransport();

  if (failures) {
    console.log(`\n[C2 e2e] ${failures} check(s) FAILED`);
    process.exit(1);
  }
  console.log("\n[C2 e2e] all checks passed — web core reached S_FIELD_MAP");
}

main().catch((e) => {
  console.error("[C2 e2e] error:", e instanceof Error ? e.stack : e);
  process.exit(1);
});
