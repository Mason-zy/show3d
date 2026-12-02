import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

let draco = null;
let ktx2 = null;
let rendererRef = null;

/* 1×1 中性灰，用来顶替缺失的贴图 */
const GRAY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/**
 * 有些导出器（Omniverse GLTF Converter）会把没导出的贴图写成
 * `"bufferView": -1`，three 读到这里会直接抛
 * "Cannot read properties of undefined (reading 'extensions')"。
 * 打开文件前先把这类坏引用换成 1×1 占位图，返回被替换的张数。
 */
function patchBrokenImages(json) {
  if (!json || !Array.isArray(json.images)) return 0;
  const bvCount = json.bufferViews?.length || 0;
  let fixed = 0;

  for (const img of json.images) {
    const bv = img.bufferView;
    if (bv === undefined) continue;
    if (bv >= 0 && bv < bvCount) continue;
    delete img.bufferView;
    img.mimeType = 'image/png';
    img.uri = GRAY_PNG;
    fixed++;
  }
  return fixed;
}

/** 读 GLB 的 JSON / BIN 两个 chunk；不是 GLB 返回 null */
function readGlb(buf) {
  if (buf.byteLength < 20) return null;
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) return null; // 'glTF'
  const total = Math.min(dv.getUint32(8, true), buf.byteLength);
  let off = 12;
  let json = null;
  let bin = null;
  while (off + 8 <= total) {
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
    const body = new Uint8Array(buf, off + 8, Math.min(len, total - off - 8));
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(body));
    else if (type === 0x004e4942) bin = body;
    off += 8 + len;
  }
  return json ? { json, bin } : null;
}

/** 用改过的 JSON 重新拼一个 GLB，BIN 原样搬过去 */
function rebuildGlb(json, bin) {
  const jb = new TextEncoder().encode(JSON.stringify(json));
  const jPad = (4 - (jb.length % 4)) % 4;
  const binLen = bin ? bin.length : 0;
  const bPad = bin ? (4 - (binLen % 4)) % 4 : 0;
  const total = 12 + 8 + jb.length + jPad + (bin ? 8 + binLen + bPad : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);

  out.set([0x67, 0x6c, 0x54, 0x46], 0); // glTF
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jb.length + jPad, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jb, 20);
  out.fill(0x20, 20 + jb.length, 20 + jb.length + jPad);

  if (bin) {
    const o = 20 + jb.length + jPad;
    dv.setUint32(o, binLen + bPad, true);
    dv.setUint32(o + 4, 0x004e4942, true);
    out.set(bin, o + 8);
  }
  return out;
}

function asset(p) {
  return new URL(p, document.baseURI).href;
}

function getDraco() {
  if (!draco) {
    draco = new DRACOLoader();
    draco.setDecoderPath(asset('draco/'));
    draco.setDecoderConfig({ type: 'wasm' });
  }
  return draco;
}

function getKtx2(renderer) {
  if (!ktx2 && renderer) {
    ktx2 = new KTX2Loader().setTranscoderPath(asset('basis/')).detectSupport(renderer);
    rendererRef = renderer;
  }
  return ktx2;
}

export const gltfLoader = {
  label: 'GLB / glTF',
  kind: '模型',
  kinds: ['模型', '点云'],
  exts: ['glb', 'gltf'],
  async load(files, main, ctx) {
    const loader = new GLTFLoader(ctx.manager);
    loader.setDRACOLoader(getDraco());
    const ktx = getKtx2(ctx.renderer);
    if (ktx) loader.setKTX2Loader(ktx);
    loader.setMeshoptDecoder(MeshoptDecoder);

    let gltf;
    let note;
    if (/\.glb$/i.test(main.name)) {
      // GLB 先看一眼贴图引用，坏的先补掉再交给 three
      const buf = await main.arrayBuffer();
      const glb = readGlb(buf);
      const fixed = glb ? patchBrokenImages(glb.json) : 0;
      if (glb && fixed) {
        gltf = await loader.parseAsync(rebuildGlb(glb.json, glb.bin).buffer, '');
        note = `${fixed} 张贴图缺失，已用占位图替代`;
      } else {
        gltf = await loader.parseAsync(buf, '');
      }
    } else {
      // .gltf 可能还有外部 .bin / 贴图，沿用 blob URL 让 manager 去映射
      const url = URL.createObjectURL(main);
      try {
        gltf = await loader.loadAsync(url);
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    const scene = gltf.scene || gltf.scenes?.[0];
    if (!scene) throw new Error('glTF 里没有可显示的场景');

    let hasPoints = false;
    scene.traverse((o) => {
      if (o.isPoints) hasPoints = true;
    });

    return {
      object3d: scene,
      kind: hasPoints ? 'both' : 'mesh',
      units: 'm',
      upAxis: 'y',
      animations: gltf.animations || [],
      note,
    };
  },
};
