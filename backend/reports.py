import base64
from html import escape
import json
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

from backend.api import album_row, revision_row, store
from backend.comparisons import intersect, tile_box
from backend.engine.difference import checked_grid, tile_path, ComparisonUnsafe
from backend.handoff import STATES, project, utc


router = APIRouter(prefix="/api")
DETAIL_LIMIT = 24
DETAIL_EDGE = 96
REASONS = {"changed": "本格像素变化", "neighbor": "变化格八邻域", "association": "远端关联",
           "full": "全量重审", "no_comparison": "未建立对照", "missing_digest": "摘要缺失",
           "prior_unreviewed": "上一稿未建立有效确认", "undo": "有撤销记录", "issue": "仍有未结问题"}
ACTIONS = {"return": "退回修改", "reply": "答复", "close": "结案", "reopen": "重新打开",
           "confirm": "人工确认", "undo": "撤销", "add": "建立关联", "remove": "解除关联"}


def png_detail(storage, revision, point, bounds, digests):
    from hashlib import sha256

    full = tile_box(*point, revision["tile_size"], revision)
    rect = intersect(bounds, full)
    if not rect or point not in digests:
        return {"bounds": bounds, "unavailable": "此稿没有对应原图范围"}
    try:
        import pyvips
    except (ImportError, OSError):
        return {"bounds": rect, "unavailable": "原图解码组件不可用"}
    try:
        image = pyvips.Image.pngload(str(tile_path(storage.revisions, revision, *point)), fail_on="warning")
        if sha256(image.write_to_memory()).hexdigest() != digests[point]["pixel_sha256"]:
            return {"bounds": rect, "unavailable": "原图像素与导入摘要不符"}
        crop = image.crop(rect[0] - full[0], rect[1] - full[1], rect[2] - rect[0], rect[3] - rect[1])
        png = base64.b64encode(crop.pngsave_buffer()).decode("ascii")
        return {"bounds": rect, "png": f"data:image/png;base64,{png}"}
    except (pyvips.Error, OSError):
        return {"bounds": rect, "unavailable": "原图图块无法读取"}


def choose_detail_cells(view):
    rank = {"changed": 0, "issue": 1, "association": 2}
    return sorted(view["cells"], key=lambda cell: (
        min((rank.get(reason["code"], 3) for reason in cell["reasons"]), default=4),
        not cell["manual"], cell["row"], cell["col"]))[:DETAIL_LIMIT]


def original_details(db, storage, view):
    last = view["versions"][-2:]
    checked = {}
    for revision in last:
        try:
            checked[revision["id"]] = checked_grid(revision, db.execute(
                "SELECT * FROM tiles WHERE revision_id=? AND level=? ORDER BY row,col",
                (revision["id"], revision["max_level"])).fetchall())
        except ComparisonUnsafe:
            checked[revision["id"]] = {}
    analysis = view["audit"][-1]["analyses"]
    changes = [item["bounds"] for item in analysis[-1]["items"] if item["kind"] == "pixel"] if analysis else []
    details = []
    for cell in choose_detail_cells(view):
        point = (cell["col"], cell["row"])
        bounds = cell["bounds"]
        change = next((part for part in (intersect(bounds, change) for change in changes) if part), bounds)
        width, height = min(DETAIL_EDGE, bounds[2] - bounds[0]), min(DETAIL_EDGE, bounds[3] - bounds[1])
        left = max(bounds[0], min((change[0] + change[2] - width) // 2, bounds[2] - width))
        top = max(bounds[1], min((change[1] + change[3] - height) // 2, bounds[3] - height))
        crop = [left, top, left + width, top + height]
        details.append({"cell": cell["id"], "images": [
            {"number": rev["number"], "revision_id": rev["id"],
             **png_detail(storage, rev, point, crop, checked[rev["id"]])} for rev in last]})
    return details


@router.post("/revisions/{revision_id}/reports", status_code=201)
def create_report(revision_id: str, request: Request):
    storage = store(request)
    report_id = uuid4().hex
    with storage.connection() as db:
        db.execute("BEGIN")
        view = project(db, revision_row(db, revision_id), storage)
        album = album_row(db, view["revision"]["album_id"])
        rules = [dict(row) for row in db.execute("SELECT * FROM rules ORDER BY version")
                 if any(row["version"] == revision["rule_version"] for revision in view["versions"])]
        annotations = [dict(row) for row in db.execute(
            """SELECT r.revision_id,v.number,r.id AS region_id,r.x0,r.y0,r.x1,r.y1,a.body,a.updated_at
               FROM annotations a JOIN regions r ON r.id=a.region_id JOIN revisions v ON v.id=r.revision_id
               WHERE v.album_id=? AND v.number<=? AND trim(a.body)<>'' ORDER BY v.number,r.y0,r.x0""",
            (album["id"], view["revision"]["number"]))]
        saved_scopes = [{**dict(row), "scope": json.loads(row["scope"])} for row in db.execute(
            """SELECT s.*,r.number AS revision_number FROM handoff_scope_records s JOIN revisions r ON r.id=s.revision_id
               WHERE r.album_id=? AND r.number<=? ORDER BY r.number,s.id""",
            (album["id"], view["revision"]["number"]))]
        details = original_details(db, storage, view)
    open_issues = [issue["issue_id"] for issue in view["issues"] if issue["state"] != "closed"]
    snapshot = {"id": report_id, "generated_at": utc(), "album": {"id": album["id"], "name": album["name"]},
                **view, "status_labels": STATES, "reason_labels": REASONS, "image_rules": rules,
                "annotations": annotations, "details": details, "open_issues": open_issues, "saved_scopes": saved_scopes,
                "has_pending": bool(open_issues or any(cell["state"] not in {"confirmed", "carried"} for cell in view["cells"])),
                "scope": {"coordinates": "原图左上角为 (0, 0)，矩形右下边界不包含在内。",
                          "grid": "512 像素校对格按画布边缘裁剪。对照确认使用 256 像素分段。",
                          "links": "双向关系由实际变化格触发。单次扩散至八邻域和直接关联区域。",
                          "details": f"每稿每处为实际原图 1:1 像素。最多摘取 {DETAIL_LIMIT} 格，每处至多 {DETAIL_EDGE} × {DETAIL_EDGE} 像素。",
                          "evidence": "数字像素复核记录及批注。原图局部用于定位，完整人工确认须在工作区完成。"}}
    with storage.connection(write=True) as db:
        db.execute("INSERT INTO handoff_reports VALUES (?,?,?)",
                   (report_id, revision_id, json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))))
    return {"id": report_id, "html": f"/api/reports/{report_id}.html", "json": f"/api/reports/{report_id}.json"}


def e(value):
    return escape(str(value), quote=True)


def rect(bounds):
    return f"({bounds[0]}, {bounds[1]}) → ({bounds[2]}, {bounds[3]}) px"


def reason_text(reason):
    label = REASONS[reason["code"]]
    if "origin" in reason:
        label += " · 变化格 " + ", ".join(map(str, reason["origin"]))
    if "source" in reason:
        label += f" · {rect(reason['source'])} → {rect(reason['target'])} · {reason['link_id']}"
    if "detail" in reason:
        label += " · " + reason["detail"]
    if "issue_id" in reason:
        label += " · " + reason["issue_id"]
    return label


def html_report(data):
    parts = ['''<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>校对交接报告</title>
    <style>
    body{font:15px/1.6 system-ui,sans-serif;color:#1b2925;background:#faf9f6;margin:2rem auto;padding:0 1rem;max-width:82rem}
    h1,h2,h3{line-height:1.25} h2{margin-top:2rem} p,td,li{overflow-wrap:anywhere;white-space:pre-wrap}
    table{width:100%;border-collapse:collapse;text-align:left} th,td{padding:.4rem;border:1px solid #b8beb9;vertical-align:top}
    .counts, .details{display:flex;flex-wrap:wrap;gap:1rem} figure{margin:.5rem 0;break-inside:avoid}
    img{display:block;max-width:100%;image-rendering:pixelated} .pending{color:#952d17;font-weight:bold}
    @page{size:A4;margin:14mm} @media print{body{font-size:10pt;background:white;margin:0;padding:0} h2{break-after:avoid}
      thead{display:table-header-group} td{padding:.2rem} figure{break-inside:avoid} }
    </style><body>''']
    parts.append(f"<h1>{e(data['album']['name'])} · 校对交接</h1><p>快照 {e(data['id'])} · {e(data['generated_at'])}</p>")
    status = "仍有待办" if data["has_pending"] else "已完成校对"
    parts.append(f'<p class="pending">{status}</p><h2>状态统计</h2><div class="counts">')
    parts.extend(f"<span>{label} {data['counts'][code]}</span>" for code, label in STATES.items())
    parts.append("</div><h2>稿次与规则</h2><ul>")
    for version in data["versions"]:
        parts.append(f"<li>第 {version['number']} 稿 · {e(version['filename'])} · {e(version['created_at'])} UTC · "
                     f"{version['width']} × {version['height']} px · 图像规则 {version['rule_version']}<br>"
                     f"稿次 {e(version['id'])} · 像素摘要 {e(version['pixel_sha256'])}</li>")
    parts.append(f"</ul><p>沿用判定规则 {data['workflow_rule']}</p><ul>")
    parts.extend(f"<li>图像规则 {rule['version']} · {e(rule['description'])}</li>" for rule in data["image_rules"])
    parts.extend(f"<li>{e(note)}</li>" for note in data["scope"].values())
    parts.append("</ul><h2>校对格</h2><table><thead><tr><th>坐标</th><th>状态</th><th>重审原因</th>"
                 "<th>人工与沿用依据</th></tr></thead><tbody>")
    for cell in data["cells"]:
        origin = cell["origin"]
        chain = " → ".join(f"第 {number} 稿" for number in cell["carry_chain"])
        source = f"人工确认来自第 {origin['number']} 稿 · 事件 " + ", ".join(
            str(event["id"]) for event in origin["events"]) if origin else ""
        reasons = "\n".join(map(reason_text, cell["reasons"]))
        parts.append(f"<tr><td>{e(rect(cell['bounds']))}</td><td>{STATES[cell['state']]}</td><td>{e(reasons)}</td>"
                     f"<td>{e(source)}<br>{e(chain)}</td></tr>")
    parts.append("</tbody></table><h2>未结问题与处理记录</h2>")
    if not data["issues"]:
        parts.append("<p>暂无问题记录。</p>")
    for issue in data["issues"]:
        state = {"waiting": "待答复", "answered": "待重新确认或结案", "closed": "已结案"}[issue["state"]]
        parts.append(f"<h3>校对格 ({issue['col']}, {issue['row']}) · {state}</h3><ul>")
        for event in issue["events"]:
            parts.append(f"<li>第 {event['revision_number']} 稿 · {ACTIONS[event['action']]} · "
                         f"{e(event['created_at'])}\n{e(event['body'])}</li>")
        parts.append("</ul>")
    parts.append("<h2>原区域批注</h2><ul>")
    parts.extend(f"<li>第 {note['number']} 稿 · {rect([note[k] for k in ('x0','y0','x1','y1')])} · "
                 f"{e(note['updated_at'])} UTC\n{e(note['body'])}</li>" for note in data["annotations"])
    parts.append("</ul><h2>关联范围与对照记录</h2><ul>")
    for link in data["link_history"]:
        parts.append(f"<li>第 {link['revision_number']} 稿 · {ACTIONS[link['action']]} · {e(link['created_at'])} · "
                     f"{rect(link['source'])} ↔ {rect(link['target'])} · {e(link['link_id'])}</li>")
    for version, audit in zip(data["versions"], data["audit"]):
        for analysis in audit["analyses"]:
            parts.append(f"<li>第 {version['number']} 稿 · {e(analysis['created_at'])} · {e(analysis['reason'])}"
                         f" · 对照 {e(analysis['version'])}</li>")
    parts.append("</ul><h2>人工复核事件</h2><ul>")
    for version, audit in zip(data["versions"], data["audit"]):
        for event in audit["review_events"]:
            bounds = rect(event["bounds"]) if event["bounds"] else "历史坐标不可用"
            parts.append(f"<li>第 {version['number']} 稿 · {ACTIONS[event['action']]} · {bounds} · "
                         f"事件 {event['id']} · {e(event['created_at'])} UTC · 规则 {e(event['rule_version'])}</li>")
    parts.append("</ul><h2>原图局部</h2><div class='details'>")
    for detail in data["details"]:
        for image in detail["images"]:
            parts.append(f"<figure><figcaption>第 {image['number']} 稿 · {e(rect(image['bounds']))}</figcaption>")
            parts.append(f'<img alt="原图局部" src="{e(image["png"])}">' if "png" in image
                         else f"<p>{e(image['unavailable'])}</p>")
            parts.append("</figure>")
    parts.append("</div></body></html>")
    return "".join(parts)


@router.get("/reports/{report_id}.{format}")
def download_report(report_id: str, format: str, request: Request):
    with store(request).connection() as db:
        row = db.execute("SELECT snapshot FROM handoff_reports WHERE id=?", (report_id,)).fetchone()
    if not row or format not in {"html", "json"}:
        raise HTTPException(404, "报告不存在")
    html = format == "html"
    return Response(html_report(json.loads(row["snapshot"])) if html else row["snapshot"],
                    media_type="text/html" if html else "application/json",
                    headers={"Content-Disposition": f'attachment; filename="handoff-{report_id}.{format}"',
                             "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'",
                             "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})
