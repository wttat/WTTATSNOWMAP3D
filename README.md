# WTTATSNOWMAP3D（崇礼 3D 雪场地图 · 万龙 / 云顶 / 太舞 / 富龙）

面向 **iOS Safari / 移动端浏览器 / PWA** 的纯静态 3D 雪场交互式地图前端，零后端依赖，支持雪山弱网离线缓存、雪道坡度/长度/落差剖面联动分析以及立体 3D 缆车结构展示。

## 目录结构

```text
chongli-3d-skimap/
├── packages/data-pipeline/    # 离线数据构建管线（Python）
│   ├── scripts/
│   │   ├── fetch_openskidata.py   # 流式拉取 OpenSkiData 崇礼四雪场原始矢量
│   │   ├── build_resorts.py       # AWS Terrarium DEM -> GLB 山体、WebP 贴图与 resort.json
│   │   └── validate_bundle.py     # 自动校验 4 份资源包完整性与移动端体积预算
│   └── overrides/                 # 四大雪场人工校准配置（中文道名、夜场、缆车参数）
├── apps/web/                  # React + TypeScript + Vite + Three.js + PWA 前端
│   ├── public/resorts/            # 离线构建产出的 4 个雪场静态资源包（~2.5 MB/场）
│   └── src/
│       ├── engine/                # 纯 TS Three.js 3D 渲染内核（零 React 耦合）
│       ├── bridge/                # PWA 离线缓存加载器 + 浏览器 HTTPS GPS 定位投影
│       ├── store/                 # Zustand 状态管理
│       └── components/            # iOS 风格交互 UI 与联动海拔-坡度剖面图
└── docs/
    └── data-schema.md             # 坐标系、高程与 resort.json 数据契约规范
```

## 快速启动

### 1. 前端开发与生产构建
```powershell
cd apps\web
npm install
npm run dev        # 本地开发预览（支持局域网手机真机访问）
npm test           # 运行投影、坡度着色与触控拾取单测
npm run build      # 产出纯静态 dist/ 目录，可直接部署至 OSS/CDN/Cloudflare Pages
```

### 2. 更新雪场离线数据包（按需执行）
```powershell
cd packages\data-pipeline
.\.venv\Scripts\python.exe scripts\fetch_openskidata.py
.\.venv\Scripts\python.exe scripts\build_resorts.py
.\.venv\Scripts\python.exe scripts\validate_bundle.py
```

## iOS Safari / 移动端部署要点

- **零后端部署**：将 `apps/web/dist` 全量上传至任意支持 HTTPS 与 gzip/brotli 压缩的静态托管（阿里云 OSS+CDN、腾讯云 COS+CDN、Cloudflare Pages、Vercel）即可。
- **HTTPS 要求**：PWA Service Worker 离线缓存与 `navigator.geolocation` 实时 GPS 定位在 iOS Safari 中均要求 HTTPS。
- **添加到主屏幕**：用户在 iOS Safari 点击「分享 → 添加到主屏幕」后，以 `standalone` 全屏模式运行并自动适配 `100dvh` 与 `safe-area-inset`。
- **数据署名（ODbL）**：Data from OpenSkiData / OpenSkiMap.org, © OpenStreetMap contributors (ODbL), Skimap.org, Who's On First, © Mapterhorn; Elevation via AWS Terrain Tiles.
