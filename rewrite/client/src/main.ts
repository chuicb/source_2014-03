// Browser shell (C2) — drives the shared protocol core through the ws
// bridge: the FULL field-entry chain, then renders a canvas village
// placeholder at S_FIELD_MAP. Real scene assets arrive in C3+.
import { GameClient, LogLine } from "./proto/client.js";
import { ID } from "./proto/ids.js";
import { Reader, Writer } from "./proto/serializer.js";
import {
  readKEGS_CURRENT_TIME_ACK,
  readKEGS_FIELD_LOADING_COMPLETE_ACK,
  readKEGS_GET_MY_INVENTORY_ACK,
  readKEGS_GET_SERVER_SET_DATA_ACK,
  readKEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK,
  readKEGS_SELECT_SERVER_SET_ACK,
  readKEGS_SELECT_UNIT_ACK,
  readKEGS_STATE_CHANGE_FIELD_ACK,
  readKEGS_STATE_CHANGE_SERVER_SELECT_ACK,
  writeKEGS_SELECT_SERVER_SET_REQ,
  writeKEGS_SELECT_UNIT_REQ,
  writeKEGS_STATE_CHANGE_FIELD_REQ,
} from "./proto/wire.js";

const logEl = document.getElementById("log")!;
const statusEl = document.getElementById("status")!;
const btnRun = document.getElementById("btnRun") as HTMLButtonElement;
const btnClear = document.getElementById("btnClear") as HTMLButtonElement;
const canvas = document.getElementById("scene") as HTMLCanvasElement;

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

// ---- village placeholder (C2): sky, hills, houses, unit marker ----
function renderVillage(nick: string): void {
  canvas.style.display = "block";
  const g = canvas.getContext("2d")!;
  const W = canvas.width;
  const H = canvas.height;

  // sky
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, "#7ec8ff");
  sky.addColorStop(1, "#cdeffd");
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);

  // sun
  g.fillStyle = "#ffe680";
  g.beginPath();
  g.arc(W - 90, 60, 34, 0, Math.PI * 2);
  g.fill();

  // far hills
  g.fillStyle = "#8fd0a0";
  g.beginPath();
  g.moveTo(0, 220);
  g.quadraticCurveTo(W * 0.25, 150, W * 0.5, 210);
  g.quadraticCurveTo(W * 0.75, 160, W, 220);
  g.lineTo(W, H);
  g.lineTo(0, H);
  g.closePath();
  g.fill();

  // ground
  g.fillStyle = "#66b06f";
  g.fillRect(0, 250, W, H - 250);
  g.fillStyle = "#5aa063";
  g.fillRect(0, 300, W, H - 300);

  // houses (placeholder boxes)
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
    g.fillRect(x + 26 * s, y + 22 * s, 18 * s, 28 * s); // door
  };
  house(70, 205, 1.1, "#e8d8b0");
  house(260, 215, 0.9, "#d9c7a3");
  house(450, 200, 1.2, "#efe0bd");

  // unit placeholder marker
  const cx = W / 2;
  const cy = 300;
  g.fillStyle = "#2b6cb0";
  g.beginPath();
  g.arc(cx, cy - 18, 9, 0, Math.PI * 2); // head
  g.fill();
  g.fillRect(cx - 8, cy - 10, 16, 22); // body
  g.fillStyle = "#1a365d";
  g.fillRect(cx - 8, cy + 12, 6, 10);
  g.fillRect(cx + 2, cy + 12, 6, 10);

  g.font = "12px ui-monospace, monospace";
  g.fillStyle = "#123";
  g.textAlign = "center";
  g.fillText(nick, cx, cy + 36);

  g.fillStyle = "rgba(10,20,30,0.75)";
  g.fillRect(8, 8, 300, 24);
  g.fillStyle = "#ffe680";
  g.textAlign = "left";
  g.fillText("S_FIELD_MAP · village placeholder (C2)", 16, 24);
}

btnRun.addEventListener("click", async () => {
  btnRun.disabled = true;
  canvas.style.display = "none";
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
    // 5 NOTs follow SELECT_UNIT — drain them before the field change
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
      data: new Uint8Array(15), // VECTOR3(0,0,0) + u8 + u16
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

    renderVillage(unit.m_wstrNickName);
    setStatus("in field — S_FIELD_MAP ✓", "ok");
    append("sys", "— full field-entry chain green: TS core ↔ rewrite_server —");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setStatus(`error: ${msg}`, "err");
    append("err", `ERROR: ${msg}`);
  } finally {
    btnRun.disabled = false;
    if (ws && ws.readyState === WebSocket.OPEN) ws.close();
  }
});

setStatus("idle — press “Run field-entry chain”");
