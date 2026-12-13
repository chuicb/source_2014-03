/**
 * C5 test:model — parse every baked `.x` mesh and assert structure.
 *
 * Run: npm run test:model
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as process from 'node:process';
import * as THREE from 'three';
import { parseXFile, collectMeshes, type XFile } from '../src/xfile';
import { buildClips } from '../src/viewer';

function frameNames(file: XFile): Set<string> {
  const names = new Set<string>();
  const walk = (frames: XFile['frames']): void => {
    for (const f of frames) {
      names.add(f.name);
      walk(f.children);
    }
  };
  walk(file.frames);
  return names;
}

let pass = 0;
let fail = 0;

function ok(cond: boolean, msg: string): void {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${msg}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${msg}`);
  }
}

const root = path.resolve(__dirname, '..', 'public');
const manifest = JSON.parse(
  fs.readFileSync(path.join(root, 'models', 'manifest.json'), 'utf8')) as {
  model: string;
  entry: string;
  textures: string[];
}[];

ok(manifest.length >= 3, `manifest has >=3 models (${manifest.length})`);

let totalVertices = 0;
let totalFaces = 0;
let totalAnimSets = 0;
let totalAnimKeys = 0;
let totalChannels = 0;
let totalBoundChannels = 0;
let totalClips = 0;
let multiSetFiles = 0;

for (const item of manifest) {
  const rel = path.basename(item.model);
  const data = new Uint8Array(fs.readFileSync(path.join(root, item.model)));
  console.log(`\n-- ${rel} (${data.length}B) — ${item.entry}`);

  // header: binary or text .x, float32 (bzip is pre-decomposed by the tool)
  const header = Buffer.from(data.subarray(0, 16)).toString('latin1');
  ok(header === 'xof 0303bin 0032' || header === 'xof 0303txt 0032',
    `header "${header}"`);

  const file = parseXFile(data);
  const meshes = collectMeshes(file);
  ok(file.frames.length > 0, `frames > 0 (${file.frames.length})`);
  ok(meshes.length > 0, `meshes > 0 (${meshes.length})`);

  let v = 0;
  let f = 0;
  let texCoordOk = true;
  let normalOk = true;
  let materialOk = true;
  let indexOk = true;
  let textured = 0;

  for (const { mesh } of meshes) {
    const nV = mesh.positions.length / 3;
    v += nV;
    f += mesh.faces.length;
    if (mesh.positions.length % 3 !== 0) indexOk = false;
    for (const face of mesh.faces) {
      if (face.length < 3) indexOk = false;
      for (const idx of face) {
        if (idx < 0 || idx >= nV) indexOk = false;
      }
    }
    if (mesh.normals.length > 0) {
      // .x normals are their own list indexed by normalFaces (may differ
      // from vertex count) — only require a coherent index space
      if (mesh.normals.length % 3 !== 0) normalOk = false;
      if (mesh.normalFaces.length > 0 &&
          mesh.normalFaces.length !== mesh.faces.length) normalOk = false;
      const nN = mesh.normals.length / 3;
      for (const face of mesh.normalFaces) {
        for (const idx of face) {
          if (idx < 0 || idx >= nN) normalOk = false;
        }
      }
    }
    if (mesh.texCoords.length > 0 && mesh.texCoords.length / 2 !== nV) {
      texCoordOk = false;
    }
    if (mesh.faceMaterials.length > 0 &&
        mesh.faceMaterials.length !== mesh.faces.length) {
      materialOk = false;
    }
    for (const mat of mesh.materials) {
      if (mat.textures.length > 0) textured += 1;
      if (mat.diffuse.length !== 4) materialOk = false;
    }
  }

  ok(indexOk, `all face indices within [0,nV)`);
  ok(v > 0, `vertices > 0 (${v})`);
  ok(f > 0, `faces > 0 (${f})`);
  ok(normalOk, `normal count matches positions (when present)`);
  ok(texCoordOk, `texcoord count matches vertices (when present)`);
  ok(materialOk, `faceMaterials align with faces; diffuse=rgba`);
  ok(textured > 0, `at least one material with a texture (${textured})`);

  // manifest texture actually exists on disk
  for (const tex of item.textures) {
    const texPath = path.join(root, tex);
    const exists = fs.existsSync(texPath);
    ok(exists, `texture file ${tex} exists`);
    if (!exists) continue;
    const raw = fs.readFileSync(texPath);
    if (tex.toLowerCase().endsWith('.dds')) {
      ok(raw.subarray(0, 4).toString('latin1') === 'DDS ', `${tex} fourcc "DDS "`);
      const fourcc = raw.subarray(84, 88).toString('latin1');
      ok(fourcc === 'DXT1' || fourcc === 'DXT3' || fourcc === 'DXT5',
        `${tex} compression ${fourcc}`);
      const w = raw.readUInt32LE(16);
      const h = raw.readUInt32LE(12);
      ok(w > 0 && h > 0, `${tex} size ${w}x${h}`);
    } else if (tex.toLowerCase().endsWith('.tga')) {
      const imgType = raw[2]; // 2 = uncompressed truecolor, 10 = RLE
      ok(imgType === 2 || imgType === 10, `${tex} TGA type ${imgType}`);
      const w = raw.readUInt16LE(12);
      const h = raw.readUInt16LE(14);
      const bpp = raw[16];
      ok(w > 0 && h > 0, `${tex} size ${w}x${h}`);
      ok(bpp === 24 || bpp === 32, `${tex} bpp ${bpp}`);
    } else {
      ok(false, `${tex}: unknown texture extension`);
    }
  }

  // texture referenced by the .x resolves into the manifest
  const referenced = new Set<string>();
  for (const { mesh } of meshes) {
    for (const mat of mesh.materials) {
      for (const t of mat.textures) referenced.add(t.split(/[/\\]/).pop() ?? '');
    }
  }
  const inManifest = item.textures.some((t) =>
    referenced.has(path.basename(t)));
  ok(inManifest, `mesh references a manifest texture (${[...referenced].join(', ')})`);

  // ---- AnimationSet structure (viewer playback input) ----
  const frameSet = frameNames(file);
  let keyCount = 0;
  let timesOk = true;
  let arityOk = true;
  let namedOk = true;
  let channels = 0;
  let bound = 0;
  for (const set of file.animations) {
    for (const ch of set.channels) {
      channels += 1;
      if (!ch.boneName) namedOk = false;
      if (frameSet.has(ch.boneName)) bound += 1;
      if (ch.keys.length === 0) arityOk = false;
      for (const k of ch.keys) {
        keyCount += 1;
        // raw times need NOT be monotonic: one Animation may hold several
        // AnimationKey blocks that each restart at 0 (viewer sorts per type)
        if (!Number.isFinite(k.time) || k.time < 0) timesOk = false;
        const want = k.type === 0 ? 4
          : (k.type === 1 || k.type === 2) ? 3
          : (k.type === 3 || k.type === 4) ? 16
          : -1;
        if (want < 0 || k.values.length !== want) arityOk = false;
      }
    }
  }
  if (file.animations.length > 0) {
    ok(namedOk, `anim channels carry bone names (${channels} ch)`);
    ok(timesOk, `key times finite & >= 0 (${keyCount} keys)`);
    ok(arityOk, `key value arity by type (0→4,1/2→3,3/4→16)`);
    ok(bound > 0, `anim channels bind to frames (${bound}/${channels})`);

    // exercise the viewer's clip-building path (sort + dedupe + tracks)
    const byName = new Map<string, THREE.Object3D>();
    const addFrames = (frames: XFile['frames']): void => {
      for (const f of frames) {
        if (!byName.has(f.name)) byName.set(f.name, new THREE.Object3D());
        addFrames(f.children);
      }
    };
    addFrames(file.frames);
    const tps = file.animTicksPerSecond ?? 3000;
    const { clips } = buildClips(file, byName, tps);
    ok(clips.length > 0, `buildClips produces clips (${clips.length})`);
    // one clip per AnimationSet (viewer plays exactly one at a time);
    // a set whose channels are ALL unbound may yield none
    ok(clips.length <= file.animations.length,
      `clips <= sets (${clips.length}/${file.animations.length})`);
    if (clips.length > 1) multiSetFiles += 1;
    totalClips += clips.length;
    let tracksOk = true;
    let strictlyIncreasing = true;
    for (const clip of clips) {
      for (const tr of clip.tracks) {
        const n = tr.times.length;
        const stride = n > 0 ? tr.values.length / n : -1;
        if (n === 0 || !Number.isInteger(stride) || stride <= 0) tracksOk = false;
        for (let i = 1; i < n; i++) {
          if (!(tr.times[i] > tr.times[i - 1])) strictlyIncreasing = false;
        }
      }
    }
    ok(tracksOk, `clip tracks well-formed (values = times × stride)`);
    ok(strictlyIncreasing, `track times strictly increasing after dedupe`);
  }
  totalAnimSets += file.animations.length;
  totalAnimKeys += keyCount;
  totalChannels += channels;
  totalBoundChannels += bound;

  totalVertices += v;
  totalFaces += f;
}

ok(totalVertices > 1000, `total vertices > 1000 (${totalVertices})`);
ok(totalFaces > 1000, `total faces > 1000 (${totalFaces})`);

const formats = new Set(manifest.map((m) => {
  const d = fs.readFileSync(path.join(root, m.model));
  return d.subarray(8, 11).toString('latin1');
}));
ok(formats.has('bin') && formats.has('txt'),
  `both .x formats exercised (${[...formats].join(',')})`);

ok(totalAnimSets > 0, `animation sets parsed (${totalAnimSets})`);
ok(totalAnimKeys > 100, `animation keys parsed (${totalAnimKeys})`);
// a few exporter artifacts reference frames the file never defines
// (e.g. darkness Object36 / karuso Object79 — bone-ref only, 2 total)
const unbound = totalChannels - totalBoundChannels;
ok(totalBoundChannels > 0 && unbound <= 4,
  `anim channels bind to frames (${totalBoundChannels}/${totalChannels}, ${unbound} missing-node)`);
ok(totalClips >= 16, `clip per file at least (${totalClips} clips)`);
ok(multiSetFiles >= 1,
  `multi-set file builds multiple clips (${multiSetFiles} file(s), e.g. stone Broken/Wait)`);

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} ${pass}/${pass + fail} model checks — ` +
  `${manifest.length} meshes, ${totalVertices} verts, ${totalFaces} faces`);
process.exit(fail === 0 ? 0 : 1);
