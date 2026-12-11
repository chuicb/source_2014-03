// ws ↔ TCP bridge — the browser speaks ws (relative URL via the vite
// proxy), this forwards bytes verbatim to rewrite_server on 9410.
// Byte-transparent: no protocol interpretation here.
import { WebSocketServer } from "ws";
import net from "node:net";

const WS_PORT = Number(process.env.BRIDGE_WS_PORT ?? 9413);
const GS_HOST = process.env.GS_HOST ?? "127.0.0.1";
const GS_PORT = Number(process.env.GS_PORT ?? 9410);

const wss = new WebSocketServer({ port: WS_PORT, host: "0.0.0.0" });
console.log(`[bridge] ws://0.0.0.0:${WS_PORT} ↔ tcp://${GS_HOST}:${GS_PORT}`);

wss.on("connection", (ws, req) => {
  const sock = net.connect({ host: GS_HOST, port: GS_PORT });
  sock.setNoDelay(true);
  console.log(`[bridge] new ws connection from ${req.socket.remoteAddress}`);

  ws.on("message", (data, isBinary) => {
    if (!isBinary) return;
    if (sock.writable) sock.write(Buffer.from(data));
  });
  sock.on("data", (d) => {
    if (ws.readyState === ws.OPEN) ws.send(d, { binary: true });
  });
  const close = () => {
    sock.destroy();
    if (ws.readyState === ws.OPEN) ws.close();
  };
  ws.on("close", close);
  ws.on("error", close);
  sock.on("error", (e) => {
    console.error("[bridge] tcp error:", e.message);
    close();
  });
  sock.on("close", () => {
    if (ws.readyState === ws.OPEN) ws.close();
  });
});
