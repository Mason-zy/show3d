# show3d — 点云与模型查看台

浏览器里直接打开 3D 文件，不上传、不装软件。点云和网格都在同一个视口里看。

![预览](docs/preview.jpg)

```bash
npm install
npm run dev        # http://localhost:5178
```

打开后直接拖文件进视口，或点左侧「示例」。

## 支持格式

| 格式 | 说明 |
|---|---|
| `.glb` `.gltf` | 支持 Draco、KTX2、Meshopt 压缩 |
| `.obj` (+ `.mtl` + 贴图) | 同批次一起拖进来即可 |
| `.stl` | 二进制与 ASCII |
| `.fbx` | 二进制与 ASCII |
| `.step` `.stp` `.iges` `.igs` `.brep` `.brp` | CAD 实体（B-rep），靠 OpenCASCADE 的 WASM 内核三角化；AP203 / AP214 / AP242 常见；首次打开先加载约 3 MB（gzip）内核，之后复用 |
| `.ply` | 自动分辨网格、点云、高斯泼溅三种内容；保留 `intensity` 属性 |
| `.pcd` | ASCII / binary |
| `.las` `.laz` | LAS 1.2–1.4，点格式 0–10；保留 RGB、分类与回波强度；LAZ 靠 WASM 解压 |
| `.xyz` `.txt` `.pts` `.csv` | `x y z [r g b]`，逗号或空格分隔 |
| `.jsonl` `.json` | 扫描位姿轨迹。认 `sensor_pose.position`、`pos`、`translation` 等写法，也认 `stations` / `poses` / `frames` 里挂的站点表；角度带 `_deg` 或明显大于 π 时按度，否则按弧度；没有朝向就只画站点和路径 |

明确不支持：`.blend`（浏览器无法可靠解析）、`.dwg`、`.max`、`.skp`、`.e57`。

## 功能

- 拖拽打开，可一次拖多个文件，每个文件一个标签页
- **叠加模式**：顶栏点「叠加」后，新打开的文件挂到当前场景里，不新建标签；各来源保持原始相对位置，
  侧栏「图层」逐行列出，勾选框单独控制显示/隐藏，`×` 移除该层（删光了整个标签关闭）；
  着色里多出「来源」一档，按来源分色
- 标签页切换不重新解析；每个标签记住自己的视角、着色和点大小
- 把 `.ply` 和位姿文件（`.jsonl` 或 `.json`）一起拖进来，轨迹会自动叠到点云上（共用同一个原点）
- 着色：按高度色带 / 文件原色 / 分类色 / 强度灰度 / 单色（后两种只在文件带对应属性时出现）；
  网格的「原色」保持文件自带材质（贴图、法线、粗糙度）不动
- 点大小调节，大量点时自动缩小
- 视口左下角比例尺随缩放变化（LAS 系按米，其它格式只显示数值）
- 底部读数条：光标坐标、点数、面数、帧率
- 双击视口或点「居中」重新取景
- 截图保存为 PNG
- 所有解码在本机浏览器完成，文件不会上传

## 已知限制

- **LAZ 解压是同步的**，`laz-perf` 的逐点接口约 2 µs/点：300 万点约 8 秒，1000 万点约 25 秒。期间有进度提示，界面不会冻结。
- **千万点级别帧率取决于显卡**。没有做 LOD / 八叉树流式加载；再大的数据建议先转 COPC 或切片。
- FBX 只做了加载验证，没有覆盖复杂骨骼动画场景。
- **CAD 内核不做 shape healing**。少数 STEP 文件的个别曲面内核无法三角化，回传的面没有内部三角形，渲染出来是「只有轮廓、能看穿的空壳」。这是上游的已知限制，不是 bug。
- **CAD 大装配体会卡**。WASM 单线程，亚 MB 文件几百毫秒，10 MB 级要数秒，50 MB 以上会出现可感知停顿。
- `.e57` 与 IFC 尚未接入。

## 结构

```
src/
  main.js              载入管线 + 界面接线
  core/viewer.js       场景、相机取景、着色、比例尺
  core/colors.js       高度色带与分类色板（sRGB→线性转换）
  loaders/registry.js  扩展名 → loader 分发
  loaders/step.js      STEP/IGES/BREP（懒加载 OpenCASCADE WASM 内核）
  loaders/*.js         各格式解析
public/occt/           CAD 内核（occt-import-js + .wasm，打开 CAD 文件时才注入）
tools/
  make-samples.mjs     生成 public/samples 下的示例文件
  make-laz.py          scan.las → scan.laz（需要 laspy + lazrs）
  probe-laz.mjs        LAZ 解码耗时剖析
  probe-poses.mjs      位姿文件解析自检：认出多少站位、怎么分组
```

## 示例文件

```bash
npm run samples                  # 重新生成 GLB/OBJ/STL/PLY/PCD/LAS/XYZ 示例
python tools/make-laz.py         # 生成 scan.laz，需要 pip install laspy lazrs
```

## 技术备注

- 线上排查用 `?debug` 打开页面会在 `window.__show3d` 挂上 `viewer` / `content` / `docs`，
  可以直接查场景、相机和文档状态（开发模式下自动挂上）。
- **世界坐标是 Z 轴朝上**（测绘惯例）。LAS/LAZ/PCD/XYZ/PLY/STL 直接按原坐标显示，
  底部读数就是文件里的真实坐标；glTF/OBJ/FBX 是 Y 朝上的，导入时转 90°。
- 顶点色按线性空间写入（three 的颜色管理），否则点云会整体发白。
  但 **PLY/PCD 不要再转一次**：three 的 PLYLoader、PCDLoader 内部已经做过
  `sRGB→线性`，再转会把颜色压暗一层（灰色 224 会显示成 190）。
- **`property double` 的 PLY 要转成 float32**：WebGL 没有双精度顶点属性，
  three 的 `WebGLAttributes` 遇到 `Float64Array` 会直接抛 unsupported，画面一片空白
  （Open3D 导出的 PLY 就是 double）。
- 网格材质用 `DoubleSide`：第三方导出的文件绕序经常不一致，靠背面剔除会丢面。
- 场景带一张程序生成的反射环境贴图：glTF 的金属材质没有环境就是一团黑。
- 网格文档用 ACES 色调映射（接近 Blender 的 Filmic/AgX，高光不会糊成一片白），
  点云保持线性输出，否则色带会被压暗。
- `laz-perf` 的 `LASZip.open()` 必须传入**完整 LAZ 文件**，只给点数据段会抛 C++ 异常。
- **有的 GLB 会带 `"images[].bufferView": -1`**（Omniverse GLTF Converter 对没导出的 UDIM 贴图就是这么写的），
  three 读到这里会抛 `Cannot read properties of undefined (reading 'extensions')`。
  加载前先扫一遍 images，坏的换成 1×1 占位图和 data URI，并在提示里说明缺了几张。
- **CAD 内核是 UMD 全局工厂**（`occtimportjs().then(engine => ...)`），不是 ESM，所以走 `<script>` 注入而不是 `import`。
  `locateFile` 必须指向 `occt/` 同目录，否则运行时找不到同名 `.wasm`；engine promise 要缓存，
  首次要花数百毫秒到数秒实例化，之后复用。主 bundle 里不含引擎代码，首屏零成本。
- **这一版 `occt-import-js` 的 `root` 树不带 `meshIndex`**，无法从树节点找回对应的网格。
  几何只能按 `result.meshes[]` 的顺序遍历，树上的名字用于给网格命名。
- `brep_faces` 是 `[{first, last, color}]` 的**三角形区间**（不是索引区间），切片时 `first * 3` 起算；
  顶点索引仍是全局的，拆成多个 geometry 时不需要重排 `position`。

## 部署

已上线：**https://kit-server.tailb014af.ts.net/show3d/**

静态站点，构建产物用相对路径，放域名根或子路径都能跑。

```bash
bash tools/deploy-gx.sh      # 构建 → 打包 → scp → 解包 → 自检
```

gx 上的容器（文件挂载，更新内容不用重启）：

```bash
docker run -d --name show3d --restart unless-stopped \
  -p 172.17.0.1:18080:80 \
  -v /data/home/kit/Project/show3d/html:/usr/share/nginx/html:ro \
  -v /data/home/kit/Project/show3d/nginx.conf:/etc/nginx/conf.d/default.conf:ro \
  nginx:1.27-alpine
```

只绑定 docker 网桥地址，公网 IP 直连不可达。对外走 Tailscale Funnel：

```bash
docker exec kit-tailscale tailscale funnel --bg \
  --set-path=/show3d http://172.17.0.1:18080/show3d
```

注意 Funnel **会剥掉挂载前缀**，所以目标 URL 里要再写一遍 `/show3d`。
