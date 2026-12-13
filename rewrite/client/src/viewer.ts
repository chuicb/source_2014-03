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
import { collectMeshes, parseXFile, type XMaterial, type XMesh } from './xfile';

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
let raf = 0;
let disposed = false;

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

function frameRoot(file: ReturnType<typeof parseXFile>): THREE.Group {
  const root = new THREE.Group();
  for (const { mesh, matrix } of collectMeshes(file)) {
    const holder = new THREE.Group();
    if (matrix) holder.matrix.fromArray(matrix); // .x row-major → three column-major transpose
    holder.matrixAutoUpdate = !matrix;
    root.add(holder);
    void buildMeshHolder(mesh, holder);
  }
  return root;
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
): Promise<{ center: THREE.Vector3; dist: number } | null> {
  currentEntry = entry;
  info.textContent = `loading ${entry.model} …`;
  const buf = await (await fetch(entry.model)).arrayBuffer();
  const file = parseXFile(new Uint8Array(buf));
  const meshes = collectMeshes(file);
  pendingBuilds.length = 0;
  const root = frameRoot(file);
  await Promise.all(pendingBuilds);
  scene.add(root);

  const box = new THREE.Box3().setFromObject(root);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;

  info.textContent =
    `${entry.entry} — ${meshes.length} meshes, ` +
    `${entry.bytes}→${entry.uncompressed}B (MSZIP), ${entry.why}`;
  return { center, dist: maxDim * 2.0 };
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
  const closeBtn = document.createElement('button');
  closeBtn.textContent = 'Close';
  bar.append(title, select, closeBtn);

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
    // clear previous model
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
      }
      log?.('sys', `[model] ${entry.entry} — ${entry.why}`);
    } catch (e) {
      info.textContent = `error: ${e instanceof Error ? e.message : String(e)}`;
      log?.('err', `[model] ${String(e)}`);
    }
  };

  select.addEventListener('change', () => void show());
  closeBtn.addEventListener('click', closeModelViewer);

  const tick = (): void => {
    if (disposed) return;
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
  controls?.dispose();
  controls = null;
  renderer?.dispose();
  renderer = null;
  overlay.remove();
  overlay = null;
  currentEntry = null;
}
