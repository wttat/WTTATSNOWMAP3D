# WTTATSNOWMAP3D — 3D 交互式雪场地图

面向 **iOS Safari / 移动端浏览器 / PWA** 的纯静态 3D 雪场交互式地图前端（WWDC Liquid Glass 视觉规范），零后端依赖。支持雪山弱网离线缓存、**3D 天文太阳光影与山体自投影**、**60fps 连续顺坡第一人称视角漫游**、压雪/野雪/蘑菇道/地形公园/U型池/缆车中转站立体渲染、**4K WGS-84 实景卫星底图按需懒加载**、Open-Meteo 双海拔 7 天/逐小时气象（蒲福风级 + UV 紫外线 + 云量）以及雪道级 GPS 定位与 3D 联动指南针。

- **在线访问（HTTPS）**：https://wttat.github.io/WTTATSNOWMAP3D/
- **收录 6 个雪区共 18 座雪场**：
  - **崇礼**（5）：万龙 / 云顶 / 太舞 / 富龙 / 雪如意
  - **承德**（1）：金山岭
  - **吉林**（3）：北大湖 / 松花湖 / 长白山
  - **新疆**（4）：禾木吉克普林 / 可可托海 / 将军山 / 丝绸之路
  - **美国华盛顿州**（4）：斯诺夸尔米（含 Alpental）/ 史蒂文斯山口 / 水晶山 / 贝克山
  - **加拿大不列颠哥伦比亚省**（1）：惠斯勒黑梳山（含 Whistler、Blackcomb 和 PEAK 2 PEAK）

## 核心特性

- **高精度 3D 地形与 4K 实景**：采用 **Mapterhorn（Copernicus GLO-30 `Z12 512px`）** 高程源生成 3D 山体（超大雪场启用 `251×251` 加密网格，其余 `193×193`，统一 `uint16` 索引）；中国雪场使用 **Esri World Imagery**，美国雪场使用 **USGS The National Map** 公共正射航片，惠斯勒使用 **Copernicus Sentinel-2** 实景。影像按 UTM 网格烘焙至 **`4096×4096`** 并按需懒加载，默认「雪山」首屏零影像流量。
- **3D 太阳光影与阴阳坡模拟**：按雪场精确经纬度实时计算太阳轨迹弧与高度角，支持按需山体自投影（零帧率损耗）、全天快进播放、联动 Open-Meteo 云量与 UV 建议，以及雪道级「向阳直晒 / 半阴半阳 / 山脊背阴」实时判定。
- **60fps 顺坡视角漫游**：拖动海拔-坡度剖面或点击一键播放，镜头以连续弧长插值切到雪道后上方顺坡跟拍（自动防穿模、多段支道断层防穿山、播放时自动隐藏动态干扰标注）。
- **专业雪道与索道细节**：区分常规压雪道（实线）、野雪/道外（虚线）、蘑菇道（点段）、地形公园（橙色）、3D U 型池、4 类差异化 3D 缆车动画模型、3D 缆车中转站房及真实站房名；云顶/富龙/雪如意附带核实过的官方平均道宽与出处。
- **双海拔实时气象与雪道级定位**：Open-Meteo 山顶/山脚 7 天与 168h 逐小时预报（蒲福风级 0–12 级、大风预警、降雪量、UV 峰值与逐小时 UV）；WGS-84 零偏移雪道级 GPS 定位与左上角 60fps 联动指南针；定位箭头按 WMM2025 修正磁偏角，人在别的雪场时点「定位」会直接切过去。

华盛顿州与惠斯勒采用 WGS-84 / UTM 10N，气象和日照按当地时间计算：华盛顿州区分夏令时，惠斯勒自 2026 年 3 月起全年使用 UTC-07:00。界面仍使用中文与公制；雪道、缆车和夜场标记不代表雪场实时开放状态。

雪场选择器按「国家 → 雪区 → 雪场」浏览，展开时默认显示当前雪场所在国家。同一浏览器重新打开地图时会恢复上次成功加载的雪场；没有有效记录时默认打开万龙。

从「清单」选中雪道后，可点详情上的「收起」。底部小栏会保留雪道高亮，并显示雪道分级、3D 线路长度、最大坡度和平均坡度。点击小栏即可重新查看完整数据和剖面。

天气、日照和雪道详情的底部面板与右侧按钮组沿用同款玻璃样式。

雪道在清单、地图和详情中不显示编号，但仍可在清单中按原编号搜索。只有编号的雪道显示为「未命名雪道」；国外雪场及雪道使用原始英文名称，保留名称本身的数字。

## 目录结构

```text
WTTATSNOWMAP3D/
├── .github/
│   ├── copilot-instructions.md      # 跨 Session / 云端会话架构约束与新增雪场指南
│   └── workflows/
│       ├── build-resorts.yml        # 手动触发重编指定或全部雪场资产并自动联动部署
│       ├── deploy-pages.yml         # Push main 自动类型检查、测试、构建并发布 GitHub Pages（需先通过管线检查）
│       └── pipeline-checks.yml      # PR 与发布前：pyflakes 检查管线脚本并校验已提交的雪场数据包
├── packages/data-pipeline/          # 跨平台离线数据构建管线（Python，0 手工建模）
│   ├── requirements.txt
│   ├── scripts/
│   │   ├── fetch_openskidata.py     # 流式拉取 OpenSkiData 雪场矢量与点位
│   │   ├── build_resorts.py         # Mapterhorn GLO-30 DEM -> GLB 山体、贴图与 resort.json
│   │   ├── bake_satellite.py        # Esri、USGS 或 Sentinel-2 -> 4096px 零偏移影像
│   │   └── validate_bundle.py       # 校验数据包完整性（manifest 大小/sha256、地形范围）与体积预算
│   └── overrides/                   # 各雪场校准配置（中文道名、官方道宽、夜场、缆车参数）
├── apps/web/                        # React + TypeScript + Vite + Three.js + PWA 前端
│   ├── public/resorts/              # 离线构建产出的雪场静态资源包
│   └── src/
│       ├── engine/                  # 纯 TS Three.js 60fps 引擎（太阳阴影、顺坡漫游、U型池/中站、直驱 DOM 标签）
│       ├── bridge/                  # PWA 离线缓存、字节级加载进度、Open-Meteo 气象（含 UV/云量）、雪道级 GPS
│       ├── store/                   # Zustand 状态管理
│       └── components/              # Liquid Glass UI、日照时间轴、顺坡剖面图与逐小时天气条
└── docs/
    └── data-schema.md               # 坐标系、高程与 resort.json 数据契约规范
```

## 快速启动

### 1. 前端开发与生产构建
```bash
cd apps/web
npm install
npm run dev        # 本地开发预览
npm run typecheck  # TypeScript 严格类型检查
npm test           # 运行投影、坡度、日照天文、顺坡相机、气象 UV/蒲福风级与定位单测
npm run build      # 产出纯静态 dist/ 目录
```

### 2. 全自动刷新/重新生成 3D 山体与贴图数据（Windows / macOS / Linux 通用）
```bash
python3 -m venv packages/data-pipeline/.venv
packages/data-pipeline/.venv/bin/pip install -r packages/data-pipeline/requirements.txt

python3 packages/data-pipeline/scripts/fetch_openskidata.py
python3 packages/data-pipeline/scripts/build_resorts.py          # 可传具体 slug 仅重编单场
python3 packages/data-pipeline/scripts/bake_satellite.py       # 可传具体 slug 仅重焙单场 4K 卫片
python3 packages/data-pipeline/scripts/validate_bundle.py
```

OpenSkiData 每日更新，同一天反复构建请复用现有缓存，不重复下载全量数据。

`build_resorts.py` 先在 `packages/data-pipeline/cache/staging/` 生成新文件，所有指定雪场都成功后才替换已发布文件并写入 `manifest.json`；任一雪场失败时已发布数据保持不变。`validate_bundle.py` 会核对 `manifest.json` 记录的大小和 sha256、`terrain.glb` 范围与 `resort.json` 是否一致，并拒绝多余文件或未登记的雪场目录。

前端按 `manifest.json` 里的 sha256 给雪场文件加 `?v=` 版本号：重编后的文件会重新下载，离线时也只用同一次构建的整套文件，雪道和缆车不会对不上地形。文件内容与版本号不符时不会写入缓存。无需手动修改 `sw.js` 的缓存名。

构建时会把 `index.html`、JS/CSS 等启动所需文件及其 sha256 写进 `dist/sw.js`。Service Worker 安装时一次缓存整套文件，全部校验通过才启用，所以打开过一次（包括从主屏幕第一次启动）之后断网也能打开；打开过的雪场和雪场清单会同时缓存。每次部署都会生成新的 `sw.js`，浏览器会自动更新这套文件。

## 数据署名与许可

- 雪道、缆车与特色点位矢量：Data from OpenSkiData / OpenSkiMap.org, © OpenStreetMap contributors (ODbL), Skimap.org, Who's On First
- 地形高程与实景底图：Elevation via Mapterhorn (Copernicus GLO-30, fallback AWS Terrain Tiles); Satellite imagery © Esri World Imagery; U.S. orthoimagery: USDA, USGS The National Map. Contains modified Copernicus Sentinel data 2026.
- 实时与逐小时气象预报：Weather forecast by Open-Meteo.com (CC BY 4.0)
