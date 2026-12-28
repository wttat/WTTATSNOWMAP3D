# WTTATSNOWMAP3D 数据契约规范 (`resort.json` / `manifest.json`)

本文档定义离线数据管线（`packages/data-pipeline`）与 Web 前端（`apps/web`）之间的数据接口规范。

## 1. 坐标与高程约定

- **投影基准**：WGS-84 经纬度投影至雪场所属 **UTM 分带**（如崇礼 UTM 50N / EPSG:32650、美国华盛顿州 UTM 10N / EPSG:32610），单位为米。
- **局部右手坐标系（Three.js）**：
  - `x = easting - originE`（正东为 `+X`）
  - `z = -(northing - originN)`（正南为 `+Z`，使默认北方朝向 `-Z`）
  - `y = (elevationM - baseElevM) * verticalExaggeration`
- **真实数值解耦**：`verticalExaggeration`（默认 `1.18`）仅用于 3D 网格视觉表现；所有雪道/缆车指标（3D 长度、落差、海拔、平均/最大坡度、海拔剖面）均严格基于**未经夸张的真实高程 `elevationM`** 离线计算。
- **贴地绘制**：地形网格每格沿 `v01–v10` 划分两块三角面。若修改 GLB 导出的对角线，前端雪道裁分与中心线投影必须同步调整。

## 2. 资源包目录结构

```text
public/resorts/
├── manifest.json
├── wanlong/
│   ├── resort.json        # 雪场元数据、聚合雪道、3D缆车+塔架+索道、剖面数据
│   ├── terrain.glb        # 简化山体网格 (glTF 2.0 Binary)
│   ├── albedo.webp        # 1024x1024 雪山冬季地貌与林区光照纹理
│   └── slope.webp         # 1024x1024 整山真实坡度热力编码纹理
├── genting/
├── thaiwoo/
└── fulong/
```

## 3. `resort.json` 核心结构

- `id`: 稳定雪场标识（如 `wanlong`、`genting`、`thaiwoo`、`fulong` 等）
- `nameZh` / `nameEn` / `tagline` / `region`
- `timeZone`：可选 IANA 时区，用于 Open-Meteo 预报、日照模拟和当地时间。缺省为 `Asia/Shanghai`；华盛顿州使用 `America/Los_Angeles`，惠斯勒使用 `Etc/GMT+7` 表示当地全年 UTC-07:00。
- `satelliteSource`：可选的离线影像源。缺省为 Esri；`naip` 使用 USGS The National Map 航片，`sentinel2` 使用 `satelliteScenes` 指定的公开 Sentinel-2 GeoTIFF，在雪场 UTM 网格上生成 `satellite.webp`。
- `bounds`: `{ minElevM, maxElevM, verticalDropM, widthM, depthM, radiusM }`
- `projection`: `{ utmZone: 50, originE, originN, baseElevM, verticalExaggeration, centerLat, centerLng }`
- `cameras`: `{ overview, summit, topDown }` 预设相机位姿 `[x, y, z]` 与目标 `[tx, ty, tz]`
- `summary`: `{ runCount, totalRunLengthKm, liftCount, aerialLiftCount, nightSkiing }`
- `runs[]`: 聚合后的逻辑雪道数组
  - `id`: 稳定业务主键（不依赖每日变化的 OpenSkiData 内容哈希）
  - `code` / `nameZh` / `nameEn` / `difficulty`（`novice` | `easy` | `intermediate` | `advanced` | `expert`）
  - `isLit`: 是否支持夜场
  - `metrics`: 地图估算 `{ length3dM, horizLengthM, verticalDropM, maxElevM, minElevM, avgSlopeDeg, avgSlopePct, maxSlopeDeg, maxSlopePct }`
  - `officialSpecs`（可选）：雪场全线标称 `{ lengthM, maxSlopeDeg, verticalDropM, difficulty }`，不用于计算地图指标、排序、汇总或剖面。可选 `mapCoverageIncomplete: true` 表示现有线路未覆盖全线，地图分级与全线分级分开显示。
  - `servedByLiftIds`: 可直达该雪道起点的关联缆车 ID 列表
  - `segments[]`: 分段几何（每段含独立 `difficulty`、`points: [x, y, z, elevM, slopeDeg, distM][]`）。绘制时彩线与描边沿 `terrain.glb` 实际三角面裁分贴地，点击使用同样跨越三角边的中心线；不改原始平面坐标或统计。
  - `profile`: 抽稀后的主海拔-坡度剖面 `[distM, elevM, slopeDeg, x, y, z][]`（用于底部剖面图拖拽与 3D 游标联动）
- `lifts[]`: 3D 缆车数组
  - `id` / `nameZh` / `nameEn` / `type`（`gondola` | `chair_lift` | `mixed_lift` | `magic_carpet`）
  - `occupancy` / `hasBubble` / `isHeated`
  - `metrics`: `{ length3dM, verticalRiseM, minElevM, maxElevM, avgSlopeDeg }`
  - `servesRunIds`: 乘坐该缆车可到达的雪道 ID 列表
  - `bottomStation` / `topStation`: `{ pos: [x, y, z], elevM, dir: [dx, dz] }`
  - `pylons[]`: 塔架位置与高度 `{ pos: [x, y, z], heightM, dir: [dx, dz] }`
  - `cableUp` / `cableDown`: 含悬链线下垂的上下行双线 3D 点列 `[x, y, z][]`
- `officialRunAttribution`（可选）：`metrics: { source, url, publishedAt, checkedAt }` 与 `difficulty: { source, checkedAt }` 分别标注标称参数和分级的来源；日期为 `YYYY-MM-DD`。

雪场覆盖配置中的 `officialRunSpecsByName` 必须精确匹配唯一一条聚合后的 `runs[].nameZh`，不匹配原始共享分段。仅当确认地图线路对应雪场全线时，才可显式设置 `applyDifficultyToMap: true`，同步校准该雪道及其分段的地图难度；不会改变几何。可用 `python packages/data-pipeline/scripts/build_resorts.py --official-run-specs-only jikepulin` 从配置更新已有的数据包及清单，无需 OpenSkiData 或 DEM 缓存。若要恢复此前被覆盖的原始地图分级，需完整重建。

## 3.1 `manifest.json` 中的雪场轮廓

- 每个雪场条目带 `footprint`：雪道点和缆车索道点（`cableUp`）的凸包，按 `[lat, lng]`（WGS-84，保留 5 位小数，约 1 m）列出顶点。点先按场景坐标吸附到 10 m 网格再求凸包。
- 前端点「定位」时用它判断人在哪个雪场：离哪个雪场的轮廓最近、且不超过 2 km，就切到那个雪场；两个轮廓重叠时保留当前雪场。
- 由 `packages/data-pipeline/scripts/resort_footprint.py` 生成（只用标准库）。`validate_bundle.py` 会按 `resort.json` 重新计算并核对，所以重编雪场后无需手动维护。

## 4. 数据来源与 ODbL 署名规范

雪道与缆车基础矢量来自 OpenSkiData / OpenSkiMap。华盛顿州只纳入已关联至目标雪场的雪道和升降设施；重叠关联（例如 Summit West 同时属于 Three Summits）只计一次，未关联的邻近野外雪道不算雪场雪道。`freeride`、`extreme` 映射至现有最高难度 `expert`，不降为中级道。

地形高程优先使用 Mapterhorn Copernicus GLO-30，AWS Terrarium 作为回退。前端须保留数据署名：
> Data from OpenSkiData / OpenSkiMap.org, © OpenStreetMap contributors (ODbL), Skimap.org, Who's On First. Elevation via Mapterhorn (Copernicus GLO-30), fallback AWS Terrain Tiles. Satellite imagery © Esri World Imagery. U.S. orthoimagery: USDA, USGS The National Map. Contains modified Copernicus Sentinel data 2026. Weather forecast by Open-Meteo.com (CC BY 4.0).
