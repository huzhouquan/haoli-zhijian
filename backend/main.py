from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend.capabilities import Capability, check_sqlite, check_vips_png

VERSION = "0.2.0"
FRONTEND_DIST = Path(__file__).resolve().parents[1] / "frontend" / "dist"


class Capabilities(BaseModel):
    sqlite: Capability
    vips_png: Capability


class Health(BaseModel):
    status: Literal["ok"] = "ok"
    version: str = VERSION
    capabilities: Capabilities


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.health = Health(
        capabilities=Capabilities(sqlite=check_sqlite(), vips_png=check_vips_png())
    )
    yield


app = FastAPI(
    title="毫厘之间",
    version=VERSION,
    docs_url=None,
    redoc_url=None,
    lifespan=lifespan,
    telemetry={"tracing": False, "metrics": False, "logs": False, "auto_configure": False},
)


@app.get("/api/health", response_model=Health)
def health(request: Request, response: Response) -> Health:
    response.headers["Cache-Control"] = "no-store"
    return request.app.state.health


@app.get("/", include_in_schema=False)
def serve_frontend() -> FileResponse:
    index = FRONTEND_DIST / "index.html"
    if not index.is_file():
        raise HTTPException(503, "前端尚未构建。请从工程根目录运行 npm --prefix frontend run build。")
    return FileResponse(index, headers={"Cache-Control": "no-cache"})


for name in ("assets", "samples"):
    directory = FRONTEND_DIST / name
    if directory.is_dir():
        app.mount(f"/{name}", StaticFiles(directory=directory), name=name)
