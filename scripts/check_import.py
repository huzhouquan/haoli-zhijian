"""Import one PNG into a new local test album and report real import metrics."""

import argparse
from http.client import HTTPConnection
import json
from pathlib import Path
import time


def call(port, method, path, payload=None, headers=None):
    connection = HTTPConnection("127.0.0.1", port, timeout=60)
    try:
        connection.request(method, path, body=payload, headers=headers or {})
        response = connection.getresponse()
        data = response.read()
        if response.status >= 400:
            raise SystemExit(f"{method} {path}: HTTP {response.status} {data.decode()}")
        return data, {key.lower(): value for key, value in response.getheaders()}
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("png", type=Path)
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--timeout", type=int, default=300)
    args = parser.parse_args()

    def api(method, path, data=None):
        body, _ = call(args.port, method, path, json.dumps(data) if data is not None else None,
                       {"Content-Type": "application/json"} if data is not None else None)
        return json.loads(body)

    size = args.png.stat().st_size
    album = api("POST", "/api/albums", {"name": "PNG 导入验收"})
    started = time.monotonic()
    job = api("POST", f"/api/albums/{album['id']}/imports", {"filename": args.png.name, "size": size})
    with args.png.open("rb") as stream:
        call(args.port, "PUT", f"/api/imports/{job['id']}/content", stream,
             {"Content-Type": "application/octet-stream", "Content-Length": str(size)})
    while time.monotonic() - started < args.timeout:
        job = api("GET", f"/api/imports/{job['id']}")
        if job["state"] == "ready":
            break
        if job["state"] in ("failed", "cancelled"):
            raise SystemExit(job["error"] or job["state"])
        time.sleep(0.25)
    else:
        raise SystemExit("Import did not finish before the deadline")
    total = round(time.monotonic() - started, 3)
    album = api("GET", f"/api/albums/{album['id']}")
    revision = album["revision"]
    x = (revision["width"] - 1) // revision["tile_size"]
    y = (revision["height"] - 1) // revision["tile_size"]
    _, headers = call(args.port, "GET", f"/api/revisions/{revision['id']}/tiles/{revision['max_level']}/{x}/{y}.png")
    assert headers["x-haoli-layer"] == "original" and len(headers["x-haoli-pixel-sha256"]) == 64
    print(json.dumps({
        "width": revision["width"], "height": revision["height"],
        "source_bytes": size, "pixel_sha256": revision["pixel_sha256"],
        "end_to_end_seconds": total, **job["metrics"], "last_tile": [x, y],
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
