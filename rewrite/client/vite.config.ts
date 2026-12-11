import { defineConfig } from "vite";

// Preview platform proxies this dev server; the game bridge is reached via
// the relative path /bridge (browser never sees localhost — see CLIENT_PLAN §2).
export default defineConfig({
  server: {
    host: "0.0.0.0",
    port: 9412,
    strictPort: true,
    // preview platform serves this under its own *.e2b.app host
    allowedHosts: true,
    proxy: {
      "/bridge": {
        target: "ws://127.0.0.1:9413",
        ws: true,
      },
    },
  },
});
