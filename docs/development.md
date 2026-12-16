# 开发记录

## 2026-12-16 · P0 工程起步

版本 `0.1.0`，本地空历史 `master`。以 [源码 SHA-256 清单](../evidence/p0/source-sha256.txt) 标识本轮实测源码。比赛 GitLab 权限待确认，本轮未推送。

### 变更

- **P0.1** 确认工程与上级目录没有 Git 历史或远端，在 `project` 内初始化 `master`，补充 README、忽略规则、LF 规则和日志。源码拟采用 Apache-2.0，文档拟采用 CC BY-SA 4.0，待团队确认。
- **P0.2** 实现 React + TypeScript 健康页和 FastAPI `/api/health`。后端探测 SQLite 查询和 libvips 的 PNG 读写能力，浏览器轮询后端并展示真实结果。Vite 开发端口 `5173`，Uvicorn 生产端口 `8000`，均绑定 `127.0.0.1`。生产静态资源由 FastAPI 托管。`uv.lock` 和 `frontend/package-lock.json` 锁定依赖。
- **P0.3–P0.5** 实现本地和 VM 通用的环境报告、临时目录 PNG 验证脚本，验证 Windows 开发、生产和服务重启路径，检查 VM 启动与 SSH 状态。

### 验证

Windows x64，系统构建 `22631`，Python `3.10.2`，uv `0.13.16`，Node.js `24.18.0`，npm `11.16.0`，Chrome `159.0.8154.58`。

| 命令或验证 | 结果 | 证据 |
|---|---|---|
| 新建 Python 环境执行 `uv sync --locked --offline --python 3.10 --no-python-downloads`，前端从缓存运行 `npm ci --offline` | 均为 `0`，按两份锁恢复依赖 | [依赖锁](../uv.lock) · [前端锁](../frontend/package-lock.json) |
| `python -m pytest -q` | `0`，1 项通过。FastAPI 的 OpenTelemetry 导入和 Starlette 的 TestClient 各有一条上游弃用提示 | [测试输出](../evidence/p0/windows-pytest.txt) |
| `npm --prefix frontend run build` | `0`，类型检查和生产打包通过 | [构建输出](../evidence/p0/windows-build.txt) |
| `python -X utf8 -m scripts.check_environment` | `0`，Windows 基础环境 SQLite 可用，libvips 不可用，Linux 专用项未测 | [环境报告](../evidence/p0/windows-environment.json) |
| `python -m scripts.png_smoke` | `0`，在隔离的 Windows Python 3.12.14 环境中使用 pyvips 3.2.0 和验证用 pyvips-binary 8.18.8，切块重读的 12 个 RGB 字节一致 | [PNG 输出](../evidence/p0/windows-png.txt) |
| `npm --prefix frontend run dev` 和 `python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000` | Playwright + 本机 Chrome 验证开发代理与生产静态资源。生产页实停后端后提示离线，重启后原页面自动恢复。浏览器观测到的请求均为回环地址 | [浏览器输出](../evidence/p0/windows-browser.txt) |
| VMware 启动与严格主机密钥检查的非交互 SSH | VM 启动通过，SSH 可达，认证失败。VM 环境、部署、PNG 和转发验收待测 | [VM 状态](../evidence/p0/openeuler-status.md) |

已打开检查生产环境 1440×900 截图。在线页显示版本、SQLite 和 PNG 状态。真正停服后，页面显示离线和自动重试提示，并隐藏上次的能力值。 [在线截图](../evidence/p0/windows-health-online.png) · [离线截图](../evidence/p0/windows-health-offline.png)

首次默认 npm 镜像缓存缺少前端依赖。使用临时项目缓存从 npm 官方登记库安装后，从锁文件和缓存重装通过。受限的 Windows 进程无法写入用 libvips 创建的临时 PNG，经授权以普通 Windows 进程在工程内的临时目录复跑通过。SSH 历史地址最初超时，启动 VM 后进入认证。VM 侧结果留待已有账号完成登录后补测。

下一个未完成项为 **P0.3**。先用已授权的身份登录 VM，执行 `cat /etc/os-release` 和 `python3 --version`，再按 README 跑环境、PNG、健康页和转发验证。等待登录期间可以独立推进 P1 的本地样例和 UI。

本轮 AI 记录见 [AI-P0-01](./ai-log.md#ai-p0-01)。
