// C1 node E2E — drives the TS protocol core against the live rewrite_server
// over raw TCP (same code path the browser uses through the ws bridge).
//
// Chain: handshake → heartbeat → CONNECT → VERIFY → STATE_CHANGE_SERVER_SELECT
//        → SELECT_SERVER_SET  (FSM reaches SERVER_SELECT; field chain = C2)
import { createConnection, Socket } from "node:net";
import { GameClient, LogLine } from "./proto/client.js";
import { ID } from "./proto/ids.js";
import { Reader, hex } from "./proto/serializer.js";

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

async function main(): Promise<void> {
  console.log(`[C1 e2e] connect ${HOST}:${PORT}`);
  const sock: Socket = createConnection({ host: HOST, port: PORT });
  sock.setNoDelay(true);

  const client = new GameClient({ send: (b) => sock.write(Buffer.from(b)) }, log);
  sock.on("data", (d) => client.feed(new Uint8Array(d)));
  sock.on("error", (e) => {
    console.error("socket error:", e.message);
    process.exit(1);
  });

  const hs = await client.handshake();
  check("handshake", hs.serverSPI > 0 && hs.localSPI > 0,
    `server=${hs.serverSPI} local=${hs.localSPI}`);

  client.heartbeat();
  // no ACK for heartbeat — server just updates its timer (P1 test pattern)

  const cack = await client.connect(VERSION);
  check("CONNECT iOK==0", cack.iOK === 0, `iOK=${cack.iOK}`);
  check("CONNECT udpPort/channel present", cack.channelID >= 0 && cack.udpPort >= 0,
    `udp=${cack.udpPort} ch=${cack.channelID}`);

  const account = process.env.E2E_ID ?? "webuser1";
  const vacc = await client.verify(account, process.env.E2E_PW ?? "webpass1");
  check("VERIFY iOK==0 (auto-create or known pw)", vacc.iOK === 0, `iOK=${vacc.iOK}`);
  check("VERIFY AccountInfo.id matches", vacc.account.id === account,
    `id=${vacc.account.id}`);
  check("VERIFY uid>0 + regDate set", vacc.account.userUID > 0n && vacc.account.regDate.length > 0,
    `uid=${vacc.account.userUID} reg=${vacc.account.regDate}`);
  check("VERIFY hacking type = HUT_NORMAL(0)", vacc.hackingUserType === 0);

  client.sendEvent(ID.EGS_STATE_CHANGE_SERVER_SELECT_REQ);
  const ss = await client.recvUntil(ID.EGS_STATE_CHANGE_SERVER_SELECT_ACK);
  const ssOk = new Reader(ss.payload.data).i32();
  check("STATE_CHANGE_SERVER_SELECT ACK", ssOk === 0, `iOK=${ssOk}`);

  // KEGS_SELECT_SERVER_SET_REQ { m_ServerSetID: int } — packets.h / testclient
  client.sendEvent(ID.EGS_SELECT_SERVER_SET_REQ, {
    data: (() => { const w = [0, 0, 0, 1]; return Uint8Array.from(w); })(), // i32BE 1
    compressed: false,
  });
  const sel = await client.recvUntil(ID.EGS_SELECT_SERVER_SET_ACK);
  const selOk = new Reader(sel.payload.data).i32();
  check("SELECT_SERVER_SET(id=1) ACK", selOk === 0, `iOK=${selOk}`);

  sock.end();

  if (failures) {
    console.log(`\n[C1 e2e] ${failures} check(s) FAILED`);
    process.exit(1);
  }
  console.log("\n[C1 e2e] all checks passed — TS protocol core is live against rewrite_server");
}

main().catch((e) => {
  console.error("[C1 e2e] error:", e instanceof Error ? e.stack : e);
  process.exit(1);
});
