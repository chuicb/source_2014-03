// C5 — sanity checks for the KOM-extracted art (client/public/art/*.png).
// Verifies every texture the client manifest references exists, is a real
// PNG (signature + IHDR), and has plausible dimensions. Run: npm run test:art
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const artDir = join(root, "public", "art");

// keep in sync with src/art.ts MANIFEST
const MANIFEST = {
  villageGround: "village_ground.png",
  villageGlow: "village_glow.png",
  dungeonGround: "dungeon_ground.png",
  stageBanner: "stage_banner.png",
  potionHp: "hud_potion_hp.png",
  potionMp: "hud_potion_mp.png",
  unitFace: "unit_face.png",
};

let pass = 0;
const fail = (msg) => {
  console.error(`FAIL ${msg}`);
  process.exitCode = 1;
};

for (const [key, file] of Object.entries(MANIFEST)) {
  const path = join(artDir, file);
  if (!existsSync(path)) {
    fail(`${key}: missing ${path} (run python3 rewrite/tools/extract_art.py)`);
    continue;
  }
  const buf = readFileSync(path);
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) {
    fail(`${key}: not a PNG`);
    continue;
  }
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (!(w > 0 && h > 0)) {
    fail(`${key}: bad IHDR ${w}x${h}`);
    continue;
  }
  console.log(`PASS ${key}: ${file} ${w}x${h} ${buf.length}B`);
  pass++;
}

console.log(`art ${pass}/${Object.keys(MANIFEST).length} textures OK`);
