# A1 client prep — original x2.exe → rewrite_server

Procedure and full evidence: `rewrite/PORTING.md` §A1.

## Files

- `datai015.kom` — patched material-repo kom (only
  `Config_HK_SERVICE.lua` differs: `AddChannelServerIP_LUA("127.0.0.1",
  9400)`; version stays `V4.0313.7`). Replace the client's
  `data/datai015.kom` with this file.

## Run

1. Server (repo root): `./rewrite/build/rewrite_server --db
   rewrite/elsword.db --udp-port 9411 --ch-port 9400`
   (defaults already carry the wire-truth version `V4.0313.7`).
2. Client: `x2.exe <ID> <PASS>` — the HK build requires ID/PASS argv
   (auto-login publisher path; missing args open the elsonline guide and
   exit).
3. Expected: CH connect 127.0.0.1:9400 → `ECH_VERIFY_ACCOUNT` →
   channel list (GS address from the ACK) → GS `EGS_CONNECT` (version
   gate `.7`) → login.

## Regenerating the patch

`cd rewrite/tools && python3 kom_write.py selftest` (4 checks), then
`KomWriter(src).replace('Config_HK_SERVICE.lua', plain); w.save(out)` —
see `kom_write.py` docstring.
