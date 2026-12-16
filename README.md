# WTTATSNOWMAP3D — 3D 交互式雪场地图

面向 **iOS Safari / 移动端浏览器 / PWA** 的纯静态 3D 雪场交互式地图前端，零后端依赖，支持雪山弱网离线缓存、雪道坡度/长度/落差剖面联动分析、立体 3D 缆车结构、高清 WGS-84 实景卫星底图、Open-Meteo 山顶/山脚双海拔 7 天与逐小时天气（蒲福风级）以及雪道级 GPS 定位。

- **在线访问（HTTPS）**：https://wttat.github.io/WTTATSNOWMAP3D/
- **已配置雪区与雪场**：崇礼（万龙 / 云顶 / 太舞 / 富龙）、吉林（北大湖 / 松花湖）、新疆（禾木吉克普林 / 可可托海 / 将军山 / 丝绸之路）

## 目录结构

```text
WTTATSNOWMAP3D/
├── .github/
│   ├── copilot-instructions.md    # 跨 Session / 云端会话自动化更新与新增雪场指南
│   └── workflows/deploy-pages.yml # Push main 自动校验构建并发布 GitHub Pages
├── packages/data-pipeline/        # 跨平台离线数据构建管线（Python，0 手工建模）
│   ├── requirements.txt
│   ├── scripts/
│   │   ├── fetch_openskidata.py   # 流式拉取 OpenSkiData 目标雪场原始 3D 矢量
│   │   ├── build_resorts.py       # AWS Terrarium DEM -> GLB 山体、雪山/坡度贴图与 resort.json
│   │   ├── bake_satellite.py      # Esri World Imagery Z15 -> 2048px 零偏移 satellite.webp
│   │   └── validate_bundle.py     # 自动校验全部资源包完整性与移动端体积预算
│   └── overrides/                 # 各雪场人工校准配置（中文道名、夜场、缆车参数）
├── apps/web/                      # React + TypeScript + Vite + Three.js + PWA 前端
│   ├── public/resorts/            # 离线构建产出的雪场静态资源包（~3 MB/场含实景）
│   └── src/
│       ├── engine/                # 纯 TS Three.js 60fps 渲染内核（含直驱 DOM 标签与射线贴地）
│       ├── bridge/                # PWA 离线缓存、Open-Meteo 气象、雪道级 GPS 与指南针朝向
│       ├── store/                 # Zustand 状态管理
│       └── components/            # iOS 风格交互 UI、联动海拔-坡度剖面图与逐小时天气条
└── docs/
    └── data-schema.md             # 坐标系、高程与 resort.json 数据契约规范
```

## 快速启动

### 1. 前端开发与生产构建
```bash
cd apps/web
npm install
npm run dev        # 本地开发预览
npm run typecheck  # TypeScript 严格类型检查
npm test           # 运行投影、坡度、气象蒲福风级与雪道级定位单测
npm run build      # 产出纯静态 dist/ 目录
```

### 2. 全自动刷新/重新生成 3D 山体与贴图数据（Windows / macOS / Linux 通用）
```bash
python3 -m venv packages/data-pipeline/.venv
packages/data-pipeline/.venv/bin/pip install -r packages/data-pipeline/requirements.txt

python3 packages/data-pipeline/scripts/fetch_openskidata.py
python3 packages/data-pipeline/scripts/build_resorts.py
python3 packages/data-pipeline/scripts/bake_satellite.py
python3 packages/data-pipeline/scripts/validate_bundle.py
```

## 数据署名与许可

- 雪道与缆车基础矢量：Data from OpenSkiData / OpenSkiMap.org, © OpenStreetMap contributors (ODbL), Skimap.org, Who's On First, © Mapterhorn
- 地形高程与实景底图：Elevation via AWS Terrain Tiles; Satellite imagery © Esri World Imagery
- 实时与逐小时气象预报：Weather forecast by Open-Meteo.com (CC BY 4.0)
