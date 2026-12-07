# 良渚散步地图

`liangzhu.geojson` 是为本机遛遛前端整理的真实地理要素快照，由 OpenStreetMap 的三个区块提取。坐标使用 WGS84，按经度、纬度排列。快照的 `source.fetched_at` 是此次取数时间，`source.extracts` 列出原始区块请求。允许公开使用和再分发这份地图数据库的条款为 ODbL 1.0。对外使用地图请保留署名和许可链接。[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) · [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)

| 地区 | 地图实际覆盖与证据 |
|---|---|
| 白鹭公园周边 | 白鹭郡东与白鹭郡南间有明确标记为人行道的步道。入选线为单程 1,175 米。公园位置有实地报道佐证。图上两个住宅区名称取自原有地图标签。[报道](https://tidenews.com.cn/news.html?id=2682276) · [第一段人行道](https://www.openstreetmap.org/way/443595529) |
| 玉鸟集 | 展示玉鸟集与良渚文化艺术中心的位置、街道和水系。商圈内所见路段有车道、停车通道，东侧小路含非正式小路和隧道。保留浏览，暂缺能证明适合本产品的连续人行线。[街区边界](https://www.openstreetmap.org/way/1471986662) |
| 遗址公园南侧访客区 | 以凤都路、良渚古城遗址公园公交站与园方参访指南定位。图上保留 397 米有来源的人行道。其是否完全位于禁宠园区外待核验，暂限浏览。两处站名指向公交站。[园方指南](https://www.lzmuseum.cn/LiangBoXinWen/2024334405331.html) · [实有公交站](https://www.openstreetmap.org/node/12643193076) |
| 玉湖公园 | 标注玉湖及公园边界，入选单程 800 米近岸步道，根据标绘的人行道选段。约 77% 的线长位于距已标绘水体 50 米内。[公园边界](https://www.openstreetmap.org/way/1320024868) · [玉湖水面](https://www.openstreetmap.org/way/1320024864) |

步道的位置来自原始 OSM；选哪几段、从哪一端走是团队决定。每段 `sections` 给出 OSM way 编号及两个真实节点，`osm_node_ids` 与折线的顶点逐个对应。相邻路段必须共享相同的节点。米数累加原始折线的大圆距离，实际里程依走法而异。近水比例使用本地等距近似，超过或等于一半线长位于距已标绘水体 50 米以内才计入「水边」。水面和水道均按地图绘制，不能用于判断饮水设施。携犬许可、实时人流和临时封路需要向现场核实。

路网、建筑、水域及绿地按视区裁剪。一条源道路经过两片区域时可产生两个显示要素，不能把几何数量当作独立道路条数。构成步道的原始道路会保留其完整顶点供比对。地区标签若来自面要素，使用其内部代表点。数据取数与地图生成均无需用户定位或个人数据。

## 重新获取

在有 Python 3 和 Shapely 2 的环境执行以下命令。每次从官方源重新获取 3 个小区块。若命名对象缺失，或用于步道的道路变为私有、步行受限或节点断开，脚本会保留当前快照并报告错误。

```powershell
python -m pip install "shapely>=2,<3"
python backend/scripts/import-walk-geography.py
```
