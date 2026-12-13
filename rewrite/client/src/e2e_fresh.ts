// C2b node E2E — fresh-account CREATE_UNIT: VERIFY auto-creates a brand-new
// account (m_autoCreate=true), so MY_UNIT comes back empty and runEntryChain
// takes its CREATE_UNIT branch — the path every other e2e skips (their
// accounts already own units). A second entry over the same account then
// takes the skip branch, pinning both sides of the if. The fresh-unit Phase8
// seeds (one skill page / class skill in slot01 / spirit MAX / quest13
// ClearData0=1) ride SELECT_UNIT_NOT_1/2 inside runEntryChain.
// Raw TCP by default; WS_URL=ws://… runs the identical chain over the
// ws↔tcp bridge (the browser transport).
import { createConnection, Socket } from "node:net";
import { GameClient, LogLine } from "./proto/client.js";
import { runEntryChain } from "./proto/entry.js";

const HOST = process.env.GS_HOST ?? "127.0.0.1";
const PORT = Number(process.env.GS_PORT ?? 9410);
const WS_URL = process.env.WS_URL ?? "";

// unique per run: units.nick is UNIQUE (the server rejects a duplicate with
// iOK=26) and CREATE_UNIT only fires on an account with no unit yet, so a
// reused id would silently take the skip branch. Override with E2E_FRESH_ID
// / E2E_FRESH_NICK to replay against a specific (fresh) identity.
const run = Date.now().toString(36);
const ID = process.env.E2E_FRESH_ID ?? `e2f${run}`;
const PW = process.env.E2E_FRESH_PW ?? "freshpass1";
const NICK = process.env.E2E_FRESH_NICK ?? `W${run}`;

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

async function open(): Promise<{ client: GameClient; close: () => void }> {
  if (WS_URL) {
    const ws = new WebSocket(WS_URL);
    ws.binaryType = "arraybuffer";
    await new Promise<void>((res, rej) => {
      ws.addEventListener("open", () => res(), { once: true });
      ws.addEventListener("error", () => rej(new Error("ws connect failed")), { once: true });
    });
    const client = new GameClient({ send: (b) => ws.send(b) }, log);
    ws.addEventListener("message", (ev) => client.feed(new Uint8Array(ev.data as ArrayBuffer)));
    return { client, close: () => ws.close() };
  }
  const sock: Socket = createConnection({ host: HOST, port: PORT });
  sock.setNoDelay(true);
  await new Promise<void>((res, rej) => {
    sock.once("connect", () => res());
    sock.once("error", rej);
  });
  const client = new GameClient({ send: (b) => sock.write(Buffer.from(b)) }, log);
  sock.on("data", (d) => client.feed(new Uint8Array(d)));
  sock.on("error", (e) => {
    console.error("socket error:", e.message);
    process.exit(1);
  });
  return { client, close: () => sock.end() };
}

async function main(): Promise<void> {
  console.log(`[C2b e2e] fresh account id=${ID} nick=${NICK} (transport=${WS_URL ? "ws" : "tcp"})`);

  // a dropped frame must fail the run, not stall it
  const guard = setTimeout(() => {
    console.error("[C2b e2e] TIMEOUT waiting for a packet");
    process.exit(3);
  }, 60_000);

  // ---- pass 1: empty MY_UNIT -> CREATE_UNIT must run ----
  let firstUid = 0n;
  {
    const { client, close } = await open();
    const entry = await runEntryChain(client, {
      id: ID,
      pw: PW,
      nick: NICK,
      check,
      info: (line) => console.log(`    ${line}`),
    });
    check("VERIFY auto-created the account (uid>0)",
      entry.accountUid > 0n, `uid=${entry.accountUid}`);
    check("CREATE_UNIT ran on the empty MY_UNIT list",
      entry.createdUnit === true, `createdUnit=${entry.createdUnit}`);
    check("created unit carries the requested nick",
      entry.nick === NICK, `nick=${entry.nick}`);
    check("created unit uid > 0", entry.uid > 0n, `uid=${entry.uid}`);
    firstUid = entry.uid;
    close();
    // let the server retire the session before the same account reconnects
    // (the dup-login registry erases on Close; the pause covers ws teardown)
    await sleep(300);
  }

  // ---- pass 2: the unit exists now -> CREATE_UNIT must be skipped ----
  {
    const { client, close } = await open();
    const entry = await runEntryChain(client, {
      id: ID,
      pw: PW,
      nick: NICK,
      check,
      info: (line) => console.log(`    ${line}`),
    });
    check("re-entry skips CREATE_UNIT (unit exists)",
      entry.createdUnit === false, `createdUnit=${entry.createdUnit}`);
    check("re-entry lands the same unit",
      entry.uid === firstUid, `uid=${entry.uid} first=${firstUid}`);
    close();
  }

  clearTimeout(guard);
  if (failures) {
    console.log(`\n[C2b e2e] ${failures} check(s) FAILED`);
    process.exit(1);
  }
  console.log("\n[C2b e2e] all checks passed — fresh-account CREATE_UNIT + re-entry skip");
}

main().catch((e) => {
  console.error("[C2b e2e] error:", e instanceof Error ? e.stack : e);
  process.exit(1);
});
