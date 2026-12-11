// Browser shell (C3) — drives the shared protocol core through the ws
// bridge: full field-entry chain (C2) then a solo dungeon run 30040 (C3),
// rendering canvas placeholders: village → room lobby → dungeon HUD →
// result → back to village. Real scene assets arrive in C5.
import { GameClient, LogLine } from "./proto/client.js";
import { ID } from "./proto/ids.js";
import { Reader, Writer } from "./proto/serializer.js";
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

const logEl = document.getElementById("log")!;
const statusEl = document.getElementById("status")!;
const btnRun = document.getElementById("btnRun") as HTMLButtonElement;
const btnClear = document.getElementById("btnClear") as HTMLButtonElement;
const btnDungeon = document.getElementById("btnDungeon") as HTMLButtonElement;
const canvas = document.getElementById("scene") as HTMLCanvasElement;
const g = canvas.getContext("2d")!;

interface Session {
  ws: WebSocket;
  client: GameClient;
  nick: string;
}
let session: Session | null = null;

function append(cls: string, text: string): void {
  const line = document.createElement("div");
  line.className = cls;
  line.textContent = text;
  logEl.appendChild(line);
  logEl.scrollTop = logEl.scrollHeight;
}

function setStatus(text: string, cls = ""): void {
  statusEl.textContent = text;
  statusEl.className = cls;
}

function gameLog(line: LogLine): void {
  append(line.dir === ">>" ? "tx" : "rx", `${line.dir} ${line.text}`);
}

function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) throw new Error(`${name}${detail ? ` — ${detail}` : ""}`);
  append("sys", `✓ ${name}`);
}

function payloadOf(build: (w: Writer) => void): { data: Uint8Array; compressed: boolean } {
  const w = new Writer();
  build(w);
  return { data: w.bytes(), compressed: false };
}

btnClear.addEventListener("click", () => {
  logEl.textContent = "";
});

// ---------------------------------------------------------------------------
// canvas placeholders (C2/C3)
// ---------------------------------------------------------------------------

function showCanvas(): void {
  canvas.style.display = "block";
}

// village (C2): sky, hills, houses, unit marker
function renderVillage(nick: string): void {
  showCanvas();
  const W = canvas.width;
  const H = canvas.height;
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, "#7ec8ff");
  sky.addColorStop(1, "#cdeffd");
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#ffe680";
  g.beginPath();
  g.arc(W - 90, 60, 34, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#8fd0a0";
  g.beginPath();
  g.moveTo(0, 220);
  g.quadraticCurveTo(W * 0.25, 150, W * 0.5, 210);
  g.quadraticCurveTo(W * 0.75, 160, W, 220);
  g.lineTo(W, H);
  g.lineTo(0, H);
  g.closePath();
  g.fill();
  g.fillStyle = "#66b06f";
  g.fillRect(0, 250, W, H - 250);
  g.fillStyle = "#5aa063";
  g.fillRect(0, 300, W, H - 300);
  const house = (x: number, y: number, s: number, body: string) => {
    g.fillStyle = body;
    g.fillRect(x, y, 70 * s, 50 * s);
    g.fillStyle = "#a05a3c";
    g.beginPath();
    g.moveTo(x - 8 * s, y);
    g.lineTo(x + 35 * s, y - 30 * s);
    g.lineTo(x + 78 * s, y);
    g.closePath();
    g.fill();
    g.fillStyle = "#4a3323";
    g.fillRect(x + 26 * s, y + 22 * s, 18 * s, 28 * s);
  };
  house(70, 205, 1.1, "#e8d8b0");
  house(260, 215, 0.9, "#d9c7a3");
  house(450, 200, 1.2, "#efe0bd");
  const cx = W / 2;
  const cy = 300;
  g.fillStyle = "#2b6cb0";
  g.beginPath();
  g.arc(cx, cy - 18, 9, 0, Math.PI * 2);
  g.fill();
  g.fillRect(cx - 8, cy - 10, 16, 22);
  g.fillStyle = "#1a365d";
  g.fillRect(cx - 8, cy + 12, 6, 10);
  g.fillRect(cx + 2, cy + 12, 6, 10);
  g.font = "12px ui-monospace, monospace";
  g.fillStyle = "#123";
  g.textAlign = "center";
  g.fillText(nick, cx, cy + 36);
  g.fillStyle = "rgba(10,20,30,0.75)";
  g.fillRect(8, 8, 340, 24);
  g.fillStyle = "#ffe680";
  g.textAlign = "left";
  g.fillText("S_FIELD_MAP · village placeholder (C2)", 16, 24);
}

// room lobby (C3): room info + slot cards
function renderRoom(roomUid: bigint, dungeonId: number, state: number, nick: string): void {
  showCanvas();
  const W = canvas.width;
  const H = canvas.height;
  g.fillStyle = "#141a24";
  g.fillRect(0, 0, W, H);
  g.strokeStyle = "#2a3442";
  g.strokeRect(0.5, 0.5, W - 1, H - 1);
  g.font = "bold 15px ui-monospace, monospace";
  g.fillStyle = "#7ec8ff";
  g.textAlign = "left";
  g.fillText(`ROOM ${roomUid} · dungeon ${dungeonId} · state ${state}`, 18, 30);
  // slot card (solo)
  g.fillStyle = "#1d2735";
  g.fillRect(18, 54, 240, 92);
  g.strokeStyle = "#3d506b";
  g.strokeRect(18.5, 54.5, 240, 92);
  g.fillStyle = "#2b6cb0";
  g.beginPath();
  g.arc(52, 94, 16, 0, Math.PI * 2);
  g.fill();
  g.font = "13px ui-monospace, monospace";
  g.fillStyle = "#d7e0ea";
  g.fillText(nick, 80, 88);
  g.fillStyle = "#6fe0a0";
  g.fillText("READY", 80, 110);
  g.fillStyle = "#5c6a7c";
  g.font = "12px ui-monospace, monospace";
  g.fillText("slot 0/4 · host", 18, 170);
  g.fillStyle = "rgba(10,20,30,0.75)";
  g.fillRect(8, H - 32, 360, 24);
  g.fillStyle = "#ffe680";
  g.fillText("room lobby placeholder (C3)", 16, H - 15);
}

// dungeon run HUD (C3): terrain strip + HP bar + stage/sub labels
function renderDungeon(stage: number, sub: number, nick: string): void {
  showCanvas();
  const W = canvas.width;
  const H = canvas.height;
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, "#2c3e50");
  sky.addColorStop(1, "#4a6741");
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  // forest silhouettes
  g.fillStyle = "#22301f";
  for (let x = 20; x < W; x += 70) {
    g.beginPath();
    g.moveTo(x, 250);
    g.lineTo(x + 22, 190);
    g.lineTo(x + 44, 250);
    g.closePath();
    g.fill();
  }
  // ground
  g.fillStyle = "#3e5c3a";
  g.fillRect(0, 250, W, H - 250);
  g.fillStyle = "#334d30";
  g.fillRect(0, 300, W, H - 300);
  // player
  const cx = W / 2;
  const cy = 290;
  g.fillStyle = "#2b6cb0";
  g.beginPath();
  g.arc(cx, cy - 18, 9, 0, Math.PI * 2);
  g.fill();
  g.fillRect(cx - 8, cy - 10, 16, 22);
  // enemy placeholder
  g.fillStyle = "#b03a2e";
  g.beginPath();
  g.arc(cx + 90, cy - 14, 12, 0, Math.PI * 2);
  g.fill();
  g.fillRect(cx + 80, cy - 4, 20, 16);
  // HUD: HP bar
  g.fillStyle = "rgba(10,20,30,0.8)";
  g.fillRect(12, 12, 240, 54);
  g.fillStyle = "#3a4657";
  g.fillRect(20, 34, 220, 12);
  g.fillStyle = "#6fe0a0";
  g.fillRect(20, 34, 220, 12); // full HP placeholder
  g.font = "12px ui-monospace, monospace";
  g.fillStyle = "#d7e0ea";
  g.textAlign = "left";
  g.fillText(`${nick}  Lv.1`, 20, 28);
  g.fillStyle = "#ffcf6e";
  g.fillText(`Stage ${stage} · Sub ${sub}`, 20, 60);
  // score/combo corner
  g.fillStyle = "rgba(10,20,30,0.8)";
  g.fillRect(W - 170, 12, 158, 44);
  g.fillStyle = "#7ec8ff";
  g.fillText("combo 0   score 0", W - 160, 38);
  g.fillStyle = "rgba(10,20,30,0.75)";
  g.fillRect(8, H - 32, 330, 24);
  g.fillStyle = "#ffe680";
  g.fillText("dungeon HUD placeholder (C3)", 16, H - 15);
}

// result screen (C3)
function renderResult(dungeonId: number, win: boolean, nick: string): void {
  showCanvas();
  const W = canvas.width;
  const H = canvas.height;
  g.fillStyle = "#10141a";
  g.fillRect(0, 0, W, H);
  g.textAlign = "center";
  g.font = "bold 42px ui-monospace, monospace";
  g.fillStyle = win ? "#6fe0a0" : "#ff7a7a";
  g.fillText(win ? "CLEAR!" : "FAILED", W / 2, 120);
  g.font = "15px ui-monospace, monospace";
  g.fillStyle = "#d7e0ea";
  g.fillText(`dungeon ${dungeonId} · ${nick}`, W / 2, 160);
  g.fillStyle = "#8a97a8";
  g.fillText("result placeholder (C3) — dungeon_clear row upserted server-side", W / 2, 196);
}

// ---------------------------------------------------------------------------
// field-entry chain (C2)
// ---------------------------------------------------------------------------

async function runEntryChain(client: GameClient): Promise<string> {
  setStatus("handshaking…");
  const hs = await client.handshake();
  check("handshake", hs.serverSPI > 0 && hs.localSPI > 0,
    `serverSPI=${hs.serverSPI} localSPI=${hs.localSPI}`);

  client.heartbeat();
  setStatus("CONNECT…");
  const cack = await client.connect("20140313");
  check("CONNECT", cack.iOK === 0, `iOK=${cack.iOK}`);

  setStatus("VERIFY…");
  const vacc = await client.verify("webuser1", "webpass1");
  check("VERIFY", vacc.iOK === 0, `iOK=${vacc.iOK}`);
  append("sys", `uid=${vacc.account.userUID} id=${vacc.account.id}`);

  setStatus("SERVER_SELECT…");
  client.sendEvent(ID.EGS_STATE_CHANGE_SERVER_SELECT_REQ);
  const ss = await client.recvUntil(ID.EGS_STATE_CHANGE_SERVER_SELECT_ACK);
  check("STATE_CHANGE_SERVER_SELECT", new Reader(ss.payload.data).i32() === 0);

  setStatus("CURRENT_TIME…");
  client.sendEvent(ID.EGS_CURRENT_TIME_REQ);
  const ct = await client.recvUntil(ID.EGS_CURRENT_TIME_ACK);
  const time = readKEGS_CURRENT_TIME_ACK(new Reader(ct.payload.data));
  check("CURRENT_TIME", time.m_wstrCurrentTime.length > 0 && time.m_tCurrentTime > 0n,
    `t=${time.m_tCurrentTime}`);

  setStatus("GET_SERVER_SET_DATA…");
  client.sendEvent(ID.EGS_GET_SERVER_SET_DATA_REQ);
  const gsd = await client.recvUntil(ID.EGS_GET_SERVER_SET_DATA_ACK);
  const sets = readKEGS_GET_SERVER_SET_DATA_ACK(new Reader(gsd.payload.data));
  check("GET_SERVER_SET_DATA", sets.m_iOK === 0 && sets.m_ServerSetList.length >= 1,
    `sets=${sets.m_ServerSetList.length}`);

  setStatus("SELECT_SERVER_SET…");
  client.sendEvent(ID.EGS_SELECT_SERVER_SET_REQ, payloadOf((w) =>
    writeKEGS_SELECT_SERVER_SET_REQ(w, { m_ServerSetID: 1 })));
  const sel = await client.recvUntil(ID.EGS_SELECT_SERVER_SET_ACK);
  const selAck = readKEGS_SELECT_SERVER_SET_ACK(new Reader(sel.payload.data));
  check("SELECT_SERVER_SET", selAck.m_iOK === 0 && selAck.m_usPort > 0,
    `port=${selAck.m_usPort}`);

  setStatus("MY_UNIT…");
  client.sendEvent(ID.EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_REQ);
  const myu = await client.recvUntil(ID.EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK);
  const units = readKEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK(new Reader(myu.payload.data));
  check("MY_UNIT list", units.m_iOK === 0 && units.m_vecUnitInfo.length >= 1,
    `units=${units.m_vecUnitInfo.length}`);
  const unit = units.m_vecUnitInfo[0];
  append("sys", `unit uid=${unit.m_nUnitUID} nick=${unit.m_wstrNickName} lv=${unit.m_ucLevel}`);

  setStatus("SELECT_UNIT…");
  client.sendEvent(ID.EGS_SELECT_UNIT_REQ, payloadOf((w) =>
    writeKEGS_SELECT_UNIT_REQ(w, {
      m_iUnitUID: unit.m_nUnitUID,
      m_setCodeEventScriptID: [],
    })));
  const su = await client.recvUntil(ID.EGS_SELECT_UNIT_ACK);
  const suAck = readKEGS_SELECT_UNIT_ACK(new Reader(su.payload.data));
  check("SELECT_UNIT", suAck.m_iOK === 0, `iOK=${suAck.m_iOK}`);
  let nots = 0;
  while (nots < 5) {
    const p = await client.recvAny();
    if (!p) break;
    nots++;
    gameLog({ dir: "<<", kind: "raw", text: `NOT#${nots} id=0x${p.eventId.toString(16)}` });
  }
  check("SELECT_UNIT NOTs", nots === 5, `got=${nots}`);

  setStatus("STATE_CHANGE_FIELD…");
  client.sendEvent(ID.EGS_STATE_CHANGE_FIELD_REQ, payloadOf((w) =>
    writeKEGS_STATE_CHANGE_FIELD_REQ(w, {
      m_iMapID: 1,
      m_bUseWarpItem: false,
    })));
  const fc = await client.recvUntil(ID.EGS_STATE_CHANGE_FIELD_ACK);
  const fcAck = readKEGS_STATE_CHANGE_FIELD_ACK(new Reader(fc.payload.data));
  check("STATE_CHANGE_FIELD", fcAck.m_iOK === 0, `iOK=${fcAck.m_iOK}`);

  setStatus("FIELD_LOADING_COMPLETE…");
  client.sendEvent(ID.EGS_FIELD_LOADING_COMPLETE_REQ, {
    data: new Uint8Array(15),
    compressed: false,
  });
  const lc = await client.recvUntil(ID.EGS_FIELD_LOADING_COMPLETE_ACK);
  const lcAck = readKEGS_FIELD_LOADING_COMPLETE_ACK(new Reader(lc.payload.data));
  check("FIELD_LOADING_COMPLETE", lcAck.m_iOK === 0, `iOK=${lcAck.m_iOK}`);

  setStatus("GET_MY_INVENTORY…");
  client.sendEvent(ID.EGS_GET_MY_INVENTORY_REQ);
  const iv = await client.recvUntil(ID.EGS_GET_MY_INVENTORY_ACK);
  const ivAck = readKEGS_GET_MY_INVENTORY_ACK(new Reader(iv.payload.data));
  check("GET_MY_INVENTORY", ivAck.m_iOK === 0, `iOK=${ivAck.m_iOK}`);

  return unit.m_wstrNickName;
}

// ---------------------------------------------------------------------------
// solo dungeon run 30040 (C3) — testclient Test_P4_DungeonRun blueprint
// ---------------------------------------------------------------------------

async function runDungeon(client: GameClient, nick: string): Promise<void> {
  // CREATE_TUTORIAL_ROOM (gate: SERVER_SELECT|FIELD_MAP)
  setStatus("CREATE_TUTORIAL_ROOM…");
  const roomReq = defaultKEGS_CREATE_TUTORIAL_ROOM_REQ();
  roomReq.m_RoomInfo.m_iDungeonID = 30040;
  roomReq.m_RoomInfo.m_DifficultyLevel = 0;
  client.sendEvent(ID.EGS_CREATE_TUTORIAL_ROOM_REQ, payloadOf((w) =>
    writeKEGS_CREATE_TUTORIAL_ROOM_REQ(w, roomReq)));
  const ctAck = readKEGS_CREATE_TUTORIAL_ROOM_ACK(
    new Reader((await client.recvUntil(ID.EGS_CREATE_TUTORIAL_ROOM_ACK)).payload.data));
  check("CREATE_TUTORIAL_ROOM", ctAck.m_iOK === 0 && ctAck.m_vecSlot.length === 1,
    `iOK=${ctAck.m_iOK} slots=${ctAck.m_vecSlot.length}`);
  renderRoom(ctAck.m_RoomInfo.m_RoomUID, ctAck.m_RoomInfo.m_iDungeonID,
    ctAck.m_RoomInfo.m_RoomState, nick);

  // rank push (MUST-reply)
  client.sendEvent(ID.EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ, payloadOf((w) =>
    writeKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ(w, defaultKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ())));
  await client.recvUntil(ID.EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK);
  check("MY_USER_UNIT_INFO ACK", true);

  // difficulty + ready (room WAIT gates)
  client.sendEvent(ID.EGS_CHANGE_DUNGEON_DIFFICULTY_REQ, payloadOf((w) => w.i32(0)));
  await client.recvUntil(ID.EGS_CHANGE_DUNGEON_DIFFICULTY_ACK);
  await client.recvUntil(ID.EGS_CHANGE_DUNGEON_DIFFICULTY_NOT);
  check("CHANGE_DIFFICULTY ACK+NOT", true);

  client.sendEvent(ID.EGS_CHANGE_READY_REQ, payloadOf((w) =>
    writeKEGS_CHANGE_READY_REQ(w, { m_bReady: true })));
  await client.recvUntil(ID.EGS_CHANGE_READY_ACK);
  await client.recvUntil(ID.EGS_CHANGE_READY_NOT);
  check("CHANGE_READY ACK+NOT", true);

  // start (host + ready)
  setStatus("GAME_START…");
  client.sendEvent(ID.EGS_STATE_CHANGE_GAME_START_REQ, payloadOf((w) =>
    writeKEGS_STATE_CHANGE_GAME_START_REQ(w, { m_sWorldID: 63, m_iDungeonID: 30040 })));
  await client.recvUntil(ID.EGS_STATE_CHANGE_GAME_START_ACK);
  const gsNot = readKEGS_STATE_CHANGE_GAME_START_NOT(
    new Reader((await client.recvUntil(ID.EGS_STATE_CHANGE_GAME_START_NOT)).payload.data));
  check("GAME_START_NOT GT_DUNGEON", gsNot.m_iGameType === 2 && gsNot.m_vecSlot.length === 1,
    `gameType=${gsNot.m_iGameType}`);

  // loading → PLAY
  client.sendEvent(ID.EGS_GAME_LOADING_REQ, payloadOf((w) =>
    writeKEGS_GAME_LOADING_REQ(w, { m_iLoadingProgress: 100, m_iUnitLevel: 1 })));
  await client.recvUntil(ID.EGS_GAME_LOADING_ACK);
  const psNot = readKEGS_PLAY_START_NOT(
    new Reader((await client.recvUntil(ID.EGS_PLAY_START_NOT)).payload.data));
  check("PLAY_START dungeon=30040", psNot.m_iDungeonID === 30040,
    `dungeon=${psNot.m_iDungeonID}`);
  renderDungeon(0, 0, nick);

  // fire-and-forget damage ride (server stays silent)
  client.sendEvent(ID.EGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT, payloadOf((w) =>
    writeKEGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT(w, defaultKEGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT())));

  // MUST-reply coverage: npc create/die, user die, get item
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
  check("NPC_CREATE uid assigned", npcUid > 0, `uid=${npcUid}`);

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

  const stageLoad = async (stage: number): Promise<void> => {
    client.sendEvent(ID.EGS_DUNGEON_STAGE_LOAD_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_STAGE_LOAD_REQ(w, { m_iStageID: stage, m_sPartyFever: 0 })));
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_ACK);
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_NOT);
    client.sendEvent(ID.EGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ(w, { m_bIsSecretStage: false })));
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_COMPLETE_ACK);
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_START_NOT);
    renderDungeon(stage, 0, nick);
    check(`stage ${stage} → STAGE_START`, true);
  };

  const subOpenLoadStart = async (stage: number, sub: number): Promise<void> => {
    client.sendEvent(ID.EGS_DUNGEON_SUB_STAGE_OPEN_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_SUB_STAGE_OPEN_REQ(w, { m_iSubStageID: sub })));
    await client.recvUntil(ID.EGS_DUNGEON_SUB_STAGE_OPEN_ACK);
    await client.recvUntil(ID.EGS_DUNGEON_SUB_STAGE_OPEN_NOT);
    client.sendEvent(ID.EGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_REQ(w, { m_iSubStageID: sub })));
    await client.recvUntil(ID.EGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_ACK);
    await client.recvUntil(ID.EGS_DUNGEON_SUB_STAGE_START_NOT);
    renderDungeon(stage, sub, nick);
    check(`sub${sub} open/load/start`, true);
  };

  const subClear = async (label: string): Promise<{ ct: number; stage: number; sub: number }> => {
    client.sendEvent(ID.EGS_DUNGEON_SUB_STAGE_CLEAR_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_SUB_STAGE_CLEAR_REQ(w, { m_iClearConditionIndex: 0 })));
    const clr = readKEGS_DUNGEON_SUB_STAGE_CLEAR_ACK(
      new Reader((await client.recvUntil(ID.EGS_DUNGEON_SUB_STAGE_CLEAR_ACK)).payload.data));
    check(`${label} clear`, clr.m_iOK === 0, `iOK=${clr.m_iOK}`);
    append("sys", `${label}: clearType=${clr.m_iClearType} next=(${clr.m_iStageIndex},${clr.m_iSubStageIndex})`);
    return { ct: clr.m_iClearType, stage: clr.m_iStageIndex, sub: clr.m_iSubStageIndex };
  };

  // progression: S0SUB0→(0,1); S0SUB1→(1,0); S1SUB0→CT_GAME
  await stageLoad(0);
  await subOpenLoadStart(0, 0);
  let nx = await subClear("stage0 sub0");
  check("sub0 → (0,1)", nx.ct === 0 && nx.stage === 0 && nx.sub === 1,
    `ct=${nx.ct} next=(${nx.stage},${nx.sub})`);

  await subOpenLoadStart(0, 1);
  nx = await subClear("stage0 sub1");
  check("sub1 → (1,0)", nx.ct === 1 && nx.stage === 1 && nx.sub === 0,
    `ct=${nx.ct} next=(${nx.stage},${nx.sub})`);

  await stageLoad(1);
  await subOpenLoadStart(1, 0);
  nx = await subClear("stage1 sub0");
  check("stage1 sub0 → CT_GAME", nx.ct === 3, `ct=${nx.ct}`);

  // kill-all + end
  client.sendEvent(ID.EGS_DUNGEON_KILLALLNPC_CHECK_REQ);
  const ka = readKEGS_DUNGEON_KILLALLNPC_CHECK_ACK(
    new Reader((await client.recvUntil(ID.EGS_DUNGEON_KILLALLNPC_CHECK_ACK)).payload.data));
  check("KILLALLNPC true", ka.m_bResult === true);

  setStatus("END_GAME…");
  client.sendEvent(ID.EGS_END_GAME_REQ, payloadOf((w) =>
    writeKEGS_END_GAME_REQ(w, { m_iWinTeam: 0 })));
  await client.recvUntil(ID.EGS_END_GAME_ACK);
  await client.recvUntil(ID.EGS_END_GAME_NOT);
  const resNot = readKEGS_END_GAME_DUNGEON_RESULT_DATA_NOT(
    new Reader((await client.recvUntil(ID.EGS_END_GAME_DUNGEON_RESULT_DATA_NOT)).payload.data));
  check("RESULT_DATA 30040 / 1 unit",
    resNot.m_iDungeonID === 30040 && resNot.m_vecDungeonUnitInfo.length === 1,
    `dungeon=${resNot.m_iDungeonID}`);
  renderResult(30040, resNot.m_bIsWin, nick);

  // result state machine → back to room WAIT
  client.sendEvent(ID.EGS_STATE_CHANGE_RESULT_REQ, payloadOf((w) =>
    writeKEGS_STATE_CHANGE_RESULT_REQ(w, { m_Dummy: 0 })));
  await client.recvUntil(ID.EGS_STATE_CHANGE_RESULT_ACK);
  const stRes = readKEGS_STATE_CHANGE_RESULT_NOT(
    new Reader((await client.recvUntil(ID.EGS_STATE_CHANGE_RESULT_NOT)).payload.data));
  check("RESULT state=7", stRes.m_cRoomState === 7, `state=${stRes.m_cRoomState}`);

  client.sendEvent(ID.EGS_RESULT_SUCCESS_REQ, payloadOf((w) =>
    writeKEGS_RESULT_SUCCESS_REQ(w, defaultKEGS_RESULT_SUCCESS_REQ())));
  await client.recvUntil(ID.EGS_RESULT_SUCCESS_ACK);
  check("RESULT_SUCCESS (room → WAIT)", true);

  // leave → field → prove reuse → leave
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

  const roomReq2 = defaultKEGS_CREATE_TUTORIAL_ROOM_REQ();
  roomReq2.m_RoomInfo.m_iDungeonID = 30040;
  client.sendEvent(ID.EGS_CREATE_TUTORIAL_ROOM_REQ, payloadOf((w) =>
    writeKEGS_CREATE_TUTORIAL_ROOM_REQ(w, roomReq2)));
  const ct2 = readKEGS_CREATE_TUTORIAL_ROOM_ACK(
    new Reader((await client.recvUntil(ID.EGS_CREATE_TUTORIAL_ROOM_ACK)).payload.data));
  check("room reuse re-create", ct2.m_iOK === 0, `iOK=${ct2.m_iOK}`);
  client.sendEvent(ID.EGS_LEAVE_ROOM_REQ, payloadOf((w) =>
    writeKEGS_LEAVE_ROOM_REQ(w, defaultKEGS_LEAVE_ROOM_REQ())));
  await client.recvUntil(ID.EGS_LEAVE_ROOM_ACK);

  renderVillage(nick);
  setStatus("solo 30040 cleared ✓ (room reused, back in village)", "ok");
  append("sys", "— dungeon run green: room FSM + stage chain + result —");
}

// ---------------------------------------------------------------------------
// buttons
// ---------------------------------------------------------------------------

async function openSession(): Promise<Session> {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/bridge`);
  ws.binaryType = "arraybuffer";
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("ws connection failed"));
  });
  append("sys", "— ws bridge connected —");
  const client = new GameClient({ send: (b) => ws.send(b) }, gameLog);
  ws.onmessage = (ev) => client.feed(new Uint8Array(ev.data as ArrayBuffer));
  return { ws, client, nick: "" };
}

function closeSession(): void {
  if (session && session.ws.readyState === WebSocket.OPEN) session.ws.close();
  session = null;
  btnDungeon.disabled = true;
}

btnRun.addEventListener("click", async () => {
  btnRun.disabled = true;
  btnDungeon.disabled = true;
  closeSession();
  canvas.style.display = "none";
  setStatus("connecting…");
  try {
    const s = await openSession();
    s.nick = await runEntryChain(s.client);
    session = s;
    renderVillage(s.nick);
    setStatus("in field — S_FIELD_MAP ✓ (dungeon ready)", "ok");
    append("sys", "— full field-entry chain green: TS core ↔ rewrite_server —");
    btnDungeon.disabled = false;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setStatus(`error: ${msg}`, "err");
    append("err", `ERROR: ${msg}`);
    closeSession();
  } finally {
    btnRun.disabled = false;
  }
});

btnDungeon.addEventListener("click", async () => {
  if (!session) return;
  btnDungeon.disabled = true;
  const s = session;
  setStatus("dungeon run…");
  try {
    await runDungeon(s.client, s.nick);
    btnDungeon.disabled = false; // room is reusable — run again
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setStatus(`error: ${msg}`, "err");
    append("err", `ERROR: ${msg}`);
    closeSession();
  }
});

setStatus("idle — press “Run field-entry chain”");
