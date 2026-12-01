import * as THREE from 'three';
import { extOf, baseOf } from './util.js';

/**
 * STEP / IGES / BREP 都是 B-rep 实体描述，浏览器没有原生解析能力，
 * 只能靠 OpenCascade 编译成的 WebAssembly 内核先三角化。
 *
 * 引擎是 occt-import-js（LGPL-2.1，封装 OpenCASCADE）。它是 UMD 全局工厂，
 * 不是 ESM，所以这里走 <script> 注入 + 缓存 engine promise：
 * 引擎实例化要几秒，只在第一次打开 CAD 文件时付一次代价。
 * 绝不能静态 import —— .wasm 有 3 MB，会拖慢首屏。
 */

const ASSET_DIR = 'occt/';
let enginePromise = null;

function asset(p) {
  return new URL(p, document.baseURI).href;
}

function injectScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('CAD 内核脚本加载失败'));
    document.head.appendChild(s);
  });
}

/** 缓存 engine promise；失败则清空，让下次重试能重新来一遍 */
function getEngine() {
  if (enginePromise) return enginePromise;

  enginePromise = (async () => {
    if (!window.occtimportjs) {
      await injectScript(asset(`${ASSET_DIR}occt-import-js.js`));
    }
    if (!window.occtimportjs) throw new Error('CAD 内核未就绪');

    // locateFile 必须指到同目录，否则运行时找不到同名 .wasm
    return await window.occtimportjs({
      locateFile: (file) => asset(`${ASSET_DIR}${file}`),
    });
  })();

  enginePromise.catch(() => {
    enginePromise = null;
  });
  return enginePromise;
}

/** 递归收集树上的节点名，供网格按出现顺序取名（occt 的 root 树不带 meshIndex） */
function collectNames(node, out = []) {
  if (!node) return out;
  if (node.name) out.push(node.name);
  for (const c of node.children || []) collectNames(c, out);
  return out;
}

/**
 * 一个 occt mesh → 一个 three Mesh（多色时拆成多个）。
 * brep_faces 是 [{first, last, color}] 的三角形区间，用来还原面颜色。
 */
function meshesToObjects(occtMesh, index) {
  const pos = occtMesh.attributes?.position?.array;
  if (!pos || !pos.length) return [];

  const nor = occtMesh.attributes?.normal?.array;
  const idx = occtMesh.index?.array;
  const faces = occtMesh.brep_faces || [];

  // 按连续同色区间分组；没有 brep_faces 就整块一组
  const groups = [];
  let cur = null;
  for (const f of faces) {
    const key = f.color ? f.color.join(',') : 'none';
    if (cur && cur.key === key) cur.last = f.last;
    else {
      cur = { key, color: f.color, first: f.first, last: f.last };
      groups.push(cur);
    }
  }
  if (!groups.length) groups.push({ key: 'none', color: null, first: 0, last: Infinity });

  const out = [];
  const defaultColor = 0x9aa6a0;

  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    if (nor && nor.length === pos.length) {
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
    }

    if (idx && idx.length) {
      if (groups.length > 1) {
        // 区间单位是三角形，按 3 个索引切；顶点索引仍是全局的，无需重排 position
        const start = g.first * 3;
        const end = Math.min((g.last + 1) * 3, idx.length);
        geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idx.slice(start, end)), 1));
      } else {
        geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
      }
    }

    if (!geo.getAttribute('normal')) geo.computeVertexNormals();

    const material = new THREE.MeshStandardMaterial({
      color: g.color
        ? new THREE.Color().setRGB(g.color[0], g.color[1], g.color[2])
        : new THREE.Color(defaultColor),
      roughness: 0.62,
      metalness: 0.06,
      // CAD 导出的绕序经常不一致，不能靠背面剔除
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geo, material);
    mesh.name = occtMesh.name || `cad-${index}`;
    out.push(mesh);
  }

  return out;
}

function readByExt(ext) {
  if (ext === 'stp' || ext === 'step') return 'ReadStepFile';
  if (ext === 'igs' || ext === 'iges') return 'ReadIgesFile';
  if (ext === 'brp' || ext === 'brep') return 'ReadBrepFile';
  return null;
}

export const stepLoader = {
  label: 'STEP / IGES / BREP',
  kind: '模型',
  kinds: ['模型'],
  exts: ['step', 'stp', 'iges', 'igs', 'brep', 'brp'],
  async load(files, main) {
    const ext = extOf(main.name);
    const fn = readByExt(ext);
    if (!fn) throw new Error(`暂不支持 .${ext}`);

    const engine = await getEngine();
    if (typeof engine[fn] !== 'function') throw new Error('CAD 内核缺少该格式的读取器');

    const buf = await main.arrayBuffer();
    const result = engine[fn](new Uint8Array(buf), null);

    if (!result || !result.success) {
      throw new Error('CAD 解析失败（文件可能不完整或版本过高）');
    }
    if (!result.meshes || !result.meshes.length) {
      throw new Error('文件里没有可三角化的实体');
    }

    // 这一版 occt 的 root 树不带 meshIndex，网格只能按 meshes[] 顺序取；
    // 树上的名字用于给网格命名，方便以后做装配树面板。
    const names = collectNames(result.root);
    const group = new THREE.Group();
    let meshCount = 0;

    result.meshes.forEach((m, i) => {
      const objects = meshesToObjects(m, i);
      objects.forEach((obj, k) => {
        // 名字对齐：一个 occt mesh 拆成多块时只给第一块挂树名
        if (k === 0 && names[i] && !obj.name) obj.name = names[i];
        group.add(obj);
        meshCount++;
      });
    });

    if (!group.children.length) throw new Error('文件里没有可显示的内容');

    return {
      object3d: group,
      kind: 'mesh',
      // STEP 没有统一单位约定，交给查看器按原始坐标显示
      units: null,
      upAxis: 'z',
      sourceName: baseOf(main.name),
      detail: `${meshCount} 个实体`,
    };
  },
};
