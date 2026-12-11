// C2+C3 node E2E — drives the TS protocol core through the FULL field-entry
// chain and a solo dungeon run (30040) against the live rewrite_server. Raw
// TCP by default; set WS_URL=ws://127.0.0.1:9413 to run the identical chain
// over the ws bridge (the exact browser transport).
//
// field entry: handshake → heartbeat → CONNECT → VERIFY →
// STATE_CHANGE_SERVER_SELECT → CURRENT_TIME → GET_SERVER_SET_DATA →
// SELECT_SERVER_SET → MY_UNIT list → (CREATE_UNIT if empty) →
// SELECT_UNIT (+5 NOTs) → STATE_CHANGE_FIELD → FIELD_LOADING_COMPLETE
// (= S_FIELD_MAP) → GET_MY_INVENTORY (in-field gate)
//
// dungeon run (testclient Test_P4_DungeonRun blueprint): CREATE_TUTORIAL_ROOM
// → MY_USER_UNIT_INFO → CHANGE_DIFFICULTY → READY → GAME_START → GAME_LOADING
// → PLAY_START → NPC_CREATE/DIE, USER_DIE, GET_ITEM (MUST-reply coverage) →
// stage0 {sub0 → sub1} → stage1 {sub0} → KILLALLNPC → END_GAME → RESULT →
// LEAVE_ROOM → back to field → room re-create (reuse) → LEAVE
import { createConnection, Socket } from "node:net";
import { GameClient, LogLine } from "./proto/client.js";
import { ID } from "./proto/ids.js";
import { Reader, Writer, hex } from "./proto/serializer.js";
import {
  defaultKEGS_CREATE_TUTORIAL_ROOM_REQ,
  defaultKEGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT,
  defaultKEGS_GET_ITEM_REQ,
  defaultKEGS_LEAVE_ROOM_REQ,
  defaultKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ,
  defaultKEGS_NPC_UNIT_DIE_REQ,
  defaultKEGS_RESULT_SUCCESS_REQ,
  defaultKEGS_USER_UNIT_DIE_REQ,
  defaultKNPCUnitReq,
  readKEGS_CURRENT_TIME_ACK,
  readKEGS_CREATE_TUTORIAL_ROOM_ACK,
  readKEGS_CREATE_UNIT_ACK,
  readKEGS_DUNGEON_KILLALLNPC_CHECK_ACK,
  readKEGS_DUNGEON_SUB_STAGE_CLEAR_ACK,
  readKEGS_END_GAME_DUNGEON_RESULT_DATA_NOT,
  readKEGS_FIELD_LOADING_COMPLETE_ACK,
  readKEGS_GET_MY_INVENTORY_ACK,
  readKEGS_GET_SERVER_SET_DATA_ACK,
  readKEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK,
  readKEGS_NPC_UNIT_CREATE_NOT,
  readKEGS_PLAY_START_NOT,
  readKEGS_SELECT_SERVER_SET_ACK,
  readKEGS_SELECT_UNIT_ACK,
  readKEGS_STATE_CHANGE_FIELD_ACK,
  readKEGS_STATE_CHANGE_GAME_START_NOT,
  readKEGS_STATE_CHANGE_RESULT_NOT,
  readKEGS_STATE_CHANGE_SERVER_SELECT_ACK,
  writeKEGS_CHANGE_READY_REQ,
  writeKEGS_CREATE_TUTORIAL_ROOM_REQ,
  writeKEGS_CREATE_UNIT_REQ,
  writeKEGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT,
  writeKEGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ,
  writeKEGS_DUNGEON_STAGE_LOAD_REQ,
  writeKEGS_DUNGEON_SUB_STAGE_CLEAR_REQ,
  writeKEGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_REQ,
  writeKEGS_DUNGEON_SUB_STAGE_OPEN_REQ,
  writeKEGS_END_GAME_REQ,
  writeKEGS_GAME_LOADING_REQ,
  writeKEGS_GET_ITEM_REQ,
  writeKEGS_LEAVE_ROOM_REQ,
  writeKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ,
  writeKEGS_NPC_UNIT_CREATE_REQ,
  writeKEGS_NPC_UNIT_DIE_REQ,
  writeKEGS_RESULT_SUCCESS_REQ,
  writeKEGS_SELECT_UNIT_REQ,
  writeKEGS_SELECT_SERVER_SET_REQ,
  writeKEGS_STATE_CHANGE_FIELD_REQ,
  writeKEGS_STATE_CHANGE_GAME_START_REQ,
  writeKEGS_STATE_CHANGE_RESULT_REQ,
  writeKEGS_USER_UNIT_DIE_REQ,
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
    console.error("[C2/C3 e2e] TIMEOUT waiting for a packet");
    process.exit(3);
  }, 60_000);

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

  // ================= C3: solo dungeon run 30040 =================
  // blueprint: testclient Test_P4_DungeonRun (PORTING.md Phase 4 chain)

  // --- CREATE_TUTORIAL_ROOM (30040, solo) — gate: SERVER_SELECT|FIELD_MAP ---
  const roomReq = defaultKEGS_CREATE_TUTORIAL_ROOM_REQ();
  roomReq.m_RoomInfo.m_iDungeonID = 30040;
  roomReq.m_RoomInfo.m_DifficultyLevel = 0;
  client.sendEvent(ID.EGS_CREATE_TUTORIAL_ROOM_REQ, payloadOf((w) =>
    writeKEGS_CREATE_TUTORIAL_ROOM_REQ(w, roomReq)));
  const ctAck = readKEGS_CREATE_TUTORIAL_ROOM_ACK(
    new Reader((await client.recvUntil(ID.EGS_CREATE_TUTORIAL_ROOM_ACK)).payload.data));
  check("CREATE_TUTORIAL_ROOM iOK, 1 slot, room uid",
    ctAck.m_iOK === 0 && ctAck.m_vecSlot.length === 1 && ctAck.m_RoomInfo.m_RoomUID !== 0n,
    `iOK=${ctAck.m_iOK} slots=${ctAck.m_vecSlot.length} room=${ctAck.m_RoomInfo.m_RoomUID}`);
  log({ dir: "<<", kind: "raw", text: `room=${ctAck.m_RoomInfo.m_RoomUID} state=${ctAck.m_RoomInfo.m_RoomState}` });

  // --- rank push (MUST-reply; struct payload) ---
  client.sendEvent(ID.EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ, payloadOf((w) =>
    writeKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ(w, defaultKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ())));
  await client.recvUntil(ID.EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK);
  check("MY_USER_UNIT_INFO ACK", true);

  // --- difficulty (raw int payload; ACK + room NOT) ---
  client.sendEvent(ID.EGS_CHANGE_DUNGEON_DIFFICULTY_REQ, payloadOf((w) => w.i32(0)));
  await client.recvUntil(ID.EGS_CHANGE_DUNGEON_DIFFICULTY_ACK);
  await client.recvUntil(ID.EGS_CHANGE_DUNGEON_DIFFICULTY_NOT);
  check("CHANGE_DIFFICULTY ACK+NOT", true);

  // --- ready (WAIT gate) ---
  client.sendEvent(ID.EGS_CHANGE_READY_REQ, payloadOf((w) =>
    writeKEGS_CHANGE_READY_REQ(w, { m_bReady: true })));
  await client.recvUntil(ID.EGS_CHANGE_READY_ACK);
  await client.recvUntil(ID.EGS_CHANGE_READY_NOT);
  check("CHANGE_READY ACK+NOT", true);

  // --- game start (host + all ready) ---
  client.sendEvent(ID.EGS_STATE_CHANGE_GAME_START_REQ, payloadOf((w) =>
    writeKEGS_STATE_CHANGE_GAME_START_REQ(w, { m_sWorldID: 63, m_iDungeonID: 30040 })));
  await client.recvUntil(ID.EGS_STATE_CHANGE_GAME_START_ACK);
  const gsNot = readKEGS_STATE_CHANGE_GAME_START_NOT(
    new Reader((await client.recvUntil(ID.EGS_STATE_CHANGE_GAME_START_NOT)).payload.data));
  check("GAME_START_NOT: GT_DUNGEON + 1 slot",
    gsNot.m_iGameType === 2 && gsNot.m_vecSlot.length === 1,
    `gameType=${gsNot.m_iGameType} slots=${gsNot.m_vecSlot.length}`);

  // --- loading 100% → GAME_LOADING_NOT + ALL_UNIT_OK_NOT + PLAY_START_NOT ---
  client.sendEvent(ID.EGS_GAME_LOADING_REQ, payloadOf((w) =>
    writeKEGS_GAME_LOADING_REQ(w, { m_iLoadingProgress: 100, m_iUnitLevel: 1 })));
  await client.recvUntil(ID.EGS_GAME_LOADING_ACK);
  const psNot = readKEGS_PLAY_START_NOT(
    new Reader((await client.recvUntil(ID.EGS_PLAY_START_NOT)).payload.data));
  check("PLAY_START_NOT dungeon=30040", psNot.m_iDungeonID === 30040,
    `dungeon=${psNot.m_iDungeonID}`);

  // --- placeholder damage ride (server must stay silent) ---
  client.sendEvent(ID.EGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT, payloadOf((w) =>
    writeKEGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT(w, defaultKEGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT())));

  // --- NPC create/die + user die + get item (MUST-reply coverage) ---
  const npcReq = defaultKNPCUnitReq();
  npcReq.m_NPCID = 40001;
  npcReq.m_Level = 1;
  npcReq.m_bActive = true;
  client.sendEvent(ID.EGS_NPC_UNIT_CREATE_REQ, payloadOf((w) =>
    writeKEGS_NPC_UNIT_CREATE_REQ(w, { m_vecNPCUnitReq: [npcReq] })));
  await client.recvUntil(ID.EGS_NPC_UNIT_CREATE_ACK);
  const npcNot = readKEGS_NPC_UNIT_CREATE_NOT(
    new Reader((await client.recvUntil(ID.EGS_NPC_UNIT_CREATE_NOT)).payload.data));
  const npcUid = npcNot.m_vecNPCUnitAck[0]?.m_kNPCUnitReq.m_UID ?? 0;
  check("NPC_CREATE NOT assigns uid", npcNot.m_vecNPCUnitAck.length === 1 && npcUid > 0,
    `uid=${npcUid} n=${npcNot.m_vecNPCUnitAck.length}`);

  const dieReq = defaultKEGS_NPC_UNIT_DIE_REQ();
  dieReq.m_nDieNPCUID = npcUid;
  client.sendEvent(ID.EGS_NPC_UNIT_DIE_REQ, payloadOf((w) =>
    writeKEGS_NPC_UNIT_DIE_REQ(w, dieReq)));
  await client.recvUntil(ID.EGS_NPC_UNIT_DIE_ACK);
  await client.recvUntil(ID.EGS_NPC_UNIT_DIE_NOT);
  check("NPC_DIE ACK+NOT", true);

  client.sendEvent(ID.EGS_USER_UNIT_DIE_REQ, payloadOf((w) =>
    writeKEGS_USER_UNIT_DIE_REQ(w, defaultKEGS_USER_UNIT_DIE_REQ())));
  await client.recvUntil(ID.EGS_USER_UNIT_DIE_ACK);
  await client.recvUntil(ID.EGS_USER_UNIT_DIE_NOT);
  check("USER_DIE ACK+NOT", true);

  client.sendEvent(ID.EGS_GET_ITEM_REQ, payloadOf((w) =>
    writeKEGS_GET_ITEM_REQ(w, defaultKEGS_GET_ITEM_REQ())));
  await client.recvUntil(ID.EGS_GET_ITEM_ACK);
  check("GET_ITEM ACK", true);

  // --- stage helpers ---
  const stageLoad = async (stage: number): Promise<void> => {
    client.sendEvent(ID.EGS_DUNGEON_STAGE_LOAD_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_STAGE_LOAD_REQ(w, { m_iStageID: stage, m_sPartyFever: 0 })));
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_ACK);
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_NOT);
    client.sendEvent(ID.EGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ(w, { m_bIsSecretStage: false })));
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_COMPLETE_ACK);
    // LOAD_COMPLETE_NOT then STAGE_START_NOT
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_START_NOT);
    check(`stage ${stage} load → STAGE_START`, true);
  };

  const subOpenLoadStart = async (sub: number): Promise<void> => {
    client.sendEvent(ID.EGS_DUNGEON_SUB_STAGE_OPEN_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_SUB_STAGE_OPEN_REQ(w, { m_iSubStageID: sub })));
    await client.recvUntil(ID.EGS_DUNGEON_SUB_STAGE_OPEN_ACK);
    await client.recvUntil(ID.EGS_DUNGEON_SUB_STAGE_OPEN_NOT);
    client.sendEvent(ID.EGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_REQ(w, { m_iSubStageID: sub })));
    await client.recvUntil(ID.EGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_ACK);
    const startNot = await client.recvUntil(ID.EGS_DUNGEON_SUB_STAGE_START_NOT);
    const startPayload = startNot.payload.data;
    check(`sub${sub} open/load/start`, true);
    void startPayload;
  };

  const subClear = async (label: string): Promise<{ ct: number; stage: number; sub: number }> => {
    client.sendEvent(ID.EGS_DUNGEON_SUB_STAGE_CLEAR_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_SUB_STAGE_CLEAR_REQ(w, { m_iClearConditionIndex: 0 })));
    const clr = readKEGS_DUNGEON_SUB_STAGE_CLEAR_ACK(
      new Reader((await client.recvUntil(ID.EGS_DUNGEON_SUB_STAGE_CLEAR_ACK)).payload.data));
    check(`${label} clear iOK`, clr.m_iOK === 0, `iOK=${clr.m_iOK}`);
    log({ dir: "<<", kind: "raw", text: `${label}: clearType=${clr.m_iClearType} next=(${clr.m_iStageIndex},${clr.m_iSubStageIndex})` });
    return { ct: clr.m_iClearType, stage: clr.m_iStageIndex, sub: clr.m_iSubStageIndex };
  };

  // --- progression table (30040): S0SUB0→(0,1); S0SUB1→(1,0); S1SUB0→CT_GAME ---
  await stageLoad(0);
  await subOpenLoadStart(0);
  let nx = await subClear("stage0 sub0");
  check("sub0 → CT_SUB next=(0,1)", nx.ct === 0 && nx.stage === 0 && nx.sub === 1,
    `ct=${nx.ct} next=(${nx.stage},${nx.sub})`);

  await subOpenLoadStart(1);
  nx = await subClear("stage0 sub1");
  check("sub1 → CT_STAGE next=(1,0)", nx.ct === 1 && nx.stage === 1 && nx.sub === 0,
    `ct=${nx.ct} next=(${nx.stage},${nx.sub})`);

  await stageLoad(1);
  await subOpenLoadStart(0);
  nx = await subClear("stage1 sub0");
  check("stage1 sub0 → CT_GAME", nx.ct === 3, `ct=${nx.ct}`);

  // --- kill-all + end game ---
  client.sendEvent(ID.EGS_DUNGEON_KILLALLNPC_CHECK_REQ);
  const ka = readKEGS_DUNGEON_KILLALLNPC_CHECK_ACK(
    new Reader((await client.recvUntil(ID.EGS_DUNGEON_KILLALLNPC_CHECK_ACK)).payload.data));
  check("KILLALLNPC bResult==true", ka.m_bResult === true, `bResult=${ka.m_bResult}`);

  client.sendEvent(ID.EGS_END_GAME_REQ, payloadOf((w) =>
    writeKEGS_END_GAME_REQ(w, { m_iWinTeam: 0 })));
  await client.recvUntil(ID.EGS_END_GAME_ACK);
  await client.recvUntil(ID.EGS_END_GAME_NOT);
  const resNot = readKEGS_END_GAME_DUNGEON_RESULT_DATA_NOT(
    new Reader((await client.recvUntil(ID.EGS_END_GAME_DUNGEON_RESULT_DATA_NOT)).payload.data));
  check("RESULT_DATA dungeon=30040, 1 unit",
    resNot.m_iDungeonID === 30040 && resNot.m_vecDungeonUnitInfo.length === 1,
    `dungeon=${resNot.m_iDungeonID} units=${resNot.m_vecDungeonUnitInfo.length}`);

  // --- result state machine: RESULT → SUCCESS (room back to WAIT) ---
  client.sendEvent(ID.EGS_STATE_CHANGE_RESULT_REQ, payloadOf((w) =>
    writeKEGS_STATE_CHANGE_RESULT_REQ(w, { m_Dummy: 0 })));
  await client.recvUntil(ID.EGS_STATE_CHANGE_RESULT_ACK);
  const stRes = readKEGS_STATE_CHANGE_RESULT_NOT(
    new Reader((await client.recvUntil(ID.EGS_STATE_CHANGE_RESULT_NOT)).payload.data));
  check("RESULT_NOT room state=RESULT", stRes.m_cRoomState === 7, `state=${stRes.m_cRoomState}`);

  client.sendEvent(ID.EGS_RESULT_SUCCESS_REQ, payloadOf((w) =>
    writeKEGS_RESULT_SUCCESS_REQ(w, defaultKEGS_RESULT_SUCCESS_REQ())));
  await client.recvUntil(ID.EGS_RESULT_SUCCESS_ACK);
  check("RESULT_SUCCESS ACK (room → WAIT)", true);

  // --- leave → back to field → re-create proves room reuse → leave ---
  client.sendEvent(ID.EGS_LEAVE_ROOM_REQ, payloadOf((w) =>
    writeKEGS_LEAVE_ROOM_REQ(w, defaultKEGS_LEAVE_ROOM_REQ())));
  await client.recvUntil(ID.EGS_LEAVE_ROOM_ACK);
  check("LEAVE_ROOM ACK", true);

  client.sendEvent(ID.EGS_STATE_CHANGE_FIELD_REQ, payloadOf((w) =>
    writeKEGS_STATE_CHANGE_FIELD_REQ(w, { m_iMapID: 1, m_bUseWarpItem: false })));
  await client.recvUntil(ID.EGS_STATE_CHANGE_FIELD_ACK);
  client.sendEvent(ID.EGS_FIELD_LOADING_COMPLETE_REQ, {
    data: new Uint8Array(15),
    compressed: false,
  });
  await client.recvUntil(ID.EGS_FIELD_LOADING_COMPLETE_ACK);
  check("back to field after LEAVE", true);

  const roomReq2 = defaultKEGS_CREATE_TUTORIAL_ROOM_REQ();
  roomReq2.m_RoomInfo.m_iDungeonID = 30040;
  client.sendEvent(ID.EGS_CREATE_TUTORIAL_ROOM_REQ, payloadOf((w) =>
    writeKEGS_CREATE_TUTORIAL_ROOM_REQ(w, roomReq2)));
  const ct2 = readKEGS_CREATE_TUTORIAL_ROOM_ACK(
    new Reader((await client.recvUntil(ID.EGS_CREATE_TUTORIAL_ROOM_ACK)).payload.data));
  check("re-create after run iOK==0 (room reuse)", ct2.m_iOK === 0, `iOK=${ct2.m_iOK}`);
  client.sendEvent(ID.EGS_LEAVE_ROOM_REQ, payloadOf((w) =>
    writeKEGS_LEAVE_ROOM_REQ(w, defaultKEGS_LEAVE_ROOM_REQ())));
  await client.recvUntil(ID.EGS_LEAVE_ROOM_ACK);

  clearTimeout(guard);
  closeTransport();

  if (failures) {
    console.log(`\n[C2/C3 e2e] ${failures} check(s) FAILED`);
    process.exit(1);
  }
  console.log("\n[C2/C3 e2e] all checks passed — field entry + solo 30040 clear");
}

main().catch((e) => {
  console.error("[C2 e2e] error:", e instanceof Error ? e.stack : e);
  process.exit(1);
});
