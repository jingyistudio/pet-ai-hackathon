"""Refresh the Liangzhu map from three small official OSM API extracts.

Run from any directory: python -m pip install "shapely>=2,<3"
                        python backend/scripts/import-walk-geography.py
The source data are OpenStreetMap contributors' work, licensed under ODbL 1.0.
Only the selected mapped pedestrian ways form walk lines; if they change in an
incompatible way the refresh fails without replacing the last working snapshot.
"""
import json
import math
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen

from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box, mapping, shape
from shapely.ops import polygonize, unary_union

ROOT = Path(__file__).resolve().parents[2]
TARGET = ROOT / "data/geography/liangzhu.geojson"
API = "https://api.openstreetmap.org/api/0.6/map.json"
SOURCE = "https://www.openstreetmap.org/copyright"
WINDOWS = {
    "village": (120.016, 30.359, 120.031, 30.374),
    "site": (119.971, 30.376, 119.986, 30.389),
    "yuhu": (120.099, 30.351, 120.113, 30.366),
}

# Bboxes are viewport choices. Place features and every walk vertex come from OSM.
AREAS = {
    "route_bailu": {
        "name": "白鹭公园周边", "window": "village",
        "bbox": [120.0187, 30.3611, 120.0270, 30.3665], "status": "mapped_path",
        "place_source_url": "https://tidenews.com.cn/news.html?id=2682276",
        "note": "报道将公园定位在白鹭郡东与郡南之间。所绘线取自两者之间的已标绘人行道。",
    },
    "route_yuniaoji": {
        "name": "玉鸟集街区", "window": "village",
        "bbox": [120.0206, 30.3654, 120.0293, 30.3716], "status": "map_only",
        "place_source_url": "https://www.openstreetmap.org/way/1471986662",
        "note": "已定位玉鸟集边界，商圈内的停车通道、服务车道及邻近非正式小路未选作步行线。",
    },
    "route_yizhi_outer": {
        "name": "遗址公园南侧访客区", "window": "site",
        "bbox": [119.9767, 30.3803, 119.9854, 30.3853], "status": "mapped_path",
        "place_source_url": "https://www.lzmuseum.cn/LiangBoXinWen/2024334405331.html",
        "note": "园方指南、南侧公交站和凤都路交叉位置共同确认访客区。此处步道的园内外界限及携犬准入未核实。",
    },
    "route_yuhu_shore": {
        "name": "玉湖公园", "window": "yuhu",
        "bbox": [120.1020, 30.3549, 120.1103, 30.3630], "status": "mapped_path",
        "place_source_url": "https://www.openstreetmap.org/way/1320024868",
        "note": "公园与湖面在 OSM 中各有命名边界。所绘线沿实际标绘的人行道，出发前核对现场管理规定。",
    },
}

# A triple identifies an individual mapped way and two original member nodes.
# Starting/ending on an intermediate node is intentional. Endpoints between
# consecutive triples must be the same node, not merely nearby coordinates.
WALKS = {
    "route_bailu": ("白鹭公园周边步道", [
        (443595529, 4411508712, 4411507076), (443595531, 4411507076, 4411507066),
        (443595529, 4411507066, 4411508070), (443595536, 4411508070, 4411508066),
        (443595535, 4411508066, 4411508052), (443595534, 4411508052, 4411508211),
        (443595537, 4411508211, 4411508192),
    ]),
    "route_yizhi_outer": ("遗址公园南侧访客区步道", [
        (639634272, 6026851895, 6026852497), (639634237, 6026852497, 6026851974),
    ]),
    "route_yuhu_shore": ("玉湖公园近岸步道", [
        (1420670681, 13055594829, 13055594817), (1420670680, 13055594817, 13055594820),
        (1420670682, 13055594820, 13055594809), (1420670680, 13055594809, 13055582995),
        (1526311905, 13055582995, 13055583000),
    ]),
}
LANDMARKS = {
    "route_bailu": {("way", 443588017), ("way", 443588018)},
    "route_yuniaoji": {("way", 1471986662), ("way", 617433507)},
    "route_yizhi_outer": {("node", 12643193076), ("node", 14283023722)},
    "route_yuhu_shore": {("way", 1320024868), ("way", 1320024864)},
}


def download(bounds):
    url = API + "?bbox=" + ",".join(map(str, bounds))
    request = Request(url, headers={"User-Agent": "Liuliu-WalkMap/1.0 (github.com/jingyistudio/pet-ai-hackathon)"})
    with urlopen(request, timeout=60) as response:
        body = json.load(response)
    return url, body["elements"]


def osm_layer(tags):
    if tags.get("natural") == "water" or tags.get("waterway") in {"river", "stream", "canal", "riverbank"} or tags.get("landuse") in {"reservoir", "basin"}:
        return "water"
    if tags.get("leisure") in {"park", "garden", "recreation_ground"} or tags.get("landuse") in {"grass", "forest", "meadow", "village_green"} or tags.get("natural") in {"wood", "grassland"}:
        return "green"
    if tags.get("building") and tags["building"] != "no":
        return "building"
    if tags.get("highway") and tags["highway"] not in {"proposed", "construction", "abandoned", "raceway"}:
        return "road"
    return None


def feature(layer, entity, geom, area_id, prefix=""):
    tags = entity.get("tags", {})
    props = {"layer": layer, "osm_id": entity["id"], "osm_type": entity["type"],
             "osm_version": entity["version"], "area_ids": [area_id]}
    for tag in ("name", "highway", "waterway", "leisure", "natural", "footway", "access", "foot", "bridge", "tunnel"):
        if tag in tags:
            props[tag] = tags[tag]
    return {"type": "Feature", "id": f"{area_id}/{layer}/{entity['type']}/{entity['id']}{prefix}",
            "properties": props, "geometry": mapping(geom)}


def geometries(geom, kinds):
    if not geom.is_empty and geom.geom_type in kinds:
        yield geom
    elif hasattr(geom, "geoms"):
        for part in geom.geoms:
            yield from geometries(part, kinds)


def way_geometry(entity, nodes):
    ids = entity["nodes"]
    coords = [nodes[n] for n in ids]
    if len(coords) < 2:
        return None
    if len(coords) >= 4 and ids[0] == ids[-1]:
        if "highway" not in entity.get("tags", {}) or entity["tags"].get("area") == "yes":
            shape = Polygon(coords)
            return shape if shape.is_valid else None
    return LineString(coords)


def relation_geometry(entity, roads):
    if entity.get("tags", {}).get("type") != "multipolygon":
        return None
    rings = {"inner": [], "outer": []}
    for member in entity["members"]:
        role = member.get("role") or "outer"
        if member["type"] != "way" or role not in rings:
            continue
        ref = member["ref"]
        if ref not in roads or roads[ref] is None:
            # The bbox API can return an incomplete relation.
            return None
        part = roads[ref]
        rings[role].append(part.exterior if part.geom_type == "Polygon" else part)
    outline = unary_union(list(polygonize(rings["outer"])))
    holes = unary_union(list(polygonize(rings["inner"])))
    return outline.difference(holes) if not outline.is_empty else None


def index_extract(elements):
    nodes = {e["id"]: (e["lon"], e["lat"]) for e in elements if e["type"] == "node"}
    ways = {e["id"]: e for e in elements if e["type"] == "way"}
    shapes = {wid: way_geometry(e, nodes) for wid, e in ways.items()}
    return nodes, ways, shapes


def base_features(area_id, elements, extent, intact_ways, nodes, shapes):
    result = []
    for entity in elements:
        kind, osm_id = entity["type"], entity["id"]
        layer = osm_layer(entity.get("tags", {}))
        landmark = (kind, osm_id) in LANDMARKS[area_id]
        if not layer and not landmark:
            continue
        if kind == "node":
            geom = Point(nodes[osm_id]) if landmark else None
        elif kind == "way":
            geom = shapes[osm_id]
        else:
            geom = relation_geometry(entity, shapes)
        if geom is None or not geom.intersects(extent):
            continue
        if landmark and entity.get("tags", {}).get("name"):
            # Labels are original nodes or interior label points of real polygons, never an inferred entrance.
            label = feature("place", entity, geom.representative_point(), area_id)
            label["properties"]["position_kind"] = "osm_node" if kind == "node" else "area_label"
            result.append(label)
        if not layer or kind == "node":
            continue
        kept = geom if kind == "way" and osm_id in intact_ways else geom.intersection(extent)
        types = {"LineString"} if geom.geom_type == "LineString" else {"Polygon"}
        for index, piece in enumerate(geometries(kept, types)):
            result.append(feature(layer, entity, piece, area_id, "/" + str(index)))
    return result


def metres(a, b):
    lon1, lat1, lon2, lat2 = map(math.radians, (*a, *b))
    h = math.sin((lat2-lat1)/2)**2 + math.cos(lat1)*math.cos(lat2)*math.sin((lon2-lon1)/2)**2
    return 6371008.8 * 2 * math.asin(math.sqrt(h))


def walk_feature(area_id, nodes, ways, base):
    name, sections = WALKS[area_id]
    path = []
    for wid, start, end in sections:
        way = ways[wid]
        tags = way["tags"]
        if tags.get("highway") not in {"footway", "pedestrian", "path"} or tags.get("area") == "yes":
            raise ValueError(f"Way {wid} is no longer a mapped walkable line")
        if any(tags.get(k) in {"no", "private", "customers"} for k in ("foot", "access", "dog")):
            raise ValueError(f"Way {wid} now has an access restriction")
        ids = way["nodes"]
        a, b = ids.index(start), ids.index(end)
        section = ids[a:b+1] if a < b else ids[b:a+1][::-1]
        if not section or section[0] != start or section[-1] != end or (path and path[-1] != start):
            raise ValueError(f"Disconnected OSM way {wid}")
        path.extend(section[1:] if path else section)
    coordinates = [nodes[n] for n in path]
    line = LineString(coordinates)
    eligible = area_id in {"route_bailu", "route_yuhu_shore"}
    prop = {"layer": "route", "route_id": area_id, "area_ids": [area_id], "name": name,
            "osm_way_ids": [s[0] for s in sections], "osm_node_ids": path,
            "sections": [{"way_id": w, "from_node": a, "to_node": b} for w, a, b in sections],
            "distance_m": round(sum(metres(a, b) for a, b in zip(coordinates, coordinates[1:]))),
            "direction": "one_way", "recommendation_eligible": eligible,
            "access_note": "携犬准入与通行情况以现场公示为准。" if eligible else "遗址园内携犬受限，此步道是否在园外待核验，仅供地图查看。"}
    # Local equirectangular metres at this latitude. For rivers this is distance
    # to mapped water geometry, not a claim of accessible shoreline or drinking water.
    water = [shape(f["geometry"]) for f in base if f["properties"]["layer"] == "water"]
    if water:
        xfactor = 111195 * math.cos(math.radians(line.centroid.y))
        def metric(geometry):
            return affinity.scale(geometry, xfact=xfactor, yfact=111195, origin=(0, 0))
        projected_line = metric(line)
        mapped_water = metric(unary_union(water))
        # A single river crossing doesn't make the whole route a waterside walk.
        near_share = projected_line.intersection(mapped_water.buffer(50)).length / projected_line.length
        prop["min_water_distance_m"] = round(projected_line.distance(mapped_water))
        prop["water_50m_share"] = round(near_share, 3)
        prop["near_water"] = near_share >= 0.5
    return {"type": "Feature", "id": area_id + "/route", "properties": prop, "geometry": mapping(line)}


def main():
    data, extracts = {}, []
    for key, bounds in WINDOWS.items():
        url, elements = download(bounds)
        data[key] = (elements, *index_extract(elements))
        extracts.append({"url": url, "bbox": bounds, "element_count": len(elements)})
    fetched = datetime.now(timezone.utc).isoformat(timespec="seconds")
    features = []
    for area_id, area in AREAS.items():
        elements, nodes, ways, shapes = data[area["window"]]
        intact = {wid for wid, _, _ in WALKS.get(area_id, ("", []))[1]}
        base = base_features(area_id, elements, box(*area["bbox"]), intact, nodes, shapes)
        seen_landmarks = {(f["properties"]["osm_type"], f["properties"]["osm_id"])
                          for f in base if f["properties"]["layer"] == "place"}
        if seen_landmarks != LANDMARKS[area_id]:
            raise ValueError(f"Recheck unmapped landmarks in {area_id}: {LANDMARKS[area_id] - seen_landmarks}")
        features.extend(base)
        if area_id in WALKS:
            features.append(walk_feature(area_id, nodes, ways, base))
    # Full source ways for the walks can extend beyond an individual viewport.
    feature_bounds = [shape(f["geometry"]).bounds for f in features]
    bounds = [min(b[0] for b in feature_bounds), min(b[1] for b in feature_bounds),
              max(b[2] for b in feature_bounds), max(b[3] for b in feature_bounds)]
    collection = {"type": "FeatureCollection", "bbox": bounds,
                  "source": {"provider": "OpenStreetMap", "attribution": "© OpenStreetMap contributors",
                             "url": SOURCE, "license": "ODbL 1.0", "license_url": "https://opendatacommons.org/licenses/odbl/1-0/",
                             "coordinate_system": "WGS84", "fetched_at": fetched, "extracts": extracts},
                  "areas": {k: {field: value for field, value in a.items() if field != "window"} for k, a in AREAS.items()},
                  "features": features}
    TARGET.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=TARGET.parent, delete=False) as f:
        json.dump(collection, f, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        f.write("\n")
        tmp = Path(f.name)
    tmp.replace(TARGET)
    print(f"{fetched}: {len(features)} features in {len(AREAS)} areas, {len(WALKS)} mapped walks -> {TARGET}")


if __name__ == "__main__":
    main()
