// Shared field-entry chain (C2) — handshake → … → GET_MY_INVENTORY,
// the exact sequence every session needs before field/room/party actions.
// Used by e2e.ts + e2e_p5.ts (failure-counting check) and main.ts
// (throwing check + log lines).
import { GameClient } from "./client.js";
import { ID } from "./ids.js";
import { Reader, Writer, hex } from "./serializer.js";
import {
  readKEGS_CURRENT_TIME_ACK,
  readKEGS_CREATE_UNIT_ACK,
  readKEGS_FIELD_LOADING_COMPLETE_ACK,
  readKEGS_GET_MY_INVENTORY_ACK,
  readKEGS_GET_SERVER_SET_DATA_ACK,
  readKEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK,
  readKEGS_SELECT_SERVER_SET_ACK,
  readKEGS_SELECT_UNIT_1_NOT,
  readKEGS_SELECT_UNIT_2_NOT,
  readKEGS_SELECT_UNIT_ACK,
  readKEGS_STATE_CHANGE_FIELD_ACK,
  readKEGS_STATE_CHANGE_SERVER_SELECT_ACK,
  writeKEGS_CREATE_UNIT_REQ,
  writeKEGS_SELECT_UNIT_REQ,
  writeKEGS_SELECT_SERVER_SET_REQ,
  writeKEGS_STATE_CHANGE_FIELD_REQ,
} from "./wire.js";

// A1 wire truth: Config_HK_SERVICE.lua SetClientVersion_LUA("V4.0313.7")
// — what the original x2.exe puts in KEGS_CONNECT_REQ.m_wstrVersion
export const PROTOCOL_VERSION = "V4.0313.7";

export function payloadOf(build: (w: Writer) => void): { data: Uint8Array; compressed: boolean } {
  const w = new Writer();
  build(w);
  return { data: w.bytes(), compressed: false };
}

export interface EntryResult {
  nick: string;
  uid: bigint;
  /** unit exp/level as of entry (C5: fed to the real ExpTable.lua data) */
  exp: number;
  level: number;
  /** account uid from the VERIFY ack (fresh-account runs assert > 0) */
  accountUid: bigint;
  /** true when MY_UNIT came back empty and this entry ran CREATE_UNIT */
  createdUnit: boolean;
}

export interface EntryOptions {
  id: string;
  pw: string;
  /** nick used by CREATE_UNIT when the account has no unit yet */
  nick?: string;
  /** receives every assertion (e2e counts failures; the UI throws) */
  check(name: string, ok: boolean, detail?: string): void;
  /** extra INFO lines (slot=, unit exists, …); default drops them */
  info?(line: string): void;
  /** hexdump the MY_UNIT payload (e2e DUMP=1) */
  dumpMyUnit?: boolean;
}

export async function runEntryChain(client: GameClient, opts: EntryOptions): Promise<EntryResult> {
  const { check } = opts;
  const info = opts.info ?? (() => {});

  const hs = await client.handshake();
  check("handshake", hs.serverSPI > 0 && hs.localSPI > 0);

  client.heartbeat();
  const cack = await client.connect(PROTOCOL_VERSION);
  check("CONNECT iOK==0", cack.iOK === 0, `iOK=${cack.iOK}`);

  const vacc = await client.verify(opts.id, opts.pw);
  check("VERIFY iOK==0", vacc.iOK === 0, `iOK=${vacc.iOK}`);
  check("VERIFY AccountInfo.id matches", vacc.account.id === opts.id);
  const accountUid = vacc.account.userUID;

  // A1: right after the VERIFY ack the original GS sends ENX_USER_LOGIN_NOT
  // (ELG_REGISTER_USER_ACK path) -- it unlocks the shipped client's UDP
  // port-check gate (X2StateServerSelect:1116). Consume it here so it never
  // leaks into the strict SELECT_UNIT wait below.
  const enx = await client.recvAny();
  check("ENX_USER_LOGIN_NOT after VERIFY", enx.eventId === ID.ENX_USER_LOGIN_NOT,
    `eventId=${enx.eventId}`);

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
  if (opts.dumpMyUnit) {
    info(`DUMP MY_UNIT payload ${myu.payload.data.length}B: ${hex(myu.payload.data)}`);
  }
  const units = readKEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK(new Reader(myu.payload.data));
  check("MY_UNIT list iOK==0", units.m_iOK === 0, `iOK=${units.m_iOK}`);
  let unitUid = units.m_vecUnitInfo.length > 0 ? units.m_vecUnitInfo[0].m_nUnitUID : 0n;
  let nick = units.m_vecUnitInfo.length > 0 ? units.m_vecUnitInfo[0].m_wstrNickName : "";
  let exp = units.m_vecUnitInfo.length > 0 ? units.m_vecUnitInfo[0].m_iEXP : 0;
  let level = units.m_vecUnitInfo.length > 0 ? units.m_vecUnitInfo[0].m_ucLevel : 1;
  info(`slot=${units.m_nUnitSlot} units=${units.m_vecUnitInfo.length} firstUid=${unitUid}`);

  // ---- CREATE_UNIT when empty ----
  let createdUnit = false;
  if (unitUid === 0n) {
    createdUnit = true;
    const want = opts.nick ?? "WebVillager";
    client.sendEvent(ID.EGS_CREATE_UNIT_REQ,
      payloadOf((w) => writeKEGS_CREATE_UNIT_REQ(w, { m_wstrNickName: want, m_iClass: 2 })));
    const ca = await client.recvUntil(ID.EGS_CREATE_UNIT_ACK);
    const cAck = readKEGS_CREATE_UNIT_ACK(new Reader(ca.payload.data));
    check(`CREATE_UNIT(${want}) ok`, cAck.m_iOK === 0 && cAck.m_kUnitInfo.m_nUnitUID > 0n,
      `iOK=${cAck.m_iOK} uid=${cAck.m_kUnitInfo.m_nUnitUID} nick=${cAck.m_kUnitInfo.m_wstrNickName}`);
    unitUid = cAck.m_kUnitInfo.m_nUnitUID;
    nick = cAck.m_kUnitInfo.m_wstrNickName;
    exp = cAck.m_kUnitInfo.m_iEXP;
    level = cAck.m_kUnitInfo.m_ucLevel;
  } else {
    info(`unit exists (${unitUid}), skipping CREATE_UNIT`);
  }

  // ---- SELECT_UNIT: drain NOT_1..NOT_5 then ACK ----
  client.sendEvent(ID.EGS_SELECT_UNIT_REQ,
    payloadOf((w) => writeKEGS_SELECT_UNIT_REQ(w, { m_iUnitUID: unitUid, m_setCodeEventScriptID: [] })));
  let notCount = 0;
  let selectIOk = -1;
  // Phase 8: capture NOT_1/NOT_2 content (skill page + spirit / quest 13)
  let skillPages = -1;
  let equippedSkill = -1;
  let spirit = -1;
  let spiritMax = -1;
  let quest13Clear0 = -1;
  for (let i = 0; i < 16; i++) {
    const ev = await client.recvAny();
    if (ev.eventId >= ID.EGS_SELECT_UNIT_1_NOT && ev.eventId <= ID.EGS_SELECT_UNIT_5_NOT) {
      notCount++;
      if (ev.eventId === ID.EGS_SELECT_UNIT_1_NOT) {
        const n1 = readKEGS_SELECT_UNIT_1_NOT(new Reader(ev.payload.data));
        skillPages = n1.m_vecUserSkillPageData.length;
        equippedSkill = skillPages > 0
          ? n1.m_vecUserSkillPageData[0].m_aEquippedSkill[0].m_iSkillID
          : -1;
        spirit = n1.m_kUnitInfo.m_iSpirit;
        spiritMax = n1.m_kUnitInfo.m_iSpiritMax;
      } else if (ev.eventId === ID.EGS_SELECT_UNIT_2_NOT) {
        const n2 = readKEGS_SELECT_UNIT_2_NOT(new Reader(ev.payload.data));
        const q13 = n2.m_vecQuest.find((q) => q.m_iID === 13);
        quest13Clear0 = q13 && q13.m_vecSubQuestInstance.length > 0
          ? q13.m_vecSubQuestInstance[0].m_ucClearData
          : -1;
      }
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
  // gup_create_unit parity: one skill page, class starting skill in slot01,
  // spirit seeded (max = SpiritTable MAX_SPIRIT), quest 13 ClearData0 = 1.
  check("NOT_1 carries one skill page", skillPages === 1, `pages=${skillPages}`);
  check("NOT_1 slot01 holds the class starting skill",
    equippedSkill > 0, `skill=${equippedSkill}`);
  check("NOT_1 UnitInfo spirit seeded with MAX_SPIRIT",
    spirit > 0 && spiritMax === 4800, `spirit=${spirit} max=${spiritMax}`);
  check("NOT_2 quest 13 ClearData0 = 1", quest13Clear0 === 1,
    `clear0=${quest13Clear0}`);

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

  return { nick, uid: unitUid, exp, level, accountUid, createdUnit };
}
