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
// stage0 {sub0 → sub1} → stage1 {sub0} → KILLALLNPC → END_GAME →
// play-report → RESULT_DATA → UPDATE_UNIT_INFO → RESULT →
// LEAVE_ROOM → back to field → room re-create (reuse) → LEAVE
import { createConnection, Socket } from "node:net";
import { GameClient, LogLine } from "./proto/client.js";
import { ID } from "./proto/ids.js";
import { Reader, Writer } from "./proto/serializer.js";
import { runEntryChain } from "./proto/entry.js";
import {
  defaultKEGS_CREATE_TUTORIAL_ROOM_REQ,
  defaultKEGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT,
  defaultKEGS_GET_ITEM_REQ,
  defaultKEGS_LEAVE_ROOM_REQ,
  defaultKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ,
  defaultKEGS_NPC_UNIT_DIE_REQ,
  defaultKEGS_RESURRECT_TO_CONTINUE_DUNGEON_REQ,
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
  readKEGS_DUNGEON_STAGE_LOAD_NOT,
  readKEGS_NPC_UNIT_CREATE_NOT,
  readKEGS_PLAY_START_NOT,
  readKEGS_SELECT_SERVER_SET_ACK,
  readKEGS_SELECT_UNIT_ACK,
  readKEGS_STATE_CHANGE_FIELD_ACK,
  readKEGS_STATE_CHANGE_GAME_START_NOT,
  readKEGS_STATE_CHANGE_RESULT_NOT,
  readKEGS_STATE_CHANGE_SERVER_SELECT_ACK,
  readKEGS_UPDATE_UNIT_INFO_NOT,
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
  writeKEGS_RESURRECT_TO_CONTINUE_DUNGEON_REQ,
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
const VERSION = "V4.0313.7"; // wire truth: Config_HK_SERVICE.lua (A1)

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

  // C2 field-entry chain (shared with e2e_p5 + the browser)
  const account = process.env.E2E_ID ?? "webuser1";
  await runEntryChain(client, {
    id: account,
    pw: process.env.E2E_PW ?? "webpass1",
    nick: process.env.E2E_NICK ?? "WebVillager",
    check,
    info: (line) => console.log(`    ${line}`),
    dumpMyUnit: !!process.env.DUMP,
  });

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

  // resurrect (Tier D): clears die-state so settlement exercises the
  // ALIVE path (real ranks + clear bonus); the die->RT_F path is
  // covered by testclient (which never resurrects).
  client.sendEvent(ID.EGS_RESURRECT_TO_CONTINUE_DUNGEON_REQ, payloadOf((w) =>
    writeKEGS_RESURRECT_TO_CONTINUE_DUNGEON_REQ(w,
      defaultKEGS_RESURRECT_TO_CONTINUE_DUNGEON_REQ())));
  await client.recvUntil(ID.EGS_RESURRECT_TO_CONTINUE_DUNGEON_ACK);
  check("RESURRECT ACK (die-state cleared)", true);

  client.sendEvent(ID.EGS_GET_ITEM_REQ, payloadOf((w) =>
    writeKEGS_GET_ITEM_REQ(w, defaultKEGS_GET_ITEM_REQ())));
  await client.recvUntil(ID.EGS_GET_ITEM_ACK);
  check("GET_ITEM ACK", true);

  // --- stage helpers ---
  // Phase 4c: STAGE_LOAD_NOT carries the dungeon script's NPC_GROUP list
  // (deviation #1 closed) -- return the uids for the KILLALLNPC checks.
  const stageLoad = async (stage: number): Promise<number[]> => {
    client.sendEvent(ID.EGS_DUNGEON_STAGE_LOAD_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_STAGE_LOAD_REQ(w, { m_iStageID: stage, m_sPartyFever: 0 })));
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_ACK);
    const stNot = await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_NOT);
    const stLoad = readKEGS_DUNGEON_STAGE_LOAD_NOT(new Reader(stNot.payload.data));
    const uids: number[] = [];
    for (const [, list] of stLoad.m_mapNPCData)
      for (const n of list.m_NPCList) uids.push(n.m_UID);
    check(`stage ${stage} STAGE_LOAD NPC list`, uids.length > 0,
      `stage=${stLoad.m_iStageID} n=${uids.length}`);
    client.sendEvent(ID.EGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ(w, { m_bIsSecretStage: false })));
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_COMPLETE_ACK);
    // LOAD_COMPLETE_NOT then STAGE_START_NOT
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_START_NOT);
    check(`stage ${stage} load → STAGE_START`, true);
    return uids;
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
  const stage0Npcs = await stageLoad(0);
  check("stage0 script list >= 5 (7 entries, box rolled by RATE)",
    stage0Npcs.length >= 5, `n=${stage0Npcs.length}`);
  await subOpenLoadStart(0);
  let nx = await subClear("stage0 sub0");
  check("sub0 → CT_SUB next=(0,1)", nx.ct === 0 && nx.stage === 0 && nx.sub === 1,
    `ct=${nx.ct} next=(${nx.stage},${nx.sub})`);

  await subOpenLoadStart(1);
  nx = await subClear("stage0 sub1");
  check("sub1 → CT_STAGE next=(1,0)", nx.ct === 1 && nx.stage === 1 && nx.sub === 0,
    `ct=${nx.ct} next=(${nx.stage},${nx.sub})`);

  const stage1Npcs = await stageLoad(1);
  await subOpenLoadStart(0);
  nx = await subClear("stage1 sub0");
  check("stage1 sub0 → CT_GAME", nx.ct === 3, `ct=${nx.ct}`);

  // --- Phase 4c: KILLALLNPC real validation ---
  // negative first (stage1 NPCs alive -> false, no NOT), then kill the
  // whole script list (count-agnostic), then true + the id-only NOT.
  client.sendEvent(ID.EGS_DUNGEON_KILLALLNPC_CHECK_REQ);
  const kaNeg = readKEGS_DUNGEON_KILLALLNPC_CHECK_ACK(
    new Reader((await client.recvUntil(ID.EGS_DUNGEON_KILLALLNPC_CHECK_ACK)).payload.data));
  check("KILLALLNPC false while NPCs alive", kaNeg.m_bResult === false,
    `bResult=${kaNeg.m_bResult}`);

  for (const uid of stage1Npcs) {
    const dieReq = defaultKEGS_NPC_UNIT_DIE_REQ();
    dieReq.m_nDieNPCUID = uid;
    client.sendEvent(ID.EGS_NPC_UNIT_DIE_REQ, payloadOf((w) =>
      writeKEGS_NPC_UNIT_DIE_REQ(w, dieReq)));
    await client.recvUntil(ID.EGS_NPC_UNIT_DIE_ACK);
    await client.recvUntil(ID.EGS_NPC_UNIT_DIE_NOT);
  }
  check("stage1 NPC list killed", true, `n=${stage1Npcs.length}`);

  client.sendEvent(ID.EGS_DUNGEON_KILLALLNPC_CHECK_REQ);
  const ka = readKEGS_DUNGEON_KILLALLNPC_CHECK_ACK(
    new Reader((await client.recvUntil(ID.EGS_DUNGEON_KILLALLNPC_CHECK_ACK)).payload.data));
  check("KILLALLNPC bResult==true", ka.m_bResult === true, `bResult=${ka.m_bResult}`);
  // id-only broadcast (original GSUserSecurity SendID): empty payload, so
  // assert by event id only.
  await client.recvUntil(ID.EGS_DUNGEON_KILLALLNPC_CHECK_NOT);
  check("KILLALLNPC_CHECK_NOT broadcast", true);

  client.sendEvent(ID.EGS_END_GAME_REQ, payloadOf((w) =>
    writeKEGS_END_GAME_REQ(w, { m_iWinTeam: 0 })));
  await client.recvUntil(ID.EGS_END_GAME_ACK);
  await client.recvUntil(ID.EGS_END_GAME_NOT);

  // Phase 4b: from END_GAME_NOT the original client pushes its play
  // report (X2StateDungeonGame.cpp:2607); RESULT_DATA waits for it.
  const report = defaultKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ();
  report.m_kMyPlayResult.m_TotalScore = 100;
  report.m_kMyPlayResult.m_ComboScore = 100;
  report.m_kMyPlayResult.m_TechScore = 1000;
  report.m_kMyPlayResult.m_iUsingKindOfSkill = 8;
  report.m_kMyPlayResult.m_iTotalAttackedDamage = 100;
  client.sendEvent(ID.EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ, payloadOf((w) =>
    writeKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ(w, report)));
  await client.recvUntil(ID.EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK);
  check("play-report ACK (settlement gate)", true);

  const resNot = readKEGS_END_GAME_DUNGEON_RESULT_DATA_NOT(
    new Reader((await client.recvUntil(ID.EGS_END_GAME_DUNGEON_RESULT_DATA_NOT)).payload.data));
  check("RESULT_DATA dungeon=30040, 1 unit",
    resNot.m_iDungeonID === 30040 && resNot.m_vecDungeonUnitInfo.length === 1,
    `dungeon=${resNot.m_iDungeonID} units=${resNot.m_vecDungeonUnitInfo.length}`);
  if (resNot.m_vecDungeonUnitInfo.length === 1) {
    const u = resNot.m_vecDungeonUnitInfo[0];
    check("RESULT scores echo the report",
      u.m_nTotalScore === 100 && u.m_nComboScore === 100 &&
      u.m_nTechnicalScore === 1000,
      `total=${u.m_nTotalScore} combo=${u.m_nComboScore} tech=${u.m_nTechnicalScore}`);
    check("RESULT kill>=1, alive, MVP (solo=full room)",
      u.m_nKillNPCNum >= 1 && u.m_bIsDie === false && u.m_bIsMVP === true,
      `kill=${u.m_nKillNPCNum} die=${u.m_bIsDie} mvp=${u.m_bIsMVP}`);
    check("RESULT ranks computed (combo C=4 w/ weight 13, total >= B)",
      // weight = 1 (dynamic mushroom) + 12 active stage1 script NPCs
      // (boss+6 active) = 13: combo 100/13 -> C (RT_C=4), total still >= 5
      u.m_cComboRank === 4 && u.m_cTotalRank >= 5,
      `combo=${u.m_cComboRank} total=${u.m_cTotalRank}`);
    check("RESULT EXP: base=9 (NpcExp lv1) + bonuses > 0",
      u.m_nEXP === 9 &&
      u.m_nClearBonusEXP + u.m_nRankBonusEXP + u.m_nMvpBonusEXP > 0,
      `base=${u.m_nEXP} clear=${u.m_nClearBonusEXP} rank=${u.m_nRankBonusEXP} mvp=${u.m_nMvpBonusEXP}`);
    check("RESULT mapHaveExpInDungeon true",
      resNot.m_mapHaveExpInDungeon.some(([, v]) => v === true),
      JSON.stringify(resNot.m_mapHaveExpInDungeon.map(([k, v]) => [String(k), v])));
  }

  // per-user unit update follows RESULT_DATA (DungeonRoom.cpp:1767+);
  // Phase 23: a level-up at settlement inserts a gameEnd=false refresh
  // (GSUserFunction:8363) first -- skip to the result's own update.
  let upNot;
  for (;;) {
    upNot = readKEGS_UPDATE_UNIT_INFO_NOT(
      new Reader((await client.recvUntil(ID.EGS_UPDATE_UNIT_INFO_NOT)).payload.data));
    if (upNot.m_bGameEnd) break;
  }
  check("UPDATE_UNIT_INFO after RESULT (gameEnd, exp applied)",
    upNot.m_bGameEnd === true && upNot.m_kUnitInfo.m_iEXP > 0,
    `gameEnd=${upNot.m_bGameEnd} exp=${upNot.m_kUnitInfo.m_iEXP}`);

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

  // A1 stub-ACK surface (wire8.h): REQs we do not implement get
  // success-empty ACKs so the exe client's AddServerPacket waits resolve.
  client.sendEvent(ID.EGS_NEW_QUEST_REQ);          // Tier A: ACK == KPacketOK
  const stubA = new Reader(
    (await client.recvUntil(ID.EGS_NEW_QUEST_ACK)).payload.data).i32();
  check("stub ACK EGS_NEW_QUEST (KPacketOK) iOK==0", stubA === 0,
    `iOK=${stubA}`);
  client.sendEvent(ID.EGS_CHANGE_MAP_REQ, payloadOf((w) => w.i32(0)));
  const stubB = new Reader(
    (await client.recvUntil(ID.EGS_CHANGE_MAP_ACK)).payload.data).i32();
  check("stub ACK EGS_CHANGE_MAP (Tier B layout) iOK==0", stubB === 0,
    `iOK=${stubB}`);
  // Tier C: KQuestAck shape = [iOK][iQuestID][empty containers...]
  client.sendEvent(ID.EGS_TALK_WITH_NPC_REQ, payloadOf((w) => w.i32(9001)));
  const talkR = new Reader(
    (await client.recvUntil(ID.EGS_TALK_WITH_NPC_ACK)).payload.data);
  const talkOK = talkR.i32(), talkQ = talkR.i32();
  check("stub ACK EGS_TALK_WITH_NPC (Tier C KQuestAck) iOK==0, questID==0",
    talkOK === 0 && talkQ === 0, `iOK=${talkOK} quest=${talkQ}`);
  // chat relay: CPT_TOTAL in field -> CHAT_NOT echo + CHAT_ACK
  client.sendEvent(ID.EGS_CHAT_REQ, payloadOf((w) => {
    w.i8(0); w.i8(0); w.i64(0n); w.wstr(""); w.wstr("e2e-hello");
  }));
  const chatR = new Reader(
    (await client.recvUntil(ID.EGS_CHAT_NOT)).payload.data);
  chatR.i8(); chatR.i64(); chatR.wstr(); chatR.wstr(); chatR.i64(); chatR.i8();
  const chatMsg = chatR.wstr();
  check("chat relay EGS_CHAT_NOT msg==e2e-hello", chatMsg === "e2e-hello",
    `msg=${chatMsg}`);
  await client.recvUntil(ID.EGS_CHAT_ACK);
  check("chat EGS_CHAT_ACK (KPacketOK) arrives", true);
  // Tier D: dungeon death / shop stubs
  client.sendEvent(ID.EGS_CHECK_SUM_REQ);
  const sumOK = new Reader(
    (await client.recvUntil(ID.EGS_CHECK_SUM_ACK)).payload.data).i32();
  check("stub ACK EGS_CHECK_SUM (Tier D) iOK==0", sumOK === 0, `iOK=${sumOK}`);
  // Phase 9: the real PrepareBuy handler parses the request -- an empty
  // item map is a valid no-op buy (total0 -> iOK0, no inserted slots).
  client.sendEvent(ID.EGS_BUY_ED_ITEM_REQ, payloadOf((w) => {
    w.bool(false); w.i16(0); w.i32(0);   // debug, period, empty map
  }));
  const buyR = new Reader(
    (await client.recvUntil(ID.EGS_BUY_ED_ITEM_ACK)).payload.data);
  const buyOK = buyR.i32(); buyR.i32(); buyR.i32();
  const buyVec = buyR.i32();
  check("ACK EGS_BUY_ED_ITEM (empty map) iOK==0, empty vec",
    buyOK === 0 && buyVec === 0, `iOK=${buyOK} vec=${buyVec}`);
  // Phase 13: the real ENCHANT handler parses the request -- uid 0 has
  // no inventory row -> ERR_ENCHANT_ITEM_03 (369), empty slot vec.
  client.sendEvent(ID.EGS_ENCHANT_ITEM_REQ, payloadOf((w) => {
    w.i64(0);       // m_iItemUID (no such row)
    w.bool(false);  // m_bIsRareEnchantStone
    w.bool(false);  // m_bIsNewEnchant
    w.bool(false);  // m_bIsSupportMaterial
    w.bool(false);  // m_bIsEnchantPlus
    w.bool(false);  // m_bIsDestroyGuard
    w.bool(false);  // m_bDebug
  }));
  const enchR = new Reader(
    (await client.recvUntil(ID.EGS_ENCHANT_ITEM_ACK)).payload.data);
  const enchOK = enchR.i32(); const enchED = enchR.i32();
  const enchRes = enchR.i32(); enchR.i64(); enchR.i32();
  const enchVec = enchR.i32();
  check("ACK EGS_ENCHANT_ITEM uid0 -> iOK==369, empty vec",
    enchOK === 369 && enchED >= 0 && enchRes === 0 && enchVec === 0,
    `iOK=${enchOK} ed=${enchED} res=${enchRes} vec=${enchVec}`);
  // Phase 13: DELETE / REPAIR wire round-trip (missing uid -> 97 / 100)
  client.sendEvent(ID.EGS_DELETE_ITEM_REQ, payloadOf((w) => {
    w.i64(0);   // m_iItemUID (no such row)
    w.i32(1);   // m_iQuantity
  }));
  const delR = new Reader(
    (await client.recvUntil(ID.EGS_DELETE_ITEM_ACK)).payload.data);
  const delOK = delR.i32();   // iOK first; the info vec stays unread
  check("ACK EGS_DELETE_ITEM uid0 -> iOK==97",
    delOK === 97, `iOK=${delOK}`);
  client.sendEvent(ID.EGS_REPAIR_ITEM_REQ, payloadOf((w) => {
    w.i32(0);   // empty uid vector
    // m_iItemUID is decl-only: the exe serializer never writes it
  }));
  const repR = new Reader(
    (await client.recvUntil(ID.EGS_REPAIR_ITEM_ACK)).payload.data);
  const repOK = repR.i32(); repR.i32(); repR.i32();
  const repVec = repR.i32();
  check("ACK EGS_REPAIR_ITEM empty list -> iOK==0, empty vec",
    repOK === 0 && repVec === 0, `iOK=${repOK} vec=${repVec}`);
  // Phase 14: the real handlers parse the requests -- uid 0 has no
  // inventory row, so each gate replies with its NetError_def_TW.h
  // ordinal (SEAL 579 / IDENTIFY 468 / EVALUATE 1266 / RESTORE 380 /
  // RESTORE_EVAL 1266 / SOCKET_EXPAND 1384 / USE_ITEM 501).
  client.sendEvent(ID.EGS_SEAL_ITEM_REQ, payloadOf((w) => {
    w.i64(0);   // m_iDestItemUID (no such row)
    w.i64(0);   // m_iSealItemUID
  }));
  const sealOK = new Reader(
    (await client.recvUntil(ID.EGS_SEAL_ITEM_ACK)).payload.data).i32();
  check("ACK EGS_SEAL_ITEM uid0 -> iOK==579",
    sealOK === 579, `iOK=${sealOK}`);
  client.sendEvent(ID.EGS_UNSEAL_ITEM_REQ, payloadOf((w) => {
    w.i64(0);   // m_iDestItemUID
  }));
  const unsealOK = new Reader(
    (await client.recvUntil(ID.EGS_UNSEAL_ITEM_ACK)).payload.data).i32();
  check("ACK EGS_UNSEAL_ITEM uid0 -> iOK==579",
    unsealOK === 579, `iOK=${unsealOK}`);
  client.sendEvent(ID.EGS_IDENTIFY_ITEM_REQ, payloadOf((w) => {
    w.i64(0);   // m_iItemUID
    w.i32(1);   // m_iQuantity
  }));
  const identOK = new Reader(
    (await client.recvUntil(ID.EGS_IDENTIFY_ITEM_ACK)).payload.data).i32();
  check("ACK EGS_IDENTIFY_ITEM uid0 -> iOK==468",
    identOK === 468, `iOK=${identOK}`);
  client.sendEvent(ID.EGS_ITEM_EVALUATE_REQ, payloadOf((w) => {
    w.i64(0);   // m_iItemUID
  }));
  const evalR = new Reader(
    (await client.recvUntil(ID.EGS_ITEM_EVALUATE_ACK)).payload.data);
  const evalOK = evalR.i32(); const evalED = evalR.i32();
  check("ACK EGS_ITEM_EVALUATE uid0 -> iOK==1266",
    evalOK === 1266 && evalED >= 0, `iOK=${evalOK} ed=${evalED}`);
  client.sendEvent(ID.EGS_RESTORE_ITEM_REQ, payloadOf((w) => {
    w.i64(0);   // m_iItemUID
  }));
  const resOK = new Reader(
    (await client.recvUntil(ID.EGS_RESTORE_ITEM_ACK)).payload.data).i32();
  check("ACK EGS_RESTORE_ITEM uid0 -> iOK==380",
    resOK === 380, `iOK=${resOK}`);
  client.sendEvent(ID.EGS_RESTORE_ITEM_EVALUATE_REQ, payloadOf((w) => {
    w.i64(0);   // m_iSupportItemUID
    w.i64(0);   // m_iTargetItemUID
  }));
  const resEvOK = new Reader(
    (await client.recvUntil(ID.EGS_RESTORE_ITEM_EVALUATE_ACK)).payload.data
  ).i32();
  check("ACK EGS_RESTORE_ITEM_EVALUATE uid0 -> iOK==1266",
    resEvOK === 1266, `iOK=${resEvOK}`);
  client.sendEvent(ID.EGS_SOCKET_EXPAND_ITEM_REQ, payloadOf((w) => {
    w.i64(0);   // m_iMaterialItemUID
    w.i64(0);   // m_iTargetItemUID (checked first -> FIELD_BOSS_08)
  }));
  const expOK = new Reader(
    (await client.recvUntil(ID.EGS_SOCKET_EXPAND_ITEM_ACK)).payload.data
  ).i32();
  check("ACK EGS_SOCKET_EXPAND_ITEM uid0 -> iOK==1384",
    expOK === 1384, `iOK=${expOK}`);
  client.sendEvent(ID.EGS_USE_ITEM_IN_INVENTORY_REQ, payloadOf((w) => {
    w.i64(0);   // m_iItemUID
    w.i64(7);   // m_iTempCode (echoed back)
  }));
  const useR = new Reader(
    (await client.recvUntil(ID.EGS_USE_ITEM_IN_INVENTORY_ACK)).payload.data);
  const useOK = useR.i32(); useR.i32(); useR.i32(); useR.i32(); useR.i32();
  const useTemp = useR.i64();
  check("ACK EGS_USE_ITEM_IN_INVENTORY uid0 -> iOK==501, temp echo 7",
    useOK === 501 && useTemp === 7n, `iOK=${useOK} temp=${useTemp}`);
  client.sendEvent(ID.EGS_ACCEPT_FRIEND_REQ);
  const frR = new Reader(
    (await client.recvUntil(ID.EGS_ACCEPT_FRIEND_ACK)).payload.data);
  const frOK = frR.i32(); const frUID = frR.i64();
  check("stub ACK EGS_ACCEPT_FRIEND (Tier E) iOK==0, uid==0",
    frOK === 0 && frUID === 0n, `iOK=${frOK} uid=${frUID}`);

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
