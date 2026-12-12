// C6 node E2E — field presence + unit sync with TWO sessions (mirrors the
// KField join/leave + FIELD_UNIT_SYNC relay implemented in session.cpp).
// Raw TCP by default; WS_URL=ws://… runs both sessions over the ws bridge.
//
//   1. A enters the field alone.
//   2. B enters -> A receives CHANGE_USER_LIST_IN_SECTOR_NOT with B's
//      KFieldUserInfo; B receives the list with A's info.
//   3. B pushes FIELD_UNIT_SYNC_DATA_NOT -> A receives BROAD_NOT (uid+pos).
//   4. B disconnects -> A receives CHANGE_USER_LIST_IN_SECTOR_NOT with
//      B's uid in m_vecDelUserList.
import { createConnection, Socket } from "node:net";
import { GameClient, LogLine } from "./proto/client.js";
import { ID } from "./proto/ids.js";
import { Reader, Writer } from "./proto/serializer.js";
import { payloadOf, runEntryChain } from "./proto/entry.js";
import {
  defaultKEGS_FIELD_UNIT_SYNC_DATA_NOT,
  readKEGS_CHANGE_USER_LIST_IN_SECTOR_NOT,
  readKEGS_FIELD_UNIT_SYNC_DATA_BROAD_NOT,
  readKEGS_GET_CHANNEL_LIST_ACK,
  writeKEGS_FIELD_UNIT_SYNC_DATA_NOT,
} from "./proto/wire.js";

const HOST = process.env.GS_HOST ?? "127.0.0.1";
const PORT = Number(process.env.GS_PORT ?? 9410);
const WS_URL = process.env.WS_URL ?? "";

const ACC_A = process.env.E2E_ID ?? "webuser1";
const PW_A = process.env.E2E_PW ?? "webpass1";
const ACC_B = process.env.E2E_ID_B ?? "webuser2";
const PW_B = process.env.E2E_PW_B ?? "webpass2";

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
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Session {
  client: GameClient;
  close: () => void;
  uid: bigint;
  nick: string;
}

async function openSessionOnce(id: string, pw: string, nick: string): Promise<Session> {
  // same transport construction as e2e_p5 (proven on TCP + the ws bridge)
  let client: GameClient;
  let close: () => void;
  const wsUrl = WS_URL;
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
      id,
      pw,
      nick,
      check: (name, ok, detail) => {
        if (!ok) throw new Error(`${name}${detail ? ` — ${detail}` : ""}`);
      },
      info: (line) => {
        if (process.env.VERBOSE) console.log(`    ${line}`);
      },
    });
    return { client, close, nick: entry.nick, uid: entry.uid };
  } catch (e) {
    close();
    await sleep(200);
    throw e;
  }
}

/** settle + retry (dup-login race on rapid re-login, same as e2e_p5) */
async function openSession(id: string, pw: string, nick: string): Promise<Session> {
  let lastErr: Error | null = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      return await openSessionOnce(id, pw, nick);
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      console.log(`  (entry attempt ${attempt}/5 failed: ${lastErr.message})`);
      await sleep(400 * attempt);
    }
  }
  throw lastErr ?? new Error("openSession failed");
}

async function main(): Promise<void> {
  console.log(`[C6 e2e] field presence + unit sync (transport=${WS_URL ? "ws" : "tcp"})`);

  // 1. A enters the field
  const a = await openSession(ACC_A, PW_A, "WebVillager");
  console.log(`  A in field uid=${a.uid}`);

  // in-field minimap refresh: EGS_GET_CHANNEL_LIST_REQ (S_FIELD_MAP gate,
  // GSUserSession:3464) -> ACK with the channel list (Phase-3 gap closed)
  a.client.sendEvent(ID.EGS_GET_CHANNEL_LIST_REQ);
  const chAck = await a.client.recvUntil(ID.EGS_GET_CHANNEL_LIST_ACK, 8000);
  {
    const pkt = readKEGS_GET_CHANNEL_LIST_ACK(new Reader(chAck.payload.data));
    check(
      "field GET_CHANNEL_LIST ACK has the channel",
      pkt.m_iServerGroupID === 0 && pkt.m_vecChannelInfo.length >= 1,
      `group=${pkt.m_iServerGroupID} channels=${pkt.m_vecChannelInfo.length}`,
    );
    if (pkt.m_vecChannelInfo.length >= 1) {
      const ch0 = pkt.m_vecChannelInfo[0];
      check(
        "channel entry carries ip/port",
        ch0.m_iChannelID >= 1 && ch0.m_wstrIP.length > 0 && ch0.m_usMasterPort > 0,
        `ch=${ch0.m_iChannelID} ip=${ch0.m_wstrIP} port=${ch0.m_usMasterPort}`,
      );
    }
  }

  // waiter for B's arrival notification (registered before B joins)
  const aSeesB = a.client.recvUntil(ID.EGS_CHANGE_USER_LIST_IN_SECTOR_NOT, 10000);

  // 2. B enters -> both sides exchange CHANGE_USER_LIST_IN_SECTOR_NOT
  const b = await openSession(ACC_B, PW_B, "WebVillager2");
  console.log(`  B in field uid=${b.uid}`);

  // the CHANGE can land while the entry chain is still awaiting
  // GET_MY_INVENTORY_ACK — recvUntil now re-queues skips, so a plain hunt
  // finds it either way
  const bSeesA = await b.client.recvUntil(ID.EGS_CHANGE_USER_LIST_IN_SECTOR_NOT, 8000);
  {
    const pkt = readKEGS_CHANGE_USER_LIST_IN_SECTOR_NOT(new Reader(bSeesA.payload.data));
    const found = pkt.m_vecNewUserList.find((u) => u.m_iUnitUID === a.uid);
    check(
      "B CHANGE list contains A's KFieldUserInfo",
      !!found && found.m_wstrNickName === a.nick,
      `new=${pkt.m_vecNewUserList.length} first=${
        pkt.m_vecNewUserList[0]?.m_wstrNickName ?? "-"
      }`,
    );
    if (found) {
      check("A info has level/pos fields populated", found.m_ucLevel >= 1, `lv=${found.m_ucLevel}`);
    }
  }

  const aEv = await aSeesB;
  {
    const pkt = readKEGS_CHANGE_USER_LIST_IN_SECTOR_NOT(new Reader(aEv.payload.data));
    const found = pkt.m_vecNewUserList.find((u) => u.m_iUnitUID === b.uid);
    check(
      "A CHANGE list contains B's KFieldUserInfo",
      !!found && found.m_wstrNickName === b.nick,
      `new=${pkt.m_vecNewUserList.length}`,
    );
  }

  // 3. B pushes a pose -> server relays BROAD_NOT to A
  const aBroad = a.client.recvUntil(ID.EGS_FIELD_UNIT_SYNC_DATA_BROAD_NOT, 8000);
  const sync = defaultKEGS_FIELD_UNIT_SYNC_DATA_NOT();
  sync.m_vPos = { x: 123.5, y: 246.0, z: 0 };
  sync.m_bIsRight = true;
  sync.m_vecFieldFrame = [{ m_StateID: 2, m_FrameCount: 7 }];
  b.client.sendEvent(
    ID.EGS_FIELD_UNIT_SYNC_DATA_NOT,
    payloadOf((w) => writeKEGS_FIELD_UNIT_SYNC_DATA_NOT(w, sync)),
  );
  const broadEv = await aBroad;
  {
    const pkt = readKEGS_FIELD_UNIT_SYNC_DATA_BROAD_NOT(new Reader(broadEv.payload.data));
    check(
      "A BROAD_NOT carries B's uid + pose",
      pkt.m_UnitUID === b.uid &&
        Math.abs(pkt.m_vPos.x - 123.5) < 1e-4 &&
        Math.abs(pkt.m_vPos.y - 246.0) < 1e-4 &&
        pkt.m_bIsRight === true,
      `uid=${pkt.m_UnitUID} pos=(${pkt.m_vPos.x},${pkt.m_vPos.y})`,
    );
    check(
      "BROAD_NOT keeps field frames",
      pkt.m_vecFieldFrame.length === 1 &&
        pkt.m_vecFieldFrame[0].m_StateID === 2 &&
        pkt.m_vecFieldFrame[0].m_FrameCount === 7,
      `frames=${pkt.m_vecFieldFrame.length}`,
    );
  }

  // 4. B disconnects -> A gets the del NOT
  const aDel = a.client.recvUntil(ID.EGS_CHANGE_USER_LIST_IN_SECTOR_NOT, 8000);
  b.close();
  const delEv = await aDel;
  {
    const pkt = readKEGS_CHANGE_USER_LIST_IN_SECTOR_NOT(new Reader(delEv.payload.data));
    check(
      "A CHANGE del list contains B's uid",
      pkt.m_vecDelUserList.includes(b.uid),
      `del=${pkt.m_vecDelUserList.length}`,
    );
  }

  a.close();
  console.log(
    `\n[C6 e2e] ${failures === 0 ? "all checks passed" : `${failures} FAILED`} — field presence + unit sync`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("[C6 e2e] fatal:", e);
  process.exit(1);
});
