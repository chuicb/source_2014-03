// Browser shell (C1) — drives the shared protocol core through the ws
// bridge and renders the packet log. Field/game UI arrives in C2+.
import { GameClient, LogLine } from "./proto/client.js";
import { ID } from "./proto/ids.js";
import { Reader } from "./proto/serializer.js";

const logEl = document.getElementById("log")!;
const statusEl = document.getElementById("status")!;
const btnRun = document.getElementById("btnRun") as HTMLButtonElement;
const btnClear = document.getElementById("btnClear") as HTMLButtonElement;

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

btnClear.addEventListener("click", () => {
  logEl.textContent = "";
});

btnRun.addEventListener("click", async () => {
  btnRun.disabled = true;
  setStatus("connecting…");
  let ws: WebSocket | null = null;
  try {
    // relative URL — the vite proxy carries /bridge to the ws↔tcp bridge
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/bridge`);
    ws.binaryType = "arraybuffer";
    await new Promise<void>((resolve, reject) => {
      ws!.onopen = () => resolve();
      ws!.onerror = () => reject(new Error("ws connection failed"));
    });
    append("sys", "— ws bridge connected —");

    const client = new GameClient(
      { send: (b) => ws!.send(b) },
      gameLog,
    );
    ws.onmessage = (ev) => client.feed(new Uint8Array(ev.data as ArrayBuffer));

    setStatus("handshaking…");
    const hs = await client.handshake();
    append("sys", `handshake ok (server SPI=${hs.serverSPI}, local SPI=${hs.localSPI})`);

    client.heartbeat();
    setStatus("CONNECT…");
    const cack = await client.connect("20140313");
    if (cack.iOK !== 0) throw new Error(`CONNECT iOK=${cack.iOK}`);
    append("sys", `CONNECT ok — udpPort=${cack.udpPort} channel=${cack.channelID}`);

    setStatus("VERIFY…");
    const vacc = await client.verify("webuser1", "webpass1");
    if (vacc.iOK !== 0) throw new Error(`VERIFY iOK=${vacc.iOK}`);
    append("sys", `VERIFY ok — uid=${vacc.account.userUID} id=${vacc.account.id} reg=${vacc.account.regDate}`);

    setStatus("SERVER_SELECT…");
    client.sendEvent(ID.EGS_STATE_CHANGE_SERVER_SELECT_REQ);
    const ss = await client.recvUntil(ID.EGS_STATE_CHANGE_SERVER_SELECT_ACK);
    const ssOk = new Reader(ss.payload.data).i32();
    if (ssOk !== 0) throw new Error(`STATE_CHANGE_SERVER_SELECT iOK=${ssOk}`);
    append("sys", "STATE_CHANGE_SERVER_SELECT ok — FSM in SERVER_SELECT");

    setStatus("SELECT_SERVER_SET…");
    client.sendEvent(ID.EGS_SELECT_SERVER_SET_REQ, {
      data: Uint8Array.from([0, 0, 0, 1]),
      compressed: false,
    });
    const sel = await client.recvUntil(ID.EGS_SELECT_SERVER_SET_ACK);
    const selOk = new Reader(sel.payload.data).i32();
    if (selOk !== 0) throw new Error(`SELECT_SERVER_SET iOK=${selOk}`);
    append("sys", "SELECT_SERVER_SET(1) ok");

    setStatus("C1 chain complete ✓", "ok");
    append("sys", "— login chain green: TS protocol core ↔ rewrite_server —");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setStatus(`error: ${msg}`, "err");
    append("err", `ERROR: ${msg}`);
  } finally {
    btnRun.disabled = false;
    if (ws && ws.readyState === WebSocket.OPEN) ws.close();
  }
});

setStatus("idle — press “Run login chain”");
