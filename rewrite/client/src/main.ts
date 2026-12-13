// Browser shell (C3) — drives the shared protocol core through the ws
// bridge: full field-entry chain (C2) then a solo dungeon run 30040 (C3),
// rendering canvas placeholders: village → room lobby → dungeon HUD →
// result → back to village. Real scene assets arrive in C5.
import { GameClient, LogLine } from "./proto/client.js";
import { ID } from "./proto/ids.js";
import { Reader, Writer } from "./proto/serializer.js";
import { runEntryChain } from "./proto/entry.js";
import { art, preloadArt } from "./art.js";
import { openModelViewer } from "./viewer.js";
import { levelForExp } from "./data/exp_table.js";
import type {
  KDungeonUnitResultInfo,
  KEGS_END_GAME_DUNGEON_RESULT_DATA_NOT,
} from "./proto/wire.js";
import {
  defaultKEGS_CREATE_TUTORIAL_ROOM_REQ,
  defaultKEGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT,
  defaultKEGS_GET_ITEM_REQ,
  defaultKEGS_LEAVE_ROOM_REQ,
  defaultKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ,
  defaultKEGS_NPC_UNIT_DIE_REQ,
  readKEGS_DUNGEON_STAGE_LOAD_NOT,
  defaultKEGS_RESULT_SUCCESS_REQ,
  defaultKEGS_USER_UNIT_DIE_REQ,
  defaultKNPCUnitReq,
  readKEGS_CURRENT_TIME_ACK,
  readKEGS_CREATE_TUTORIAL_ROOM_ACK,
  readKEGS_DUNGEON_KILLALLNPC_CHECK_ACK,
  readKEGS_DUNGEON_SUB_STAGE_CLEAR_ACK,
  readKEGS_END_GAME_DUNGEON_RESULT_DATA_NOT,
  readKEGS_UPDATE_UNIT_INFO_NOT,
  readKEGS_FIELD_LOADING_COMPLETE_ACK,
  readKEGS_GET_MY_INVENTORY_ACK,
  readKEGS_GET_SERVER_SET_DATA_ACK,
  readKEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK,
  readKEGS_NPC_UNIT_CREATE_NOT,
  readKEGS_PLAY_START_NOT,
  readKPacketOK,
  readKEGS_CHANGE_USER_LIST_IN_SECTOR_NOT,
  readKEGS_FIELD_UNIT_SYNC_DATA_BROAD_NOT,
  writeKEGS_FIELD_UNIT_SYNC_DATA_NOT,
  defaultKEGS_FIELD_UNIT_SYNC_DATA_NOT,
  readKEGS_CREATE_ROOM_ACK,
  readKEGS_CREATE_TRADE_NOT,
  readKEGS_INVITE_PARTY_NOT,
  readKEGS_INVITE_PVP_ROOM_ACK,
  readKEGS_JOIN_PARTY_NOT,
  readKEGS_OPEN_PVP_ROOM_LIST_ACK,
  readKEGS_PARTY_GAME_START_NOT,
  readKEGS_PARTY_GAME_START_OPINION_CHECK_NOT,
  readKEGS_REQUEST_TRADE_NOT,
  readKEGS_ROOM_LIST_ACK,
  readKEGS_TRADE_COMPLETE_NOT,
  defaultKCreatePartyInfo,
  defaultKEGS_CREATE_ROOM_REQ,
  writeKEGS_CREATE_ROOM_REQ,
  writeKEGS_INVITE_PARTY_REPLY_NOT,
  writeKEGS_INVITE_PARTY_REQ,
  writeKEGS_INVITE_PVP_ROOM_REQ,
  writeKEGS_PARTY_CHANGE_READY_REQ,
  writeKEGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT,
  writeKEGS_QUICK_START_DUNGEON_GAME_REQ,
  writeKEGS_REQUEST_TRADE_REPLY_NOT,
  writeKEGS_REQUEST_TRADE_REQ,
  writeKEGS_ROOM_LIST_REQ,
  writeKEGS_UPDATE_TRADE_ED_REQ,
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
const btnModel = document.getElementById("btnModel") as HTMLButtonElement;
const canvas = document.getElementById("scene") as HTMLCanvasElement;
const g = canvas.getContext("2d")!;

interface Session {
  ws: WebSocket;
  client: GameClient;
  nick: string;
  id: string;
  /** unit exp/level captured at entry (C5: ExpTable.lua progress display) */
  exp: number;
  level: number;
}
let session: Session | null = null;
// scene painter of the currently displayed view — re-invoked whenever a KOM
// texture finishes loading so the scene upgrades from procedural fallback to
// real art in place
let lastRender: (() => void) | null = null;
// C5 — start pulling the extracted KOM textures; scenes repaint as they land
preloadArt(() => lastRender?.());

// ---------------------------------------------------------------------------
// P5 state (C4) — party / trade / pvp, driven by two tabs (two sessions)
// ---------------------------------------------------------------------------

interface PendingPartyInvite {
  partyUID: bigint;
  hostUID: bigint;
  hostNick: string;
}
interface PendingTradeInvite {
  senderUID: bigint;
  senderNick: string;
}

let p5Busy = false;
let partyHost = false;
let partyInvite: PendingPartyInvite | null = null;
let tradeInvite: PendingTradeInvite | null = null;

const btn = (id: string): HTMLButtonElement => document.getElementById(id) as HTMLButtonElement;
const P5_ALWAYS = [
  "btnPartyInvite", "btnQuickStart", "btnGameStart", "btnLoading",
  "btnTradeRequest", "btnTradeED", "btnTradeOffer", "btnTradeApprove",
  "btnPvpCreate", "btnPvpRooms", "btnPvpChannels", "btnPvpInvite",
];
const P5_PENDING = ["btnPartyAccept", "btnPartyDecline", "btnOpinionYes", "btnTradeAccept"];

function setPending(id: string, on: boolean): void {
  const b = btn(id);
  b.classList.toggle("on", on);
  b.disabled = !on;
}

function enableP5(on: boolean): void {
  document.getElementById("p5panel")!.classList.toggle("on", on);
  for (const id of P5_ALWAYS) btn(id).disabled = !on;
  for (const id of P5_PENDING) setPending(id, false);
  if (!on) {
    partyHost = false;
    partyInvite = null;
    tradeInvite = null;
  }
}

/** the peer unit for invite/trade/pvp: the *other* account in localStorage */
function peerUnit(): { uid: bigint; nick: string } | null {
  try {
    const units = JSON.parse(localStorage.getItem("elsword.units") ?? "{}") as Record<
      string, { uid: string; nick: string }>;
    const others = Object.entries(units).filter(([k]) => k !== session?.id);
    if (others.length === 0) return null;
    const [, v] = others[others.length - 1];
    return { uid: BigInt(v.uid), nick: v.nick };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// C6 field presence — EGS_CHANGE_USER_LIST_IN_SECTOR_NOT (who is in the
// village) + EGS_FIELD_UNIT_SYNC_DATA_BROAD_NOT (their poses). The server
// relays our EGS_FIELD_UNIT_SYNC_DATA_NOT to the other sessions.
// ---------------------------------------------------------------------------

interface FieldOther {
  nick: string;
  level: number;
  unitClass: number;
  x: number;
  y: number;
  right: boolean;
}
const fieldOthers = new Map<string, FieldOther>();
// our own pose in canvas coordinates (world units = canvas px here); the
// server mirrors it into KFieldUserInfo.m_vPos / the sync broad NOT
const selfPos = { x: 320, y: 300, right: true };
let lastSyncMs = 0;

function sendFieldSync(s: Session): void {
  const now = performance.now();
  if (now - lastSyncMs < 60) return; // throttle key-repeat floods
  lastSyncMs = now;
  const pkt = defaultKEGS_FIELD_UNIT_SYNC_DATA_NOT();
  pkt.m_vPos = { x: selfPos.x, y: selfPos.y, z: 0 };
  pkt.m_bIsRight = selfPos.right;
  pkt.m_vecFieldFrame = [{ m_StateID: 0, m_FrameCount: 0 }];
  s.client.sendEvent(
    ID.EGS_FIELD_UNIT_SYNC_DATA_NOT,
    payloadOf((w) => writeKEGS_FIELD_UNIT_SYNC_DATA_NOT(w, pkt)),
  );
}

// Phase 4b settlement UPDATE: the server pushes the authoritative unit
// (EXP/level) after RESULT_DATA — keep the session state in sync so the
// back-to-village EXP bar shows the run's gains.
function dispatchResult(s: Session, ev: { eventId: number; payload: { data: Uint8Array } }): void {
  if (ev.eventId !== ID.EGS_UPDATE_UNIT_INFO_NOT) return;
  try {
    const up = readKEGS_UPDATE_UNIT_INFO_NOT(new Reader(ev.payload.data));
    s.exp = up.m_kUnitInfo.m_iEXP;
    s.level = up.m_kUnitInfo.m_ucLevel;
    append("sys", `unit update (settlement): Lv.${s.level} · exp ${s.exp}`);
  } catch (e) {
    append("sys", `UPDATE_UNIT_INFO parse: ${e instanceof Error ? e.message : e}`);
  }
}

function dispatchField(s: Session, ev: { eventId: number; payload: { data: Uint8Array } }): void {
  switch (ev.eventId) {
    case ID.EGS_CHANGE_USER_LIST_IN_SECTOR_NOT: {
      const n = readKEGS_CHANGE_USER_LIST_IN_SECTOR_NOT(new Reader(ev.payload.data));
      for (const u of n.m_vecNewUserList) {
        fieldOthers.set(u.m_iUnitUID.toString(), {
          nick: u.m_wstrNickName,
          level: u.m_ucLevel,
          unitClass: u.m_cUnitClass,
          x: u.m_vPos.x,
          y: u.m_vPos.y,
          right: true,
        });
      }
      for (const uid of n.m_vecDelUserList) fieldOthers.delete(uid.toString());
      if (n.m_vecNewUserList.length || n.m_vecDelUserList.length) {
        append(
          "sys",
          `field: +${n.m_vecNewUserList.length} −${n.m_vecDelUserList.length} user(s) now ${fieldOthers.size} other(s)`,
        );
      }
      lastRender?.();
      break;
    }
    case ID.EGS_FIELD_UNIT_SYNC_DATA_BROAD_NOT: {
      const n = readKEGS_FIELD_UNIT_SYNC_DATA_BROAD_NOT(new Reader(ev.payload.data));
      const o = fieldOthers.get(n.m_UnitUID.toString());
      if (o) {
        o.x = n.m_vPos.x;
        o.y = n.m_vPos.y;
        o.right = n.m_bIsRight;
        lastRender?.();
      }
      break;
    }
    default:
      break;
  }
  void s;
}

// arrow keys / WASD move the village marker and push sync NOTs (C6)
window.addEventListener("keydown", (e) => {
  if (!session) return;
  const step = e.shiftKey ? 12 : 6;
  let moved = false;
  switch (e.key) {
    case "ArrowLeft":
    case "a":
      selfPos.x = Math.max(8, selfPos.x - step);
      selfPos.right = false;
      moved = true;
      break;
    case "ArrowRight":
    case "d":
      selfPos.x = Math.min(canvas.width - 8, selfPos.x + step);
      selfPos.right = true;
      moved = true;
      break;
    case "ArrowUp":
    case "w":
      selfPos.y = Math.max(120, selfPos.y - step);
      moved = true;
      break;
    case "ArrowDown":
    case "s":
      selfPos.y = Math.min(canvas.height - 40, selfPos.y + step);
      moved = true;
      break;
    default:
      break;
  }
  if (moved) {
    e.preventDefault();
    sendFieldSync(session);
    lastRender?.();
  }
});

function dispatchP5(s: Session, ev: { eventId: number; payload: { data: Uint8Array } }): void {
  const r = () => new Reader(ev.payload.data);
  switch (ev.eventId) {
    case ID.EGS_INVITE_PARTY_NOT: {
      const n = readKEGS_INVITE_PARTY_NOT(r());
      partyInvite = { partyUID: n.m_iPartyUID, hostUID: n.m_iHostUnitUID, hostNick: n.m_wstrHostNickName };
      append("sys", `party invite from “${n.m_wstrHostNickName}” — accept?`);
      setPending("btnPartyAccept", true);
      setPending("btnPartyDecline", true);
      break;
    }
    case ID.EGS_JOIN_PARTY_NOT: {
      const n = readKEGS_JOIN_PARTY_NOT(r());
      partyInvite = null;
      setPending("btnPartyAccept", false);
      setPending("btnPartyDecline", false);
      const names = n.m_vecPartyUserInfo.map((u: { m_wstrNickName: string }) => u.m_wstrNickName).join(", ");
      append("sys", `party: ${n.m_vecPartyUserInfo.length} member(s) — ${names}`);
      break;
    }
    case ID.EGS_PARTY_CHANGE_READY_NOT:
    case ID.EGS_PARTY_CHANGE_DUNGEON_NOT:
    case ID.EGS_PARTY_CHANGE_GET_ITEM_TYPE_NOT: {
      append("sys", `party update: 0x${ev.eventId.toString(16)}`);
      break;
    }
    case ID.EGS_PARTY_GAME_START_OPINION_CHECK_NOT: {
      const n = readKEGS_PARTY_GAME_START_OPINION_CHECK_NOT(r());
      append("sys", `start opinion poll — dungeon ${n.m_iDungeonID}: accept?`);
      setPending("btnOpinionYes", true);
      break;
    }
    case ID.EGS_PARTY_GAME_START_NOT: {
      const n = readKEGS_PARTY_GAME_START_NOT(r());
      append("sys", `party room open — slots=${n.m_vecSlot.length} state=${n.m_RoomInfo.m_RoomState} dungeon=${n.m_RoomInfo.m_iDungeonID}`);
      break;
    }
    case ID.EGS_STATE_CHANGE_GAME_START_NOT: {
      append("sys", "game start broadcast — loading phase");
      break;
    }
    case ID.EGS_PLAY_START_NOT: {
      const n = readKEGS_PLAY_START_NOT(r());
      append("sys", `PLAY_START dungeon=${n.m_iDungeonID}`);
      renderDungeon(0, 0, s.nick);
      setStatus("party in dungeon — PLAY", "ok");
      break;
    }
    case ID.EGS_REQUEST_TRADE_NOT: {
      const n = readKEGS_REQUEST_TRADE_NOT(r());
      tradeInvite = { senderUID: n.m_iSenderUID, senderNick: n.m_wstrSenderNickName };
      append("sys", `trade request from “${n.m_wstrSenderNickName}” — accept?`);
      setPending("btnTradeAccept", true);
      break;
    }
    case ID.EGS_CREATE_TRADE_NOT: {
      const n = readKEGS_CREATE_TRADE_NOT(r());
      tradeInvite = null;
      setPending("btnTradeAccept", false);
      append("sys", `trade open (uid ${n.m_iTradeUID}) — set ED / offer / approve`);
      break;
    }
    case ID.EGS_TRADE_USER_INFO_NOT:
    case ID.EGS_UPDATE_TRADE_ED_NOT:
    case ID.EGS_OFFER_TRADE_NOT:
    case ID.EGS_APPROVE_TRADE_NOT: {
      append("sys", `trade: 0x${ev.eventId.toString(16)}`);
      break;
    }
    case ID.EGS_TRADE_COMPLETE_NOT: {
      const n = readKEGS_TRADE_COMPLETE_NOT(r());
      append("sys", `TRADE COMPLETE — new ED = ${n.m_iED}`);
      setStatus(`trade complete — ED ${n.m_iED}`, "ok");
      break;
    }
    case ID.EGS_INVITE_PVP_ROOM_NOT: {
      append("sys", "pvp room invite received");
      break;
    }
    default:
      break; // transport-level frame line already logged by gameLog
  }
}

async function p5Action(name: string, fn: () => Promise<void>): Promise<void> {
  if (p5Busy || !session) return;
  p5Busy = true;
  setStatus(`${name}…`);
  try {
    await fn();
    setStatus(`${name} ✓`, "ok");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setStatus(`error: ${msg}`, "err");
    append("err", `ERROR ${name}: ${msg}`);
  } finally {
    p5Busy = false;
  }
}

function needPeer(): { uid: bigint; nick: string } {
  const p = peerUnit();
  if (!p) throw new Error("peer unit not found — run the field-entry chain in the other tab first");
  return p;
}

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

// C5 — three.js viewer overlay for the baked KOM .x meshes (canvas2D untouched)
btnModel.addEventListener("click", () => {
  void openModelViewer(append).catch((e) => append("err", `[model] ${String(e)}`));
});

// ---------------------------------------------------------------------------
// canvas placeholders (C2/C3)
// ---------------------------------------------------------------------------

function showCanvas(): void {
  canvas.style.display = "block";
}

// village (C2): sky, hills, houses, unit marker
function renderVillage(nick: string, exp: number, level: number): void {
  showCanvas();
  const W = canvas.width;
  const H = canvas.height;
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, "#7ec8ff");
  sky.addColorStop(1, "#cdeffd");
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  // C5 — KOM sun glow (data002 Altera_Village_light_up) over the procedural sun
  const glow = art("villageGlow");
  if (glow) {
    g.drawImage(glow, W - 90 - 56, 60 - 56, 112, 112);
  } else {
    g.fillStyle = "#ffe680";
    g.beginPath();
    g.arc(W - 90, 60, 34, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = "#8fd0a0";
  g.beginPath();
  g.moveTo(0, 220);
  g.quadraticCurveTo(W * 0.25, 150, W * 0.5, 210);
  g.quadraticCurveTo(W * 0.75, 160, W, 220);
  g.lineTo(W, H);
  g.lineTo(0, H);
  g.closePath();
  g.fill();
  // C5 — ground band: KOM Dragon_Road_Scarp rock texture (data007), tiled
  const ground = art("villageGround");
  if (ground) {
    const pat = g.createPattern(ground, "repeat");
    if (pat) {
      g.fillStyle = pat;
      g.fillRect(0, 250, W, H - 250);
    }
  } else {
    g.fillStyle = "#66b06f";
    g.fillRect(0, 250, W, H - 250);
    g.fillStyle = "#5aa063";
    g.fillRect(0, 300, W, H - 300);
  }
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
  // C6: other field users first (own marker draws on top)
  g.font = "12px ui-monospace, monospace";
  g.textAlign = "center";
  for (const o of fieldOthers.values()) {
    const ox = o.x;
    const oy = o.y;
    g.fillStyle = "#c0392b";
    g.beginPath();
    g.arc(ox, oy - 18, 9, 0, Math.PI * 2);
    g.fill();
    g.fillRect(ox - 8, oy - 10, 16, 22);
    g.fillStyle = "#1a365d";
    g.fillRect(ox - 8, oy + 12, 6, 10);
    g.fillRect(ox + 2, oy + 12, 6, 10);
    g.fillStyle = "#fff";
    g.fillText(`${o.nick} Lv.${o.level}`, ox, oy + 36);
  }
  const cx = selfPos.x;
  const cy = selfPos.y;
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
  g.fillText("S_FIELD_MAP · village (C2 · KOM art C5)", 16, 24);
  // C5 — KOM portrait + real ExpTable.lua progress (march_exptable.tsv)
  const st = levelForExp(exp);
  const face = art("unitFace");
  let hx = 16;
  if (face) {
    g.drawImage(face, 16, 44, 56, 56);
    g.strokeStyle = "#ffe680";
    g.lineWidth = 2;
    g.strokeRect(16, 44, 56, 56);
    hx = 84;
  }
  g.font = "bold 15px ui-monospace, monospace";
  g.fillStyle = "#fff";
  g.textAlign = "left";
  g.fillText(`Lv.${level}  EXP ${st.cur}/${st.next ?? "MAX"}`, hx, 62);
  g.fillStyle = "rgba(0,0,0,0.5)";
  g.fillRect(hx, 70, 180, 10);
  g.fillStyle = "#ffd34d";
  g.fillRect(hx, 70, Math.round(180 * st.progress), 10);
  lastRender = () => renderVillage(nick, exp, level);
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
  // C5 — KOM stage emblem on the back wall (data007 Besma stage banner)
  const banner = art("stageBanner");
  if (banner) {
    g.drawImage(banner, W / 2 - 70, 60, 140, 140);
  }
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
  // ground — C5: KOM stone floor (data002 sp1a-2) tiles the strip
  const floor = art("dungeonGround");
  if (floor) {
    const pat = g.createPattern(floor, "repeat");
    if (pat) {
      g.fillStyle = pat;
      g.fillRect(0, 250, W, H - 250);
    }
  } else {
    g.fillStyle = "#3e5c3a";
    g.fillRect(0, 250, W, H - 250);
    g.fillStyle = "#334d30";
    g.fillRect(0, 300, W, H - 300);
  }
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
  // HUD: HP bar — C5: KOM potion icons + portrait frame
  g.fillStyle = "rgba(10,20,30,0.8)";
  g.fillRect(12, 12, 262, 54);
  const hpIcon = art("potionHp");
  const mpIcon = art("potionMp");
  if (hpIcon) g.drawImage(hpIcon, 18, 30, 18, 18);
  if (mpIcon) g.drawImage(mpIcon, 18, 50, 18, 18);
  g.fillStyle = "#3a4657";
  g.fillRect(42, 34, 220, 12);
  g.fillStyle = "#6fe0a0";
  g.fillRect(42, 34, 220, 12); // full HP placeholder
  g.font = "12px ui-monospace, monospace";
  g.fillStyle = "#d7e0ea";
  g.textAlign = "left";
  const face = art("unitFace");
  let nickX = 20;
  if (face) {
    g.drawImage(face, 290, 12, 44, 44);
    g.strokeStyle = "#ffe680";
    g.lineWidth = 2;
    g.strokeRect(290, 12, 44, 44);
    nickX = 344;
  }
  g.fillText(`${nick}  Lv.${session?.level ?? 1}`, nickX, 28);
  g.fillStyle = "#ffcf6e";
  g.fillText(`Stage ${stage} · Sub ${sub}`, nickX, 48);
  // score/combo corner
  g.fillStyle = "rgba(10,20,30,0.8)";
  g.fillRect(W - 170, 12, 158, 44);
  g.fillStyle = "#7ec8ff";
  g.fillText("combo 0   score 0", W - 160, 38);
  g.fillStyle = "rgba(10,20,30,0.75)";
  g.fillRect(8, H - 32, 330, 24);
  g.fillStyle = "#ffe680";
  g.fillText("dungeon HUD (C3 · KOM art C5)", 16, H - 15);
  lastRender = () => renderDungeon(stage, sub, nick);
}

// ---------------------------------------------------------------------------
// result screen — renders the REAL Phase 4b settlement payload
// (KEGS_END_GAME_DUNGEON_RESULT_DATA_NOT), mirroring the original
// CX2StateDungeonResult data set: 5 rank badges (Combo/Technical/Time/
// Damaged/Total), scores, kills, MVP, EXP parts + level-up.
// ---------------------------------------------------------------------------

// Settle::RankType (server settle.h) → letter + color
const RANK_LETTERS = ["-", "F", "E", "D", "C", "B", "A", "S", "SS"];
const RANK_COLORS = [
  "#8a97a8", "#8a97a8", "#9aa7b5", "#c0ccd8", "#6cb6ff",
  "#7fe08a", "#b98cff", "#ff9d4d", "#ffd700",
];
const DUNGEON_NAMES: Record<number, string> = {
  30040: "El Forest Gate",
  30041: "El Forest Gate",
  30042: "El Forest Gate",
};

function rankLetter(r: number): string {
  return RANK_LETTERS[r] ?? "?";
}
function rankColor(r: number): string {
  return RANK_COLORS[r] ?? "#8a97a8";
}

function renderResult(res: KEGS_END_GAME_DUNGEON_RESULT_DATA_NOT, nick: string): void {
  showCanvas();
  const W = canvas.width;
  const H = canvas.height;
  g.fillStyle = "#10141a";
  g.fillRect(0, 0, W, H);
  g.textAlign = "center";

  // header — CLEAR/FAILED + dungeon + difficulty + clear time
  g.font = "bold 32px ui-monospace, monospace";
  g.fillStyle = res.m_bIsWin ? "#6fe0a0" : "#ff7a7a";
  g.fillText(res.m_bIsWin ? "CLEAR!" : "FAILED", W / 2, 40);
  const mm = Math.floor(res.m_nSec / 60);
  const ss = res.m_nSec % 60;
  g.font = "12px ui-monospace, monospace";
  g.fillStyle = "#d7e0ea";
  const dName = DUNGEON_NAMES[res.m_iDungeonID] ?? `Dungeon ${res.m_iDungeonID}`;
  g.fillText(
    `${dName} · difficulty ${res.m_cDifficulty} · ${mm}:${String(ss).padStart(2, "0")}`,
    W / 2, 60);

  // per-unit result cards (solo → one hero card; scales to party rows)
  const units = res.m_vecDungeonUnitInfo;
  const top = 74;
  const cardH = Math.min(104, (H - top - 22) / Math.max(units.length, 1));
  units.forEach((u, i) => {
    const y0 = top + i * cardH;
    const y = (n: number) => y0 + n * (cardH / 4.4);

    // card plate
    g.fillStyle = i % 2 === 0 ? "rgba(24,32,44,0.9)" : "rgba(20,28,38,0.9)";
    g.fillRect(24, y0 + 2, W - 48, cardH - 6);
    g.strokeStyle = "#2a3442";
    g.strokeRect(24.5, y0 + 2.5, W - 49, cardH - 7);

    const name = i === 0 ? nick : `uid ${u.m_UnitUID}`;

    // line 1: [MVP★] nick · Lv — big total rank at the right
    g.textAlign = "left";
    g.font = "bold 14px ui-monospace, monospace";
    g.fillStyle = "#f2f6fb";
    const mvp = u.m_bIsMVP ? "★ " : "";
    const oldLv = levelForExp(u.m_nOldEXP).level;
    const gained = expSum(u);
    const newLv = levelForExp(u.m_nOldEXP + gained).level;
    g.fillText(`${mvp}${name}   Lv.${oldLv}`, 36, y(1));
    g.textAlign = "right";
    g.font = "bold 26px ui-monospace, monospace";
    g.fillStyle = rankColor(u.m_cTotalRank);
    g.fillText(rankLetter(u.m_cTotalRank), W - 44, y(1) + 6);
    if (u.m_bIsMVP) {
      g.font = "bold 11px ui-monospace, monospace";
      g.fillStyle = "#ffd700";
      g.fillText("MVP", W - 88, y(1));
    }

    // line 2: the four sub-ranks (original: Combo/Technical/Time/Damaged)
    g.textAlign = "left";
    g.font = "11px ui-monospace, monospace";
    let x = 36;
    const subs: Array<[string, number]> = [
      ["Combo", u.m_cComboRank],
      ["Tech", u.m_cTechnicalRank],
      ["Time", u.m_cTimeRank],
      ["Dmg", u.m_cDamagedRank],
    ];
    for (const [label, r] of subs) {
      g.fillStyle = "#8a97a8";
      g.fillText(`${label}`, x, y(2));
      const lw = g.measureText(`${label} `).width;
      g.fillStyle = rankColor(r);
      g.font = "bold 11px ui-monospace, monospace";
      g.fillText(rankLetter(r), x + lw, y(2));
      g.font = "11px ui-monospace, monospace";
      x += lw + 14;
    }
    if (u.m_bIsDie) {
      g.fillStyle = "#ff7a7a";
      g.fillText("· DIED", x, y(2));
    }

    // line 3: raw scores + kills
    g.fillStyle = "#d7e0ea";
    g.fillText(
      `Total ${u.m_nTotalScore} · Combo ${u.m_nComboScore} · Tech ${u.m_nTechnicalScore} · Taken ${u.m_nDamaged} · Kills ${u.m_nKillNPCNum}`,
      36, y(3));

    // line 4: EXP parts + level-up
    g.fillStyle = "#ffe680";
    const parts = [
      u.m_nEXP > 0 ? `kill ${u.m_nEXP}` : null,
      u.m_nPartyBonusEXP > 0 ? `party ${u.m_nPartyBonusEXP}` : null,
      u.m_nClearBonusEXP > 0 ? `clear ${u.m_nClearBonusEXP}` : null,
      u.m_nRankBonusEXP > 0 ? `rank ${u.m_nRankBonusEXP}` : null,
      u.m_nMvpBonusEXP > 0 ? `mvp ${u.m_nMvpBonusEXP}` : null,
    ].filter((s): s is string => s !== null);
    let line = `EXP +${gained} (${u.m_nOldEXP} → ${u.m_nOldEXP + gained})`;
    if (parts.length > 0) line += `  [${parts.join(" + ")}]`;
    if (newLv > oldLv) line += `   ★ LEVEL UP → Lv.${newLv}`;
    g.fillText(line, 36, y(4));
  });

  // footer — provenance note (kept from the C3 placeholder)
  g.textAlign = "center";
  g.font = "10px ui-monospace, monospace";
  g.fillStyle = "#8a97a8";
  g.fillText(
    "data = RESULT_DATA payload · dungeon_clear row upserted server-side",
    W / 2, H - 8);

  lastRender = () => renderResult(res, nick);
}

/** total EXP gained across the run (base+party granted live, bonuses at
 *  settlement — Settle::ExpParts::Sum over every component present). */
function expSum(u: KDungeonUnitResultInfo): number {
  return u.m_nEXP + u.m_nPartyBonusEXP + u.m_nClearBonusEXP +
    u.m_nRankBonusEXP + u.m_nMvpBonusEXP + u.m_nGameBangBonusEXP +
    u.m_nPremiumBonusEXP + u.m_nEventEXP + u.m_nChannelBonusEXP;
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

  const stageLoad = async (stage: number): Promise<number[]> => {
    client.sendEvent(ID.EGS_DUNGEON_STAGE_LOAD_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_STAGE_LOAD_REQ(w, { m_iStageID: stage, m_sPartyFever: 0 })));
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_ACK);
    const stNot = await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_NOT);
    const stLoad = readKEGS_DUNGEON_STAGE_LOAD_NOT(new Reader(stNot.payload.data));
    const uids: number[] = [];
    for (const [, list] of stLoad.m_mapNPCData)
      for (const n of list.m_NPCList) uids.push(n.m_UID);
    append("sys", `stage${stage} STAGE_LOAD: ${uids.length} NPCs from dungeon script`);
    client.sendEvent(ID.EGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ, payloadOf((w) =>
      writeKEGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ(w, { m_bIsSecretStage: false })));
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_LOAD_COMPLETE_ACK);
    await client.recvUntil(ID.EGS_DUNGEON_STAGE_START_NOT);
    renderDungeon(stage, 0, nick);
    check(`stage ${stage} → STAGE_START`, true);
    return uids;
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
  const stage0Npcs = await stageLoad(0);
  append("sys", `stage0 NPCs: ${stage0Npcs.length}`);
  await subOpenLoadStart(0, 0);
  let nx = await subClear("stage0 sub0");
  check("sub0 → (0,1)", nx.ct === 0 && nx.stage === 0 && nx.sub === 1,
    `ct=${nx.ct} next=(${nx.stage},${nx.sub})`);

  await subOpenLoadStart(0, 1);
  nx = await subClear("stage0 sub1");
  check("sub1 → (1,0)", nx.ct === 1 && nx.stage === 1 && nx.sub === 0,
    `ct=${nx.ct} next=(${nx.stage},${nx.sub})`);

  const stage1Npcs = await stageLoad(1);
  await subOpenLoadStart(1, 0);
  nx = await subClear("stage1 sub0");
  check("stage1 sub0 → CT_GAME", nx.ct === 3, `ct=${nx.ct}`);

  // Phase 4c: KILLALLNPC real validation -- negative, kill the script
  // list, positive + the id-only broadcast.
  client.sendEvent(ID.EGS_DUNGEON_KILLALLNPC_CHECK_REQ);
  const kaNeg = readKEGS_DUNGEON_KILLALLNPC_CHECK_ACK(
    new Reader((await client.recvUntil(ID.EGS_DUNGEON_KILLALLNPC_CHECK_ACK)).payload.data));
  check("KILLALLNPC false while NPCs alive", kaNeg.m_bResult === false);
  for (const uid of stage1Npcs) {
    const dieReq = defaultKEGS_NPC_UNIT_DIE_REQ();
    dieReq.m_nDieNPCUID = uid;
    client.sendEvent(ID.EGS_NPC_UNIT_DIE_REQ, payloadOf((w) =>
      writeKEGS_NPC_UNIT_DIE_REQ(w, dieReq)));
    await client.recvUntil(ID.EGS_NPC_UNIT_DIE_ACK);
    await client.recvUntil(ID.EGS_NPC_UNIT_DIE_NOT);
  }
  append("sys", `killed ${stage1Npcs.length} stage1 NPCs`);
  client.sendEvent(ID.EGS_DUNGEON_KILLALLNPC_CHECK_REQ);
  const ka = readKEGS_DUNGEON_KILLALLNPC_CHECK_ACK(
    new Reader((await client.recvUntil(ID.EGS_DUNGEON_KILLALLNPC_CHECK_ACK)).payload.data));
  check("KILLALLNPC true", ka.m_bResult === true);
  await client.recvUntil(ID.EGS_DUNGEON_KILLALLNPC_CHECK_NOT);

  setStatus("END_GAME…");
  client.sendEvent(ID.EGS_END_GAME_REQ, payloadOf((w) =>
    writeKEGS_END_GAME_REQ(w, { m_iWinTeam: 0 })));
  await client.recvUntil(ID.EGS_END_GAME_ACK);
  await client.recvUntil(ID.EGS_END_GAME_NOT);
  // Phase 4b: RESULT_DATA waits for every member's play report
  client.sendEvent(ID.EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ, payloadOf((w) =>
    writeKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ(w,
      defaultKEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ())));
  await client.recvUntil(ID.EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK);
  const resNot = readKEGS_END_GAME_DUNGEON_RESULT_DATA_NOT(
    new Reader((await client.recvUntil(ID.EGS_END_GAME_DUNGEON_RESULT_DATA_NOT)).payload.data));
  check("RESULT_DATA 30040 / 1 unit",
    resNot.m_iDungeonID === 30040 && resNot.m_vecDungeonUnitInfo.length === 1,
    `dungeon=${resNot.m_iDungeonID}`);
  const u0 = resNot.m_vecDungeonUnitInfo[0];
  check("RESULT payload: ranks + EXP parts present",
    !!u0 && u0.m_cTotalRank >= 1 && expSum(u0) >= 0,
    u0 ? `rank=${u0.m_cTotalRank} exp+${expSum(u0)}` : "no unit");
  renderResult(resNot, nick);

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

  renderVillage(nick, session?.exp ?? 0, session?.level ?? 1);
  setStatus("solo 30040 cleared ✓ (room reused, back in village)", "ok");
  append("sys", "— dungeon run green: room FSM + stage chain + result —");
}

// ---------------------------------------------------------------------------
// buttons
// ---------------------------------------------------------------------------

async function openSession(id: string): Promise<Session> {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/bridge`);
  ws.binaryType = "arraybuffer";
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("ws connection failed"));
  });
  append("sys", "— ws bridge connected —");
  const client = new GameClient({ send: (b) => ws.send(b) }, gameLog);
  const s: Session = { ws, client, nick: "", id, exp: 0, level: 1 };
  ws.onmessage = (ev) => client.feed(new Uint8Array(ev.data as ArrayBuffer));
  // async NOTs (invites, party/trade broadcasts) drive the P5 UI
  client.onUnmatched((ev) => {
    dispatchResult(s, ev);
    dispatchP5(s, ev);
    dispatchField(s, ev);
  });
  return s;
}

function closeSession(): void {
  if (session && session.ws.readyState === WebSocket.OPEN) session.ws.close();
  session = null;
  btnDungeon.disabled = true;
  enableP5(false);
}

btnRun.addEventListener("click", async () => {
  btnRun.disabled = true;
  btnDungeon.disabled = true;
  closeSession();
  canvas.style.display = "none";
  setStatus("connecting…");
  try {
    const id = (document.getElementById("accId") as HTMLInputElement).value.trim() || "webuser1";
    const pw = (document.getElementById("accPw") as HTMLInputElement).value || "webpass1";
    const s = await openSession(id);
    const entry = await runEntryChain(s.client, {
      id,
      pw,
      nick: id === "webuser1" ? "WebVillager" : `Web_${id}`,
      check,
      info: (line) => append("sys", line),
    });
    s.nick = entry.nick;
    s.exp = entry.exp;
    s.level = entry.level;
    session = s;
    // publish uid/nick for the peer tab (localStorage is shared per origin)
    try {
      const units = JSON.parse(localStorage.getItem("elsword.units") ?? "{}");
      units[id] = { uid: entry.uid.toString(), nick: entry.nick };
      localStorage.setItem("elsword.units", JSON.stringify(units));
    } catch { /* private mode — invites will ask for a manual uid */ }
    renderVillage(s.nick, s.exp, s.level);
    // C6: publish our pose so users already in the field see us (and pick
    // up their CHANGE_USER_LIST_NOTs via onUnmatched)
    sendFieldSync(s);
    setStatus("in field — S_FIELD_MAP ✓ (dungeon / P5 ready)", "ok");
    append("sys", "— full field-entry chain green: TS core ↔ rewrite_server —");
    btnDungeon.disabled = false;
    enableP5(true);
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

// ---------------------------------------------------------------------------
// P5 button actions (C4) — each runs on the live session; the peer tab must
// have completed its field-entry chain first (uid/nick in localStorage)
// ---------------------------------------------------------------------------

btn("btnPartyInvite").addEventListener("click", () =>
  p5Action("invite party", async () => {
    if (!session) return;
    const peer = needPeer();
    session.client.sendEvent(ID.EGS_INVITE_PARTY_REQ, payloadOf((w) =>
      writeKEGS_INVITE_PARTY_REQ(w, {
        m_iReceiverUID: peer.uid,
        m_wstrNickName: peer.nick,
        m_iServerGroupID: 1,
        m_kCreatePartyInfo: {
          ...defaultKCreatePartyInfo(),
          m_cPartyType: 1, // PT_DUNGEON_PARTY
          m_iDungeonID: 30040,
          m_DifficultyLevel: 0,
          m_cGetItemType: 1,
          m_cDungeonMode: 0,
        },
      })));
    const ack = readKPacketOK(new Reader(
      (await session.client.recvUntil(ID.EGS_INVITE_PARTY_ACK)).payload.data));
    check("INVITE_PARTY", ack.m_iOK === 0, `iOK=${ack.m_iOK}`);
    partyHost = true;
    append("sys", `invited “${peer.nick}” — waiting for a reply`);
  }));

btn("btnPartyAccept").addEventListener("click", () =>
  p5Action("accept party", async () => {
    if (!session || !partyInvite) return;
    session.client.sendEvent(ID.EGS_INVITE_PARTY_REPLY_NOT, payloadOf((w) =>
      writeKEGS_INVITE_PARTY_REPLY_NOT(w, {
        m_iPartyUID: partyInvite!.partyUID,
        m_iHostUnitUID: partyInvite!.hostUID,
        m_cReplyReason: 0, // RR_ACCEPT
      })));
    setPending("btnPartyAccept", false);
    setPending("btnPartyDecline", false);
    append("sys", "party invite accepted");
  }));

btn("btnPartyDecline").addEventListener("click", () =>
  p5Action("decline party", async () => {
    if (!session || !partyInvite) return;
    session.client.sendEvent(ID.EGS_INVITE_PARTY_REPLY_NOT, payloadOf((w) =>
      writeKEGS_INVITE_PARTY_REPLY_NOT(w, {
        m_iPartyUID: partyInvite!.partyUID,
        m_iHostUnitUID: partyInvite!.hostUID,
        m_cReplyReason: 1, // RR_NOT_ACCEPT
      })));
    partyInvite = null;
    setPending("btnPartyAccept", false);
    setPending("btnPartyDecline", false);
    append("sys", "party invite declined");
  }));

btn("btnQuickStart").addEventListener("click", () =>
  p5Action("quick start", async () => {
    if (!session) return;
    session.client.sendEvent(ID.EGS_QUICK_START_DUNGEON_GAME_REQ, payloadOf((w) =>
      writeKEGS_QUICK_START_DUNGEON_GAME_REQ(w, {
        m_iDungeonID: 30040, m_DifficultyLevel: 0, m_cGetItemType: 1, m_cDungeonMode: 0,
      })));
    const ack = readKPacketOK(new Reader(
      (await session.client.recvUntil(ID.EGS_QUICK_START_DUNGEON_GAME_ACK)).payload.data));
    check("QUICK_START", ack.m_iOK === 0, `iOK=${ack.m_iOK}`);
  }));

btn("btnOpinionYes").addEventListener("click", () =>
  p5Action("accept start", async () => {
    if (!session) return;
    session.client.sendEvent(ID.EGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT, payloadOf((w) =>
      writeKEGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT(w, { m_bAccept: true, m_iReason: 0 })));
    setPending("btnOpinionYes", false);
    append("sys", "start opinion: accept sent");
  }));

btn("btnGameStart").addEventListener("click", () =>
  p5Action("start game", async () => {
    if (!session) return;
    session.client.sendEvent(ID.EGS_STATE_CHANGE_GAME_START_REQ, payloadOf((w) =>
      writeKEGS_STATE_CHANGE_GAME_START_REQ(w, { m_sWorldID: 63, m_iDungeonID: 30040 })));
    const ack = readKPacketOK(new Reader(
      (await session.client.recvUntil(ID.EGS_STATE_CHANGE_GAME_START_ACK)).payload.data));
    check("GAME_START", ack.m_iOK === 0, `iOK=${ack.m_iOK}`);
  }));

btn("btnLoading").addEventListener("click", () =>
  p5Action("loading", async () => {
    if (!session) return;
    session.client.sendEvent(ID.EGS_GAME_LOADING_REQ, payloadOf((w) =>
      writeKEGS_GAME_LOADING_REQ(w, { m_iLoadingProgress: 100, m_iUnitLevel: 3 })));
    const ack = readKPacketOK(new Reader(
      (await session.client.recvUntil(ID.EGS_GAME_LOADING_ACK)).payload.data));
    check("GAME_LOADING", ack.m_iOK === 0, `iOK=${ack.m_iOK}`);
    append("sys", "loading 100% sent — PLAY_START follows");
  }));

btn("btnTradeRequest").addEventListener("click", () =>
  p5Action("request trade", async () => {
    if (!session) return;
    const peer = needPeer();
    session.client.sendEvent(ID.EGS_REQUEST_TRADE_REQ, payloadOf((w) =>
      writeKEGS_REQUEST_TRADE_REQ(w, { m_iUnitUID: peer.uid })));
    const ack = readKPacketOK(new Reader(
      (await session.client.recvUntil(ID.EGS_REQUEST_TRADE_ACK)).payload.data));
    check("REQUEST_TRADE", ack.m_iOK === 0, `iOK=${ack.m_iOK}`);
    append("sys", `trade requested from “${peer.nick}”`);
  }));

btn("btnTradeAccept").addEventListener("click", () =>
  p5Action("accept trade", async () => {
    if (!session || !tradeInvite) return;
    session.client.sendEvent(ID.EGS_REQUEST_TRADE_REPLY_NOT, payloadOf((w) =>
      writeKEGS_REQUEST_TRADE_REPLY_NOT(w, {
        m_iReceiverUID: tradeInvite!.senderUID,
        m_bAccept: true,
      })));
    setPending("btnTradeAccept", false);
    append("sys", "trade accepted — waiting for CREATE_TRADE");
  }));

btn("btnTradeED").addEventListener("click", () =>
  p5Action("set ED", async () => {
    if (!session) return;
    const ed = Number((document.getElementById("tradeED") as HTMLInputElement).value);
    if (!Number.isFinite(ed) || ed < 0) throw new Error("bad ED amount");
    session.client.sendEvent(ID.EGS_UPDATE_TRADE_ED_REQ, payloadOf((w) =>
      writeKEGS_UPDATE_TRADE_ED_REQ(w, { m_iED: ed })));
    const ack = readKPacketOK(new Reader(
      (await session.client.recvUntil(ID.EGS_UPDATE_TRADE_ED_ACK)).payload.data));
    check(`UPDATE_TRADE_ED ${ed}`, ack.m_iOK === 0, `iOK=${ack.m_iOK} (263 = over-balance)`);
  }));

btn("btnTradeOffer").addEventListener("click", () =>
  p5Action("offer", async () => {
    if (!session) return;
    session.client.sendEvent(ID.EGS_OFFER_TRADE_REQ);
    const ack = readKPacketOK(new Reader(
      (await session.client.recvUntil(ID.EGS_OFFER_TRADE_ACK)).payload.data));
    check("OFFER_TRADE", ack.m_iOK === 0, `iOK=${ack.m_iOK}`);
  }));

btn("btnTradeApprove").addEventListener("click", () =>
  p5Action("approve", async () => {
    if (!session) return;
    session.client.sendEvent(ID.EGS_APPROVE_TRADE_REQ);
    const ack = readKPacketOK(new Reader(
      (await session.client.recvUntil(ID.EGS_APPROVE_TRADE_ACK)).payload.data));
    check("APPROVE_TRADE", ack.m_iOK === 0, `iOK=${ack.m_iOK}`);
    append("sys", "approved — COMPLETE arrives when both sides approved");
  }));

btn("btnPvpCreate").addEventListener("click", () =>
  p5Action("create PvP room", async () => {
    if (!session) return;
    // lobby flow: enter the FREE channel first (sets this session's
    // listID=3) so the room lands in the browsable list no matter the
    // button click order (server stamps GetRoomListID() onto the room)
    session.client.sendEvent(ID.EGS_OPEN_PVP_ROOM_LIST_REQ);
    await session.client.recvUntil(ID.EGS_OPEN_PVP_ROOM_LIST_ACK);
    session.client.sendEvent(ID.EGS_CHANGE_PVP_ROOM_LIST_REQ, payloadOf((w) => w.u32(3)));
    await session.client.recvUntil(ID.EGS_CHANGE_PVP_ROOM_LIST_ACK);
    const req = defaultKEGS_CREATE_ROOM_REQ();
    req.m_bObserver = false;
    req.m_RoomInfo.m_RoomType = 0; // RT_PVP
    req.m_RoomInfo.m_RoomName = "duel";
    req.m_RoomInfo.m_iPVPChannelClass = 11; // PCC_PLAY
    req.m_RoomInfo.m_PVPGameType = 1;
    req.m_RoomInfo.m_WinKillNum = 5;
    req.m_RoomInfo.m_fPlayTime = 180;
    req.m_RoomInfo.m_MaxSlot = 4;
    session.client.sendEvent(ID.EGS_CREATE_ROOM_REQ, payloadOf((w) =>
      writeKEGS_CREATE_ROOM_REQ(w, req)));
    const ack = readKEGS_CREATE_ROOM_ACK(new Reader(
      (await session.client.recvUntil(ID.EGS_CREATE_ROOM_ACK)).payload.data));
    check("CREATE_ROOM RT_PVP", ack.m_iOK === 0 && ack.m_vecSlot.length === 1,
      `iOK=${ack.m_iOK} slots=${ack.m_vecSlot.length}`);
    append("sys", `pvp room ${ack.m_RoomInfo.m_RoomUID} created — peer can Refresh rooms`);
  }));

btn("btnPvpRooms").addEventListener("click", () =>
  p5Action("refresh rooms", async () => {
    if (!session) return;
    session.client.sendEvent(ID.EGS_ROOM_LIST_REQ, payloadOf((w) =>
      writeKEGS_ROOM_LIST_REQ(w, { m_nViewPage: 1, m_cPVPGameType: 0 })));
    const ack = readKEGS_ROOM_LIST_ACK(new Reader(
      (await session.client.recvUntil(ID.EGS_ROOM_LIST_ACK)).payload.data));
    const ids = ack.m_vRoomInfo.map((r: { m_RoomUID: bigint }) => r.m_RoomUID.toString()).join(", ");
    check("ROOM_LIST", ack.m_iOK === 0, `iOK=${ack.m_iOK}`);
    append("sys", `rooms (${ack.m_vRoomInfo.length}): ${ids || "—"}`);
  }));

btn("btnPvpChannels").addEventListener("click", () =>
  p5Action("pvp channels", async () => {
    if (!session) return;
    session.client.sendEvent(ID.EGS_OPEN_PVP_ROOM_LIST_REQ);
    const ack = readKEGS_OPEN_PVP_ROOM_LIST_ACK(new Reader(
      (await session.client.recvUntil(ID.EGS_OPEN_PVP_ROOM_LIST_ACK)).payload.data));
    check("OPEN_PVP_ROOM_LIST", ack.m_iOK === 0 && ack.m_vecChannel.length >= 1 &&
      ack.m_iConnectChannelID === 3,
      `iOK=${ack.m_iOK} channels=${ack.m_vecChannel.length} connect=${ack.m_iConnectChannelID}`);
    session.client.sendEvent(ID.EGS_CHANGE_PVP_ROOM_LIST_REQ, payloadOf((w) => w.u32(3)));
    await session.client.recvUntil(ID.EGS_CHANGE_PVP_ROOM_LIST_ACK);
    append("sys", `pvp channels: ${ack.m_vecChannel.length} — switched to channel 3`);
  }));

btn("btnPvpInvite").addEventListener("click", () =>
  p5Action("invite to PvP", async () => {
    if (!session) return;
    const peer = needPeer();
    session.client.sendEvent(ID.EGS_INVITE_PVP_ROOM_REQ, payloadOf((w) =>
      writeKEGS_INVITE_PVP_ROOM_REQ(w, { m_iUnitUID: peer.uid })));
    const ack = readKEGS_INVITE_PVP_ROOM_ACK(new Reader(
      (await session.client.recvUntil(ID.EGS_INVITE_PVP_ROOM_ACK)).payload.data));
    check("INVITE_PVP_ROOM", ack.m_iOK === 0 && ack.m_wstrNickName === peer.nick,
      `iOK=${ack.m_iOK} nick=${ack.m_wstrNickName}`);
  }));

setStatus("idle — press “Run field-entry chain”");
