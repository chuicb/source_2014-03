import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import {
  decompressBzipX, parseBinaryX, parseXFileBytes,
} from '../src/render/xfileBin.js';
import { parseXFile, type XFrameNode } from '../src/render/xfile.js';

const DIR = 'public/data/xmesh';
const BIN1 = `${DIR}/ADD_CONQUERER_DUMMY01.X`;
const BIN2 = `${DIR}/ADD_CONQUERER_HYPER_ATTACKSPHERE.X`;

function loadBytes(path: string): Uint8Array {
  return new Uint8Array(readFileSync(path));
}

function walk(node: XFrameNode, fn: (n: XFrameNode) => void): void {
  fn(node);
  for (const c of node.children) walk(c, fn);
}

test('decompressBzipX: dummy01 framing exact（u32 總長−16 = 解壓長）', (t) => {
  if (!existsSync(BIN1)) return t.skip('fixture missing');
  const bytes = loadBytes(BIN1);
  const out = decompressBzipX(bytes);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(out.length, dv.getUint32(16, true) - 16);
  assert.equal(out.length, 16351);
});

test('parseXFileBytes: dummy01 Frame 層級 + FTM + AnimationSet', (t) => {
  if (!existsSync(BIN1)) return t.skip('fixture missing');
  const d = parseXFileBytes(loadBytes(BIN1));
  assert.ok(d.frames.length >= 1);
  const root = d.frames[0];
  assert.equal(root.name, 'Scene_Root');
  assert.ok(root.matrix && root.matrix.length === 16);
  // identity FTM（dummy01 首矩陣 =罩位）
  assert.deepEqual(root.matrix!.slice(0, 4), [1, 0, 0, 0]);
  const child = root.children.find((c) => c.name === 'Dummy01');
  assert.ok(child, 'Dummy01 child');
  assert.ok(child!.matrix && child!.matrix.length === 16);
  // AnimationSet "Normal" → frame Dummy01（type4 矩陣鍵 → 棄，同文字 parser）
  assert.ok(d.animSets.has('Normal'), [...d.animSets.keys()].join(','));
  const anims = d.animSets.get('Normal')!;
  assert.ok(anims.length >= 1);
  assert.equal(anims[0].frame, 'Dummy01');
});

test('parseXFileBytes: ATTACKSPHERE Mesh 頂點/面/UV/法線/材質', (t) => {
  if (!existsSync(BIN2)) return t.skip('fixture missing');
  const d = parseXFileBytes(loadBytes(BIN2));
  let found = false;
  for (const f of d.frames) {
    walk(f, (n) => {
      if (!n.mesh) return;
      found = true;
      const m = n.mesh;
      assert.equal(m.positions.length % 3, 0);
      const nV = m.positions.length / 3;
      assert.ok(nV >= 3, `nV=${nV}`);
      assert.ok(m.faces.length >= 1, `faces=${m.faces.length}`);
      // 真值：24 頂點 / 12 三角 / 24 UV 對 / 24 法線
      if (nV === 24) {
        assert.equal(m.faces.length, 12);
        assert.ok(m.uvs && m.uvs.length === 48, `uvs=${m.uvs?.length}`);
        assert.ok(m.normals && m.normals.length === 72, `normals=${m.normals?.length}`);
        assert.equal(m.faceMats.length, 12);
        assert.equal(m.materialRefs.length, 1);
        const mat = d.materials.get(m.materialRefs[0]);
        assert.ok(mat, 'material resolved');
        assert.equal(mat!.diffuse.length, 4);
        assert.equal(mat!.specular.length, 3);
        assert.equal(mat!.emissive.length, 3);
        assert.ok(typeof mat!.power === 'number');
      }
    });
  }
  assert.ok(found, 'has mesh');
});

test('parseXFileBytes: 文字檔與 parseXFile 同構（FlameGagerLand）', (t) => {
  const p = `${DIR}/Effect_ElSword_FlameGagerLand.X`;
  if (!existsSync(p)) return t.skip('fixture missing');
  const bytes = loadBytes(p);
  const a = parseXFileBytes(bytes);
  const b = parseXFile(Buffer.from(bytes).toString('latin1'));
  assert.equal(a.frames.length, b.frames.length);
  assert.equal(a.materials.size, b.materials.size);
  assert.equal(a.animSets.size, b.animSets.size);
  assert.deepEqual([...a.materials.keys()], [...b.materials.keys()]);
  assert.deepEqual([...a.animSets.keys()], [...b.animSets.keys()]);
});

test('census: 全部 bzip .X 可解析（1,173 檔；已知損壞 1 → 容錯；fixture 缺 → skip）', (t) => {
  if (!existsSync(DIR)) return t.skip('dir missing');
  let bzip = 0;
  let parsed = 0;
  let txt = 0;
  const failed: string[] = [];
  for (const fn of readdirSync(DIR)) {
    if (!fn.toLowerCase().endsWith('.x')) continue;
    const bytes = loadBytes(`${DIR}/${fn}`);
    const magic = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
    if (magic === 'xof 0303bzip') {
      bzip++;
      try {
        const d = parseXFileBytes(bytes); // token/深度對帳在 parser 內
        assert.ok(Array.isArray(d.frames) && d.materials instanceof Map);
        parsed++;
      } catch {
        failed.push(fn);
      }
    } else if (magic.startsWith('xof 0303txt')) {
      txt++;
      const d = parseXFileBytes(bytes);
      assert.ok(d.frames.length >= 1, fn);
    } else if (magic === 'xof 0303bin ') {
      const d = parseXFileBytes(bytes); // 純二進位 1 檔（DownEffect_ShockWave.X）
      assert.ok(Array.isArray(d.frames), fn);
      txt++; // 計入「非 bzip 可解析」
    }
  }
  assert.ok(bzip >= 1000, `bzip=${bzip}`);
  // 已知損壞僅 A_AYR_STEAL_SOUL_SHADOW_E.X（member11 流損毀，見 xfileBin.ts 檔頭）
  assert.ok(failed.length <= 2, `unexpected parse failures: ${failed.join(', ')}`);
  assert.ok(parsed >= bzip - 2, `parsed=${parsed}/${bzip}`);
  assert.ok(txt >= 8, `txt=${txt}`);
});

test('parseXFileBytes: 非 xof 非 KSM 頭明確 throw（走 xMeshFailed HUD）', () => {
  // Part B 後：'KSM ' 已路由 ksmX（真檔由 ksmX.test 覆蓋）；此處驗垃圾頭
  const garbage = new TextEncoder().encode('ZZZZ\x00\x02\x00\x00rest-of-file');
  assert.throws(() => parseXFileBytes(garbage), /unknown header/);
});

test('parseBinaryX: 合成二進位流（NAME/OPEN/CLOSE 最小樹）', () => {
  // 手編：Frame Root { FrameTransformMatrix{ I } }
  const parts: number[] = [];
  const u16 = (v: number): void => { parts.push(v & 0xff, (v >> 8) & 0xff); };
  const u32 = (v: number): void => { parts.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff); };
  const name = (s: string): void => {
    u16(1); u32(s.length);
    for (let i = 0; i < s.length; i++) parts.push(s.charCodeAt(i));
  };
  const f32arr = (a: number[]): void => {
    u16(7); u32(a.length);
    const buf = new ArrayBuffer(a.length * 4);
    const dv = new DataView(buf);
    a.forEach((v, i) => dv.setFloat32(i * 4, v, true));
    for (let i = 0; i < buf.byteLength; i++) parts.push(new Uint8Array(buf)[i]);
  };
  name('Frame'); name('Root'); u16(0x0a);
  name('FrameTransformMatrix'); u16(0x0a);
  f32arr([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 7, 8, 9, 1]);
  u16(0x0b); // FTM
  u16(0x0b); // Frame
  const d = parseBinaryX(new Uint8Array(parts));
  assert.equal(d.frames.length, 1);
  assert.equal(d.frames[0].name, 'Root');
  assert.deepEqual(d.frames[0].matrix, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 7, 8, 9, 1]);
});
