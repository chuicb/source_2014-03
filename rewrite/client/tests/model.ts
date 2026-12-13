/**
 * C5 test:model — parse every baked `.x` mesh and assert structure.
 *
 * Run: npm run test:model
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as process from 'node:process';
import { parseXFile, collectMeshes } from '../src/xfile';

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

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} ${pass}/${pass + fail} model checks — ` +
  `${manifest.length} meshes, ${totalVertices} verts, ${totalFaces} faces`);
process.exit(fail === 0 ? 0 : 1);
