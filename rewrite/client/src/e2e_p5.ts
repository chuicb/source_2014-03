// C4 node E2E — P5 party / trade / pvp flows with TWO sessions, mirroring
// rewrite/testclient Test_P5_PartyTradePvp (PORTING.md Phase 5).
// Raw TCP by default; WS_URL=ws://… runs both sessions over the ws bridge.
//
// accounts: webuser1 (WebVillager) + webuser2 (WebVillager2, created by the
// entry chain on first run). Unit level/ed are seeded through node:sqlite
// exactly like the testclient's P5_SqlExec (march_exptable lv3 = 1900 exp).
import { createConnection, Socket } from "node:net";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GameClient, LogLine } from "./proto/client.js";
import { ID } from "./proto/ids.js";
import { Reader, Writer } from "./proto/serializer.js";
import { payloadOf, runEntryChain } from "./proto/entry.js";
import {
  defaultKCreatePartyInfo,
  defaultKEGS_CREATE_ROOM_REQ,
  readKPacketOK,
  readKEGS_CREATE_ROOM_ACK,
  readKEGS_CREATE_TRADE_NOT,
  readKEGS_INVITE_PARTY_NOT,
  readKEGS_INVITE_PVP_ROOM_ACK,
  readKEGS_JOIN_PARTY_NOT,
  readKEGS_OPEN_PVP_ROOM_LIST_ACK,
  readKEGS_PARTY_GAME_START_NOT,
  readKEGS_PARTY_GAME_START_OPINION_CHECK_NOT,
  readKEGS_QUICK_START_DUNGEON_GAME_ACK,
  readKEGS_STATE_CHANGE_GAME_START_NOT,
  readKEGS_ROOM_LIST_ACK,
  readKEGS_TRADE_COMPLETE_NOT,
  writeKEGS_CHANGE_READY_REQ,
  writeKEGS_CREATE_ROOM_REQ,
  writeKEGS_GAME_LOADING_REQ,
  writeKEGS_INVITE_PARTY_REPLY_NOT,
  writeKEGS_INVITE_PARTY_REQ,
  writeKEGS_INVITE_PVP_ROOM_REQ,
  writeKEGS_PARTY_CHANGE_DUNGEON_REQ,
  writeKEGS_PARTY_CHANGE_READY_REQ,
  writeKEGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT,
  writeKEGS_QUICK_START_DUNGEON_GAME_REQ,
  writeKEGS_REQUEST_TRADE_REPLY_NOT,
  writeKEGS_REQUEST_TRADE_REQ,
  writeKEGS_ROOM_LIST_REQ,
  writeKEGS_STATE_CHANGE_GAME_START_REQ,
  writeKEGS_UPDATE_TRADE_ED_REQ,
} from "./proto/wire.js";

const HOST = process.env.GS_HOST ?? "127.0.0.1";
const PORT = Number(process.env.GS_PORT ?? 9410);

const ACC_A = process.env.E2E_ID ?? "webuser1";
const PW_A = process.env.E2E_PW ?? "webpass1";
const ACC_B = process.env.E2E_ID_B ?? "webuser2";
const PW_B = process.env.E2E_PW_B ?? "webpass2";
const NICK_A = "WebVillager";
const NICK_B = "WebVillager2";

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

interface Session {
  client: GameClient;
  close: () => void;
  nick: string;
  uid: bigint;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** one transport + strict entry chain; the transport is torn down if the
 *  entry fails so a retry never leaks a half-open session (a leaked session
 *  is exactly what the next VERIFY reports as ERR_VERIFY_00 dup-login). */
async function openSessionOnce(id: string, pw: string, nick: string): Promise<Session> {
  const wsUrl = process.env.WS_URL;
  let client: GameClient;
  let close: () => void;
  if (wsUrl) {
    const ws = new WebSocket(wsUrl);
    ws.binaryType = "arraybuffer";
    await new Promise<void>((res, rej) => {
      ws.addEventListener("open", () => res(), { once: true });
      ws.addEventListener("error", () => rej(new Error("ws connect failed")), { once: true });
    });
    client = new GameClient({ send: (b) => ws.send(b) }, log);
    ws.addEventListener("message", (ev) => client.feed(new Uint8Array(ev.data as ArrayBuffer)));
    close = () => ws.close();
  } else {
    const sock: Socket = createConnection({ host: HOST, port: PORT });
    sock.setNoDelay(true);
    await new Promise<void>((res, rej) => {
      sock.once("connect", () => res());
      sock.once("error", rej);
    });
    client = new GameClient({ send: (b) => sock.write(Buffer.from(b)) }, log);
    sock.on("data", (d) => client.feed(new Uint8Array(d)));
    sock.on("error", (e) => {
      console.error("socket error:", e.message);
      process.exit(1);
    });
    close = () => sock.end();
  }
  try {
    const entry = await runEntryChain(client, {
      id, pw, nick,
      check: (name, ok, detail) => {
        if (!ok) throw new Error(`${name}${detail ? ` — ${detail}` : ""}`);
      },
    });
    return { client, close, nick: entry.nick, uid: entry.uid };
  } catch (e) {
    close();
    await sleep(200); // let the server finish tearing the failed session down
    throw e;
  }
}

/** settle + retry around openSessionOnce: rapid back-to-back logins can hit
 *  ERR_VERIFY_00 (dup login) while the previous session is still closing. */
async function openSession(id: string, pw: string, nick: string): Promise<Session> {
  let lastErr: unknown = new Error("openSession never ran");
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      return await openSessionOnce(id, pw, nick);
    } catch (e) {
      lastErr = e;
      const msg = e instanceof Error ? e.message : String(e);
      console.log(`  (entry ${id} attempt ${attempt}/5 failed: ${msg})`);
      await sleep(400 * attempt);
    }
  }
  throw lastErr;
}

function seed(): void {
  const dbPath = resolve(process.cwd(), process.env.DB_PATH ?? "../elsword.db");
  const db = new DatabaseSync(dbPath);
  // march_exptable: lv3 starts at 1900 exp — the PVP-list gate; starting ED
  // for the trade sub-test (same statements as testclient P5_SqlExec)
  db.exec(`UPDATE units SET exp=1900, ed=1000 WHERE nick='${NICK_A}'`);
  db.exec(`UPDATE units SET exp=1900, ed=500 WHERE nick='${NICK_B}'`);
  db.close();
}

function sqliteEd(nick: string): number {
  const dbPath = resolve(process.cwd(), process.env.DB_PATH ?? "../elsword.db");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const row = db.prepare("SELECT ed FROM units WHERE nick = ?").get(nick) as { ed: number } | undefined;
  db.close();
  return row?.ed ?? -1;
}

async function main(): Promise<void> {
  console.log(`[C4 e2e:p5] party + trade + pvp — two sessions (${ACC_A} / ${ACC_B})`);
  const guard = setTimeout(() => {
    console.error("[C4 e2e:p5] TIMEOUT waiting for a packet");
    process.exit(3);
  }, 120_000);

  // ================= P5a: party invite → join → quick start → play ==========
  console.log("[P5a] party lifecycle");
  {
    const a = await openSession(ACC_A, PW_A, NICK_A);
    const b = await openSession(ACC_B, PW_B, NICK_B);
    check("P5a both sessions in field", a.uid > 0n && b.uid > 0n && a.uid !== b.uid,
      `uidA=${a.uid} uidB=${b.uid}`);
    seed();

    // --- invite (A creates the party on first invite) ---
    a.client.sendEvent(ID.EGS_INVITE_PARTY_REQ, payloadOf((w) =>
      writeKEGS_INVITE_PARTY_REQ(w, {
        m_iReceiverUID: b.uid,
        m_wstrNickName: b.nick,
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
    const ia = readKPacketOK(new Reader((await a.client.recvUntil(ID.EGS_INVITE_PARTY_ACK)).payload.data));
    check("P5a INVITE_PARTY_ACK iOK==0", ia.m_iOK === 0, `iOK=${ia.m_iOK}`);
    const invNot = readKEGS_INVITE_PARTY_NOT(
      new Reader((await b.client.recvUntil(ID.EGS_INVITE_PARTY_NOT)).payload.data));
    const partyUID = invNot.m_iPartyUID;
    check("P5a INVITE_PARTY_NOT host==A",
      partyUID > 0n && invNot.m_iHostUnitUID === a.uid,
      `party=${partyUID} host=${invNot.m_iHostUnitUID}`);

    // --- accept: both sides get JOIN_PARTY_NOT (2 users) ---
    b.client.sendEvent(ID.EGS_INVITE_PARTY_REPLY_NOT, payloadOf((w) =>
      writeKEGS_INVITE_PARTY_REPLY_NOT(w, {
        m_iPartyUID: partyUID,
        m_iHostUnitUID: a.uid,
        m_cReplyReason: 0, // RR_ACCEPT
      })));
    const ja = readKEGS_JOIN_PARTY_NOT(
      new Reader((await a.client.recvUntil(ID.EGS_JOIN_PARTY_NOT)).payload.data));
    const jb = readKEGS_JOIN_PARTY_NOT(
      new Reader((await b.client.recvUntil(ID.EGS_JOIN_PARTY_NOT)).payload.data));
    check("P5a JOIN_PARTY_NOT 2 users both sides",
      ja.m_vecPartyUserInfo.length === 2 && jb.m_vecPartyUserInfo.length === 2,
      `A=${ja.m_vecPartyUserInfo.length} B=${jb.m_vecPartyUserInfo.length}`);

    // --- host-only / guest-only error paths (NetError codes) ---
    a.client.sendEvent(ID.EGS_PARTY_CHANGE_READY_REQ, payloadOf((w) =>
      writeKEGS_PARTY_CHANGE_READY_REQ(w, { m_bReady: true })));
    const hostReady = readKPacketOK(new Reader((await a.client.recvUntil(ID.EGS_PARTY_CHANGE_READY_ACK)).payload.data));
    check("P5a host READY -> ERR_PARTY_32 (231)", hostReady.m_iOK === 231,
      `iOK=${hostReady.m_iOK}`);

    b.client.sendEvent(ID.EGS_PARTY_CHANGE_DUNGEON_REQ, payloadOf((w) =>
      writeKEGS_PARTY_CHANGE_DUNGEON_REQ(w, {
        m_iDungeonID: 30041, m_DifficultyLevel: 0, m_cDungeonMode: 0,
      })));
    const guestDiff = readKPacketOK(new Reader((await b.client.recvUntil(ID.EGS_PARTY_CHANGE_DUNGEON_ACK)).payload.data));
    check("P5a guest CHANGE_DUNGEON -> 225", guestDiff.m_iOK === 225, `iOK=${guestDiff.m_iOK}`);

    // --- guest ready toggle (NOT to both) ---
    b.client.sendEvent(ID.EGS_PARTY_CHANGE_READY_REQ, payloadOf((w) =>
      writeKEGS_PARTY_CHANGE_READY_REQ(w, { m_bReady: true })));
    await b.client.recvUntil(ID.EGS_PARTY_CHANGE_READY_NOT);
    await a.client.recvUntil(ID.EGS_PARTY_CHANGE_READY_NOT);
    check("P5a guest READY NOT to both", true);

    // --- host changes the dungeon (ACK + NOT both sides) ---
    a.client.sendEvent(ID.EGS_PARTY_CHANGE_DUNGEON_REQ, payloadOf((w) =>
      writeKEGS_PARTY_CHANGE_DUNGEON_REQ(w, {
        m_iDungeonID: 30040, m_DifficultyLevel: 0, m_cDungeonMode: 0,
      })));
    await a.client.recvUntil(ID.EGS_PARTY_CHANGE_DUNGEON_ACK);
    await a.client.recvUntil(ID.EGS_PARTY_CHANGE_DUNGEON_NOT);
    await b.client.recvUntil(ID.EGS_PARTY_CHANGE_DUNGEON_NOT);
    check("P5a host CHANGE_DUNGEON ACK+NOT", true);

    // --- host op: GET_ITEM_TYPE (raw char payload) ---
    a.client.sendEvent(ID.EGS_PARTY_CHANGE_GET_ITEM_TYPE_REQ, payloadOf((w) => w.i8(2)));
    await a.client.recvUntil(ID.EGS_PARTY_CHANGE_GET_ITEM_TYPE_ACK);
    await a.client.recvUntil(ID.EGS_PARTY_CHANGE_GET_ITEM_TYPE_NOT);
    await b.client.recvUntil(ID.EGS_PARTY_CHANGE_GET_ITEM_TYPE_NOT);
    check("P5a GET_ITEM_TYPE ACK+NOT", true);

    // --- quick start → opinion poll → both accept → room opens ---
    a.client.sendEvent(ID.EGS_QUICK_START_DUNGEON_GAME_REQ, payloadOf((w) =>
      writeKEGS_QUICK_START_DUNGEON_GAME_REQ(w, {
        m_iDungeonID: 30040, m_DifficultyLevel: 0, m_cGetItemType: 1, m_cDungeonMode: 0,
      })));
    const qs = readKEGS_QUICK_START_DUNGEON_GAME_ACK(
      new Reader((await a.client.recvUntil(ID.EGS_QUICK_START_DUNGEON_GAME_ACK)).payload.data));
    check("P5a QUICK_START_ACK iOK==0", qs.m_iOK === 0, `iOK=${qs.m_iOK}`);

    const oa = readKEGS_PARTY_GAME_START_OPINION_CHECK_NOT(
      new Reader((await a.client.recvUntil(ID.EGS_PARTY_GAME_START_OPINION_CHECK_NOT)).payload.data));
    await b.client.recvUntil(ID.EGS_PARTY_GAME_START_OPINION_CHECK_NOT);
    check("P5a OPINION_CHECK_NOT dungeon=30040 both", oa.m_iDungeonID === 30040,
      `dungeon=${oa.m_iDungeonID}`);

    const opinion = payloadOf((w) =>
      writeKEGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT(w, { m_bAccept: true, m_iReason: 0 }));
    a.client.sendEvent(ID.EGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT, opinion);
    b.client.sendEvent(ID.EGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT, opinion);

    const pgsa = readKEGS_PARTY_GAME_START_NOT(
      new Reader((await a.client.recvUntil(ID.EGS_PARTY_GAME_START_NOT)).payload.data));
    await b.client.recvUntil(ID.EGS_PARTY_GAME_START_NOT);
    check("P5a PARTY_GAME_START_NOT 2 slots WAIT dungeon=30040",
      pgsa.m_vecSlot.length === 2 && pgsa.m_RoomInfo.m_RoomState === 3
        && pgsa.m_RoomInfo.m_iDungeonID === 30040,
      `slots=${pgsa.m_vecSlot.length} state=${pgsa.m_RoomInfo.m_RoomState} dungeon=${pgsa.m_RoomInfo.m_iDungeonID}`);

    // --- handoff into the P4 room chain (host starts, both loading) ---
    a.client.sendEvent(ID.EGS_STATE_CHANGE_GAME_START_REQ, payloadOf((w) =>
      writeKEGS_STATE_CHANGE_GAME_START_REQ(w, { m_sWorldID: 63, m_iDungeonID: 30040 })));
    await a.client.recvUntil(ID.EGS_STATE_CHANGE_GAME_START_ACK);
    const gsn = readKEGS_STATE_CHANGE_GAME_START_NOT(
      new Reader((await a.client.recvUntil(ID.EGS_STATE_CHANGE_GAME_START_NOT)).payload.data));
    await b.client.recvUntil(ID.EGS_STATE_CHANGE_GAME_START_NOT);
    check("P5a GAME_START NOT 2 slots", gsn.m_vecSlot.length === 2,
      `slots=${gsn.m_vecSlot.length}`);

    const loading = payloadOf((w) =>
      writeKEGS_GAME_LOADING_REQ(w, { m_iLoadingProgress: 100, m_iUnitLevel: 3 }));
    a.client.sendEvent(ID.EGS_GAME_LOADING_REQ, loading);
    b.client.sendEvent(ID.EGS_GAME_LOADING_REQ, loading);
    await a.client.recvUntil(ID.EGS_PLAY_START_NOT);
    await b.client.recvUntil(ID.EGS_PLAY_START_NOT);
    check("P5a PLAY_START both sessions", true);

    a.close();
    b.close();
  }

  // ================= P5b: personal trade with real ED transfer ==============
  console.log("[P5b] trade (ED)");
  {
    const a = await openSession(ACC_A, PW_A, NICK_A);
    const b = await openSession(ACC_B, PW_B, NICK_B);
    check("P5b both sessions in field", a.uid > 0n && b.uid > 0n, `uidA=${a.uid} uidB=${b.uid}`);
    seed(); // re-seed: P5b asserts exact post-trade ED

    // --- request / accept ---
    a.client.sendEvent(ID.EGS_REQUEST_TRADE_REQ, payloadOf((w) =>
      writeKEGS_REQUEST_TRADE_REQ(w, { m_iUnitUID: b.uid })));
    const rt = readKPacketOK(new Reader((await a.client.recvUntil(ID.EGS_REQUEST_TRADE_ACK)).payload.data));
    check("P5b REQUEST_TRADE_ACK iOK==0", rt.m_iOK === 0, `iOK=${rt.m_iOK}`);
    await b.client.recvUntil(ID.EGS_REQUEST_TRADE_NOT);

    b.client.sendEvent(ID.EGS_REQUEST_TRADE_REPLY_NOT, payloadOf((w) =>
      writeKEGS_REQUEST_TRADE_REPLY_NOT(w, { m_iReceiverUID: a.uid, m_bAccept: true })));
    const ctA = readKEGS_CREATE_TRADE_NOT(
      new Reader((await a.client.recvUntil(ID.EGS_CREATE_TRADE_NOT)).payload.data));
    await b.client.recvUntil(ID.EGS_CREATE_TRADE_NOT);
    await a.client.recvUntil(ID.EGS_TRADE_USER_INFO_NOT);
    await b.client.recvUntil(ID.EGS_TRADE_USER_INFO_NOT);
    check("P5b CREATE_TRADE + USER_INFO both sides", ctA.m_iTradeUID > 0n,
      `trade=${ctA.m_iTradeUID}`);

    // --- ED offers (A 1000→100, B 500→50, overflow refused) ---
    a.client.sendEvent(ID.EGS_UPDATE_TRADE_ED_REQ, payloadOf((w) =>
      writeKEGS_UPDATE_TRADE_ED_REQ(w, { m_iED: 100 })));
    await a.client.recvUntil(ID.EGS_UPDATE_TRADE_ED_ACK);
    await a.client.recvUntil(ID.EGS_UPDATE_TRADE_ED_NOT);
    await b.client.recvUntil(ID.EGS_UPDATE_TRADE_ED_NOT);
    check("P5b A ED offer 100", true);

    b.client.sendEvent(ID.EGS_UPDATE_TRADE_ED_REQ, payloadOf((w) =>
      writeKEGS_UPDATE_TRADE_ED_REQ(w, { m_iED: 50 })));
    await b.client.recvUntil(ID.EGS_UPDATE_TRADE_ED_ACK);
    await b.client.recvUntil(ID.EGS_UPDATE_TRADE_ED_NOT);
    await a.client.recvUntil(ID.EGS_UPDATE_TRADE_ED_NOT);
    check("P5b B ED offer 50", true);

    a.client.sendEvent(ID.EGS_UPDATE_TRADE_ED_REQ, payloadOf((w) =>
      writeKEGS_UPDATE_TRADE_ED_REQ(w, { m_iED: 99999 })));
    const overflow = readKPacketOK(new Reader((await a.client.recvUntil(ID.EGS_UPDATE_TRADE_ED_ACK)).payload.data));
    check("P5b ED overflow -> ERR_TRADE_06 (263)", overflow.m_iOK === 263, `iOK=${overflow.m_iOK}`);

    // --- offer + approve on both sides → COMPLETE with new ED ---
    a.client.sendEvent(ID.EGS_OFFER_TRADE_REQ);
    await a.client.recvUntil(ID.EGS_OFFER_TRADE_ACK);
    await a.client.recvUntil(ID.EGS_OFFER_TRADE_NOT);
    await b.client.recvUntil(ID.EGS_OFFER_TRADE_NOT);
    check("P5b A OFFER ACK+NOT", true);

    b.client.sendEvent(ID.EGS_OFFER_TRADE_REQ);
    await b.client.recvUntil(ID.EGS_OFFER_TRADE_ACK);
    await b.client.recvUntil(ID.EGS_OFFER_TRADE_NOT);
    await a.client.recvUntil(ID.EGS_OFFER_TRADE_NOT);
    check("P5b B OFFER ACK+NOT", true);

    a.client.sendEvent(ID.EGS_APPROVE_TRADE_REQ);
    await a.client.recvUntil(ID.EGS_APPROVE_TRADE_ACK);
    await a.client.recvUntil(ID.EGS_APPROVE_TRADE_NOT);
    await b.client.recvUntil(ID.EGS_APPROVE_TRADE_NOT);
    check("P5b A APPROVE ACK+NOT", true);

    b.client.sendEvent(ID.EGS_APPROVE_TRADE_REQ);
    await b.client.recvUntil(ID.EGS_APPROVE_TRADE_ACK);
    await b.client.recvUntil(ID.EGS_APPROVE_TRADE_NOT);
    const compA = readKEGS_TRADE_COMPLETE_NOT(
      new Reader((await a.client.recvUntil(ID.EGS_TRADE_COMPLETE_NOT)).payload.data));
    const compB = readKEGS_TRADE_COMPLETE_NOT(
      new Reader((await b.client.recvUntil(ID.EGS_TRADE_COMPLETE_NOT)).payload.data));
    check("P5b COMPLETE: A=950 (1000-100+50)", compA.m_iED === 950, `ed=${compA.m_iED}`);
    check("P5b COMPLETE: B=550 (500-50+100)", compB.m_iED === 550, `ed=${compB.m_iED}`);

    a.close();
    b.close();

    check("P5b sqlite A ed=950", sqliteEd(NICK_A) === 950, `ed=${sqliteEd(NICK_A)}`);
    check("P5b sqlite B ed=550", sqliteEd(NICK_B) === 550, `ed=${sqliteEd(NICK_B)}`);
  }

  // ================= P5c: RT_PVP create + room list + invite ================
  console.log("[P5c] pvp room list + invite");
  {
    const a = await openSession(ACC_A, PW_A, NICK_A);
    const b = await openSession(ACC_B, PW_B, NICK_B);
    check("P5c both sessions in field", a.uid > 0n && b.uid > 0n, `uidA=${a.uid} uidB=${b.uid}`);
    seed(); // level-3 gate for OPEN_PVP_ROOM_LIST

    // --- OPEN_PVP first: the real lobby flow channels both sessions
    // (PLAY id=5 + FREE id=3, connect=3 auto-selects listID=3) ---
    const openChannels = async (c: typeof a, who: string) => {
      c.client.sendEvent(ID.EGS_OPEN_PVP_ROOM_LIST_REQ);
      const pc = readKEGS_OPEN_PVP_ROOM_LIST_ACK(
        new Reader((await c.client.recvUntil(ID.EGS_OPEN_PVP_ROOM_LIST_ACK)).payload.data));
      const free = pc.m_vecChannel.find((ch) => ch.m_iChannelID === 3 &&
        ch.m_cPVPChannelClass === 9 /* PCC_FREE */ && ch.m_iMaxRating === 100000000);
      const play = pc.m_vecChannel.find((ch) => ch.m_iChannelID === 5 &&
        ch.m_cPVPChannelClass === 11 /* PCC_PLAY */);
      check(`P5c OPEN_PVP ${who} channels [PLAY5, FREE3] connect=3`,
        pc.m_iOK === 0 && pc.m_vecChannel.length === 2 &&
        pc.m_iConnectChannelID === 3 && !!free && !!play,
        `iOK=${pc.m_iOK} ch=${pc.m_vecChannel.length} connect=${pc.m_iConnectChannelID}`);
    };
    await openChannels(a, "A");
    await openChannels(b, "B");

    // --- CREATE_ROOM RT_PVP (real multi-slot path) ---
    const createReq = defaultKEGS_CREATE_ROOM_REQ();
    createReq.m_bObserver = false;
    createReq.m_RoomInfo.m_RoomType = 0; // RT_PVP
    createReq.m_RoomInfo.m_RoomName = "duel";
    createReq.m_RoomInfo.m_iPVPChannelClass = 11; // PCC_PLAY (skips win-kill)
    createReq.m_RoomInfo.m_PVPGameType = 1;
    createReq.m_RoomInfo.m_WinKillNum = 5;
    createReq.m_RoomInfo.m_fPlayTime = 180;
    createReq.m_RoomInfo.m_MaxSlot = 4;
    a.client.sendEvent(ID.EGS_CREATE_ROOM_REQ, payloadOf((w) =>
      writeKEGS_CREATE_ROOM_REQ(w, createReq)));
    const cr = readKEGS_CREATE_ROOM_ACK(
      new Reader((await a.client.recvUntil(ID.EGS_CREATE_ROOM_ACK)).payload.data));
    const roomUID = cr.m_RoomInfo.m_RoomUID;
    check("P5c CREATE_ROOM RT_PVP iOK, 1 slot, uid",
      cr.m_iOK === 0 && cr.m_vecSlot.length === 1 && roomUID > 0n,
      `iOK=${cr.m_iOK} slots=${cr.m_vecSlot.length} room=${roomUID}`);

    // --- ROOM_LIST pages the new room in (same channel, game-type bucket:
    // the room is PGT_TEAM_DEATH=1, so a TEAM tab must not show it) ---
    const listPage = async (gameType: number) => {
      b.client.sendEvent(ID.EGS_ROOM_LIST_REQ, payloadOf((w) =>
        writeKEGS_ROOM_LIST_REQ(w, { m_nViewPage: 1, m_cPVPGameType: gameType })));
      return readKEGS_ROOM_LIST_ACK(
        new Reader((await b.client.recvUntil(ID.EGS_ROOM_LIST_ACK)).payload.data));
    };
    const rl1 = await listPage(1);
    const found = rl1.m_vRoomInfo.some((r) => r.m_RoomUID === roomUID);
    check("P5c ROOM_LIST (PGT_TEAM_DEATH) contains the room",
      found && rl1.m_nTotalPage >= 1,
      `found=${found} pages=${rl1.m_nTotalPage} rooms=${rl1.m_vRoomInfo.length}`);
    const rl0 = await listPage(0);
    const foundTeam = rl0.m_vRoomInfo.some((r) => r.m_RoomUID === roomUID);
    check("P5c ROOM_LIST (PGT_TEAM) filters the room out",
      !foundTeam, `found=${foundTeam}`);

    // --- channel switch validation: unknown id -> ERR_CHANNEL_04 (43) ---
    b.client.sendEvent(ID.EGS_CHANGE_PVP_ROOM_LIST_REQ, payloadOf((w) => w.u32(9999)));
    const chBad = readKPacketOK(new Reader(
      (await b.client.recvUntil(ID.EGS_CHANGE_PVP_ROOM_LIST_ACK)).payload.data));
    check("P5c CHANGE_PVP unknown channel -> 43",
      chBad.m_iOK === 43, `iOK=${chBad.m_iOK}`);

    b.client.sendEvent(ID.EGS_CHANGE_PVP_ROOM_LIST_REQ, payloadOf((w) => w.u32(3)));
    await b.client.recvUntil(ID.EGS_CHANGE_PVP_ROOM_LIST_ACK);
    check("P5c CHANGE_PVP_ROOM_LIST ACK", true);

    // --- room owner invites the field player ---
    a.client.sendEvent(ID.EGS_INVITE_PVP_ROOM_REQ, payloadOf((w) =>
      writeKEGS_INVITE_PVP_ROOM_REQ(w, { m_iUnitUID: b.uid })));
    const ip = readKEGS_INVITE_PVP_ROOM_ACK(
      new Reader((await a.client.recvUntil(ID.EGS_INVITE_PVP_ROOM_ACK)).payload.data));
    check("P5c INVITE_PVP_ROOM_ACK nick==WebVillager2",
      ip.m_iOK === 0 && ip.m_wstrNickName === NICK_B,
      `iOK=${ip.m_iOK} nick=${ip.m_wstrNickName}`);
    await b.client.recvUntil(ID.EGS_INVITE_PVP_ROOM_NOT);
    check("P5c B INVITE_PVP_ROOM_NOT", true);

    a.close();
    b.close();
  }

  clearTimeout(guard);
  if (failures) {
    console.log(`\n[C4 e2e:p5] ${failures} check(s) FAILED`);
    process.exit(1);
  }
  console.log("\n[C4 e2e:p5] all checks passed — party + trade + pvp green");
}

main().catch((e) => {
  console.error(`[C4 e2e:p5] error: ${e instanceof Error ? e.stack : e}`);
  process.exit(1);
});
