"""Import the public Yuhang institutions from the dated municipal health directory."""
import json
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
import requests

URL = "https://wsjkw.hangzhou.gov.cn/col/col1229808120/art/2025/art_bf7e2db956d54cd9b45367473cc87e99.html"
OUTPUT = Path(__file__).resolve().parents[2] / "data" / "yuhang-official-clinics.json"
HEADER = ["所属区县", "医院名称", "地址", "联系电话", "服务时间"]


class DirectoryParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tables = []
        self.table = None
        self.row = None
        self.cell = None
        self.published_at = None

    def handle_starttag(self, tag, attrs):
        if tag == "meta" and dict(attrs).get("name") == "PubDate":
            self.published_at = date.fromisoformat(dict(attrs)["content"][:10]).isoformat()
        elif tag == "table":
            self.table = []
        elif tag == "tr" and self.table is not None:
            self.row = []
        elif tag in {"td", "th"} and self.row is not None:
            self.cell = []

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag in {"td", "th"} and self.cell is not None:
            self.row.append(" ".join("".join(self.cell).split()))
            self.cell = None
        elif tag == "tr" and self.row is not None:
            self.table.append(self.row)
            self.row = None
        elif tag == "table" and self.table is not None:
            self.tables.append(self.table)
            self.table = None


def main():
    response = requests.get(URL, timeout=20)
    response.raise_for_status()
    parser = DirectoryParser()
    parser.feed(response.content.decode("utf-8"))
    rows, = [t[1:] for t in parser.tables if t and t[0] == HEADER]
    district = None
    records = []
    for row in rows:
        if len(row) == 5:
            district, *row = row
        if len(row) != 4 or not district:
            raise ValueError("官方表格字段已变更，请检查后导入")
        if district == "余杭区":
            name, address, _contact, hours = row
            records.append({"name": name, "address": address, "district": district, "hours": hours})
    if not records or not all(r["name"] and r["address"] for r in records):
        raise ValueError("未读到余杭机构及其地址")
    published_at = parser.published_at
    if not published_at:
        raise ValueError("网页缺少发布日期")
    fetched_at = datetime.now(timezone(timedelta(hours=8))).date().isoformat()
    source = {"type": "web", "name": "杭州市犬伤门诊一览表", "provider": "杭州市卫生健康委员会",
              "date": published_at, "url": URL}
    data = {"source": source, "meta": {"fetched_at": fetched_at, "published_at": published_at,
            "platform": "杭州市卫生健康委员会官网", "region": "杭州市余杭区", "catalog_total": len(rows)},
            "records": records}
    tmp = OUTPUT.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(OUTPUT)
    print(f"{len(rows)} institutions in published table, {len(records)} retained for Yuhang, fetched {fetched_at}")


if __name__ == "__main__":
    main()
