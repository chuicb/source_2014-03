/**
 * C5 remainder — three.js model viewer for the baked KOM meshes.
 *
 * Loads `public/models/manifest.json`, parses each binary `.x` with
 * `xfile.ts`, builds a static three.js scene (frame matrices applied,
 * DXT surfaces via the stock DDSLoader) with orbit controls. The canvas2D
 * game view is untouched — this overlay is opened from its own button.
 *
 * v1 scope: static pose (no AnimationSet playback), text `.x` unsupported.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DDSLoader } from 'three/addons/loaders/DDSLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import {
  collectMeshes,
  parseXFile,
  type XAnimChannel,
  type XFile,
  type XMaterial,
  type XMesh,
} from './xfile';

/** DX default when AnimTicksPerSecond is absent (MS .x spec) */
const DEFAULT_TICKS_PER_SECOND = 3000;

interface ManifestEntry {
  model: string;
  entry: string;
  kom: string;
  textures: string[];
  bytes: number;
  uncompressed: number;
  why: string;
}

let overlay: HTMLDivElement | null = null;
let renderer: THREE.WebGLRenderer | null = null;
let controls: OrbitControls | null = null;
let mixer: THREE.AnimationMixer | null = null;
let playActions: THREE.AnimationAction[] = [];
let animPaused = false;
let raf = 0;
let disposed = false;
const clock = new THREE.Clock();

const ddsLoader = new DDSLoader();
const tgaLoader = new TGALoader();
const plainLoader = new THREE.TextureLoader();
const texCache = new Map<string, Promise<THREE.Texture | null>>();

function loadTexture(url: string): Promise<THREE.Texture | null> {
  let p = texCache.get(url);
  if (!p) {
    const lower = url.toLowerCase();
    const loader = lower.endsWith('.dds') ? ddsLoader
      : lower.endsWith('.tga') ? tgaLoader
      : plainLoader;
    p = new Promise<THREE.Texture | null>((resolve) => {
      loader.load(
        url,
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.needsUpdate = true;
          resolve(tex);
        },
        undefined,
        () => resolve(null),
      );
    });
    texCache.set(url, p);
  }
  return p;
}

/** resolve a mesh texture basename against the manifest's texture list */
function textureUrl(entry: ManifestEntry, texName: string): string | null {
  const base = texName.split(/[/\\]/).pop() ?? texName;
  const hit = entry.textures.find((t) => t.split('/').pop() === base);
  return hit ?? null;
}

async function buildMaterial(
  entry: ManifestEntry,
  mat: XMaterial,
): Promise<THREE.MeshPhongMaterial> {
  const color = new THREE.Color(mat.diffuse[0], mat.diffuse[1], mat.diffuse[2]);
  const params: THREE.MeshPhongMaterialParameters = {
    color,
    specular: new THREE.Color(...mat.specular),
    shininess: Math.min(128, mat.power),
    transparent: mat.diffuse[3] < 1,
    opacity: mat.diffuse[3],
  };
  const texRef = mat.textures[0];
  if (texRef) {
    const url = textureUrl(entry, texRef);
    if (url) {
      const tex = await loadTexture(url);
      if (tex) params.map = tex;
    }
  }
  return new THREE.MeshPhongMaterial(params);
}

async function buildMesh(
  entry: ManifestEntry,
  xmesh: XMesh,
): Promise<THREE.Mesh> {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(xmesh.positions, 3));
  if (xmesh.texCoords.length / 2 === xmesh.positions.length / 3) {
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(xmesh.texCoords, 2));
  }
  const useBakedNormals =
    xmesh.normals.length === xmesh.positions.length &&
    xmesh.normalFaces.length === xmesh.faces.length;
  if (useBakedNormals) {
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(xmesh.normals, 3));
  }

  // triangulate (fan) and group faces by material so one mesh can carry
  // several materials/textures
  const mats: XMaterial[] = xmesh.materials.length > 0 ? xmesh.materials : [{
    name: 'default',
    diffuse: [0.7, 0.7, 0.7, 1],
    power: 8,
    specular: [0.1, 0.1, 0.1],
    emissive: [0, 0, 0],
    textures: [],
  }];
  const order = xmesh.faces.map((face, i) => ({
    face,
    mat: Math.min(xmesh.faceMaterials[i] ?? 0, mats.length - 1),
  }));
  order.sort((a, b) => a.mat - b.mat);

  const indices: number[] = [];
  const threeMats: THREE.MeshPhongMaterial[] = [];
  let groupStart = 0;
  let currentMat = -1;
  for (const { face, mat } of order) {
    if (mat !== currentMat) {
      if (currentMat >= 0) geo.addGroup(groupStart, indices.length - groupStart, currentMat);
      currentMat = mat;
      groupStart = indices.length;
      threeMats.push(await buildMaterial(entry, mats[mat]));
    }
    for (let k = 1; k < face.length - 1; k++) {
      indices.push(face[0], face[k], face[k + 1]);
    }
  }
  if (currentMat >= 0) geo.addGroup(groupStart, indices.length - groupStart, currentMat);
  geo.setIndex(indices);
  if (!useBakedNormals) geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, threeMats);
  mesh.name = xmesh.name;
  return mesh;
}

function frameRoot(file: XFile): { root: THREE.Group; byName: Map<string, THREE.Object3D> } {
  const root = new THREE.Group();
  const byName = new Map<string, THREE.Object3D>();
  type FrameT = XFile['frames'][number];

  const buildFrame = (frame: FrameT, parent: THREE.Object3D): void => {
    const holder = new THREE.Group();
    holder.name = frame.name;
    if (frame.matrix) {
      // .x row-major → three column-major transpose (same fromArray trick
      // as before), but decomposed into TRS so AnimationMixer tracks can
      // override the local transform (matrixAutoUpdate=false would ignore them)
      const m = new THREE.Matrix4().fromArray(frame.matrix);
      m.decompose(holder.position, holder.quaternion, holder.scale);
    }
    parent.add(holder);
    if (!byName.has(frame.name)) byName.set(frame.name, holder);
    for (const child of frame.children) buildFrame(child, holder);
    for (const mesh of frame.meshes) void buildMeshHolder(mesh, holder);
  };
  for (const frame of file.frames) buildFrame(frame, root);
  for (const { mesh, matrix } of collectMeshes(file)) {
    // global meshes (no frame) keep the direct matrix path
    const holder = new THREE.Group();
    if (matrix) {
      const m = new THREE.Matrix4().fromArray(matrix);
      m.decompose(holder.position, holder.quaternion, holder.scale);
    }
    root.add(holder);
    void buildMeshHolder(mesh, holder);
  }
  return { root, byName };
}

/**
 * Build one AnimationClip per AnimationSet: type0 quat (wxyz → three xyzw),
 * type1 scale, type2 position, type3/4 matrix (decomposed to TRS).
 * Channels whose bone name matches no frame are skipped.
 */
export function buildClips(
  file: XFile,
  byName: Map<string, THREE.Object3D>,
  tps: number,
): { clips: THREE.AnimationClip[]; bound: number; skipped: number } {
  const clips: THREE.AnimationClip[] = [];
  let bound = 0;
  let skipped = 0;
  for (const set of file.animations) {
    const tracks: THREE.KeyframeTrack[] = [];
    for (const channel of set.channels) {
      const target = channel.boneName ? byName.get(channel.boneName) : undefined;
      if (!target || channel.keys.length === 0) {
        skipped += 1;
        continue;
      }
      bound += 1;
      const uuid = target.uuid;
      // group keys by type (one Animation may hold several AnimationKey objs)
      const byType = new Map<number, typeof channel.keys>();
      for (const key of channel.keys) {
        const list = byType.get(key.type) ?? [];
        list.push(key);
        byType.set(key.type, list);
      }
      for (const [type, rawKeys] of byType) {
        // multiple AnimationKey blocks restart at 0 and some exporters emit
        // duplicate times — sort, then keep the LAST value at each instant
        // (equal times would otherwise divide-by-zero in the interpolant)
        const keys = [...rawKeys].sort((a, b) => a.time - b.time);
        const deduped: typeof keys = [];
        for (const k of keys) {
          if (deduped.length > 0 && deduped[deduped.length - 1].time === k.time) {
            deduped.pop();
          }
          deduped.push(k);
        }
        const times = deduped.map((k) => k.time / tps);
        if (type === 0) {
          const values: number[] = [];
          for (const k of deduped) {
            const [w, x, y, z] = k.values; // .x stores w,x,y,z
            values.push(x, y, z, w); // three track order x,y,z,w
          }
          tracks.push(new THREE.QuaternionKeyframeTrack(
            `${uuid}.quaternion`, times, values));
        } else if (type === 1) {
          const values: number[] = [];
          for (const k of deduped) values.push(...k.values);
          tracks.push(new THREE.VectorKeyframeTrack(`${uuid}.scale`, times, values));
        } else if (type === 2) {
          const values: number[] = [];
          for (const k of deduped) values.push(...k.values);
          tracks.push(new THREE.VectorKeyframeTrack(`${uuid}.position`, times, values));
        } else if (type === 3 || type === 4) {
          const pos: number[] = [];
          const quat: number[] = [];
          const scale: number[] = [];
          const m = new THREE.Matrix4();
          const p = new THREE.Vector3();
          const q = new THREE.Quaternion();
          const s = new THREE.Vector3();
          for (const k of deduped) {
            m.fromArray(k.values); // same row-major→transpose trick
            m.decompose(p, q, s);
            pos.push(p.x, p.y, p.z);
            quat.push(q.x, q.y, q.z, q.w);
            scale.push(s.x, s.y, s.z);
          }
          tracks.push(new THREE.VectorKeyframeTrack(`${uuid}.position`, times, pos));
          tracks.push(new THREE.QuaternionKeyframeTrack(`${uuid}.quaternion`, times, quat));
          tracks.push(new THREE.VectorKeyframeTrack(`${uuid}.scale`, times, scale));
        }
      }
    }
    if (tracks.length > 0) {
      // duration -1 = derive from tracks
      clips.push(new THREE.AnimationClip(set.name, -1, tracks));
    }
  }
  return { clips, bound, skipped };
}

// buildMesh is async (textures); collect promises so callers can await
const pendingBuilds: Promise<void>[] = [];
function buildMeshHolder(mesh: XMesh, holder: THREE.Group): Promise<void> {
  const p = (async () => {
    // entry resolved later via currentEntry — see loadModel
    const entry = currentEntry;
    if (!entry) return;
    holder.add(await buildMesh(entry, mesh));
  })();
  pendingBuilds.push(p);
  return p;
}

let currentEntry: ManifestEntry | null = null;

async function loadModel(
  scene: THREE.Scene,
  entry: ManifestEntry,
  info: HTMLElement,
): Promise<{ center: THREE.Vector3; dist: number; clips: THREE.AnimationClip[] } | null> {
  currentEntry = entry;
  info.textContent = `loading ${entry.model} …`;
  const buf = await (await fetch(entry.model)).arrayBuffer();
  const file = parseXFile(new Uint8Array(buf));
  const meshes = collectMeshes(file);
  pendingBuilds.length = 0;
  const { root, byName } = frameRoot(file);
  await Promise.all(pendingBuilds);
  scene.add(root);

  // AnimationSet playback: bind channels to frame holders by bone name.
  // Only ONE set plays at a time (multiple sets share bones — playing them
  // together would blend half-poses); the caller picks via playSet().
  mixer?.stopAllAction();
  mixer = null;
  playActions = [];
  animPaused = false;
  const tps = file.animTicksPerSecond ?? DEFAULT_TICKS_PER_SECOND;
  const { clips, bound, skipped } = buildClips(file, byName, tps);
  if (clips.length > 0) mixer = new THREE.AnimationMixer(root);

  const box = new THREE.Box3().setFromObject(root);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;

  const animPart = clips.length > 0
    ? `, anim ${clips.length} set(s) ${bound} bone(s)` +
      (skipped > 0 ? ` (${skipped} unbound)` : '') +
      (file.animTicksPerSecond == null ? `, ${tps} tps (default)` : '')
    : '';
  info.textContent =
    `${entry.entry} — ${meshes.length} meshes${animPart}, ` +
    `${entry.bytes}→${entry.uncompressed}B, ${entry.why}`;
  return { center, dist: maxDim * 2.0, clips };
}

export async function openModelViewer(
  log?: (cls: string, text: string) => void,
): Promise<void> {
  if (overlay) return;

  const manifest = (await (await fetch('models/manifest.json')).json()) as ManifestEntry[];
  if (manifest.length === 0) throw new Error('manifest.json is empty');

  disposed = false;
  const wrap = document.createElement('div');
  wrap.style.cssText =
    'position:fixed;inset:0;background:rgba(8,10,14,0.92);z-index:50;' +
    'display:flex;flex-direction:column;align-items:center;gap:10px;padding:24px;';

  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:center;';
  const title = document.createElement('span');
  title.textContent = '3D model viewer — KOM .x + DDS (three.js)';
  title.style.cssText = 'color:#7ec8ff;font-size:14px;';
  const select = document.createElement('select');
  for (const m of manifest) {
    const opt = document.createElement('option');
    opt.value = m.model;
    opt.textContent = `${m.model.replace('models/', '')} — ${m.entry}`;
    select.appendChild(opt);
  }
  select.style.cssText =
    'background:#0b0e13;color:#d7e0ea;border:1px solid #35475e;border-radius:4px;' +
    'padding:6px;font:inherit;font-size:12px;';
  const setSelect = document.createElement('select');
  setSelect.disabled = true;
  setSelect.title = 'AnimationSet to play (one at a time — sets share bones)';
  setSelect.style.cssText = select.style.cssText;
  const playBtn = document.createElement('button');
  playBtn.textContent = '⏸ anim';
  playBtn.disabled = true;
  playBtn.title = 'pause/resume AnimationSet playback';
  const closeBtn = document.createElement('button');
  closeBtn.textContent = 'Close';
  bar.append(title, select, setSelect, playBtn, closeBtn);

  const canvas = document.createElement('canvas');
  canvas.width = 760;
  canvas.height = 460;
  canvas.style.cssText =
    'border:1px solid #35475e;border-radius:8px;background:#10141a;';

  const info = document.createElement('div');
  info.style.cssText = 'color:#8a97a8;font-size:12px;min-height:16px;text-align:center;';

  wrap.append(bar, canvas, info);
  document.body.appendChild(wrap);
  overlay = wrap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x10141a);
  scene.add(new THREE.AmbientLight(0xffffff, 0.6));
  const key = new THREE.DirectionalLight(0xffffff, 1.2);
  key.position.set(1, 2, 3);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0x88aaff, 0.4);
  fill.position.set(-2, -1, -2);
  scene.add(fill);

  const camera = new THREE.PerspectiveCamera(45, canvas.width / canvas.height, 0.1, 1000);
  camera.position.set(2, 2, 4);

  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(canvas.width, canvas.height, false);

  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;

  const show = async (): Promise<void> => {
    // clear previous model (and its animation)
    mixer?.stopAllAction();
    mixer = null;
    playActions = [];
    for (let i = scene.children.length - 1; i >= 0; i--) {
      const child = scene.children[i];
      if (child instanceof THREE.Group || child instanceof THREE.Mesh) {
        scene.remove(child);
        child.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.geometry.dispose();
            const m = o.material;
            (Array.isArray(m) ? m : [m]).forEach((mm) => mm.dispose());
          }
        });
      }
    }
    const entry = manifest.find((m) => m.model === select.value) ?? manifest[0];
    try {
      const target = await loadModel(scene, entry, info);
      if (target) {
        const { center, dist } = target;
        camera.position.set(center.x + dist * 0.7, center.y + dist * 0.5, center.z + dist * 0.7);
        camera.near = Math.max(0.01, dist / 100);
        camera.far = dist * 20;
        camera.updateProjectionMatrix();
        controls!.target.copy(center);
        controls!.update();

        modelClips = target.clips;
        setSelect.textContent = '';
        for (const clip of modelClips) {
          const opt = document.createElement('option');
          opt.textContent = clip.name;
          setSelect.appendChild(opt);
        }
        setSelect.disabled = modelClips.length === 0;
        playBtn.disabled = modelClips.length === 0;
        if (modelClips.length > 0) playSet(0);
      }
      log?.('sys', `[model] ${entry.entry} — ${entry.why}` +
        (modelClips.length > 0
          ? ` (anim set "${modelClips[0].name}" of ${modelClips.length})`
          : ''));
    } catch (e) {
      info.textContent = `error: ${e instanceof Error ? e.message : String(e)}`;
      log?.('err', `[model] ${String(e)}`);
      playBtn.disabled = true;
      setSelect.disabled = true;
    }
  };

  // one AnimationSet at a time — the sets of a file share bones, so
  // simultaneous playback would blend them into half-poses
  let modelClips: THREE.AnimationClip[] = [];
  const playSet = (idx: number): void => {
    if (!mixer) return;
    mixer.stopAllAction();
    playActions = [];
    animPaused = false;
    const clip = modelClips[idx];
    if (clip) {
      const action = mixer.clipAction(clip);
      action.play();
      playActions.push(action);
    }
    playBtn.textContent = '⏸ anim';
  };

  select.addEventListener('change', () => void show());
  setSelect.addEventListener('change', () => playSet(setSelect.selectedIndex));
  closeBtn.addEventListener('click', closeModelViewer);
  playBtn.addEventListener('click', () => {
    if (!mixer || playActions.length === 0) return;
    animPaused = !animPaused;
    for (const action of playActions) action.paused = animPaused;
    playBtn.textContent = animPaused ? '▶ anim' : '⏸ anim';
  });

  const tick = (): void => {
    if (disposed) return;
    mixer?.update(clock.getDelta());
    controls?.update();
    renderer?.render(scene, camera);
    raf = requestAnimationFrame(tick);
  };
  void show().then(() => {
    if (!disposed) raf = requestAnimationFrame(tick);
  });
}

export function closeModelViewer(): void {
  if (!overlay) return;
  disposed = true;
  cancelAnimationFrame(raf);
  mixer?.stopAllAction();
  mixer = null;
  playActions = [];
  controls?.dispose();
  controls = null;
  renderer?.dispose();
  renderer = null;
  overlay.remove();
  overlay = null;
  currentEntry = null;
}
