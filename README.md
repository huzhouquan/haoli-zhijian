# 毫厘之间

面向 openEuler 低内存环境的超大幅图纸改版校对应用。

本项目参加 2026 年全国大学生计算机系统能力大赛操作系统设计赛华东区域赛，属于 OS 应用开发赛道第二方向「基于开源操作系统开发应用程序」，采用自主开发路线。题目聚焦同尺寸、同坐标系的无损 RGB PNG 图纸，计划支持大图分块浏览、跨稿差异定位和校对交接。

应用供单人使用，后端在本机或 openEuler VM 上运行，浏览器通过回环地址访问，运行时无需外网。应用支持图稿导入、原图分块、双稿差异定位、跨稿校对交接、离线报告和调度实验。原创校园图样例统一使用通用校园标注。 [P5 调度实验](./docs/p5-experiment.md) · [P6 实测、同类对照与复现](./docs/experiments.md) · [cgroup v2 与 PSI 补测](./docs/psi.md)

## Windows 快速启动

在 `project` 工程根目录运行以下命令。需要 Python 3.10 或更高版本、[uv](https://docs.astral.sh/uv/getting-started/installation/) 和 Node.js 22.12+ 的 22.x 版本或 Node.js 24+。首次安装依赖需要访问包源。Windows PowerShell 使用 `npm.cmd`。

```powershell
uv sync --locked --extra imaging-binary
npm.cmd --prefix frontend ci
npm.cmd --prefix frontend run build
uv run --locked --extra imaging-binary python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

打开[生产图册](http://127.0.0.1:8000/)。新建图册后，拖放或选择 PNG。加载完成后框选区域，在批注栏使用「按原尺寸核对」逐段确认，也可撤销确认。批注、确认和上次位置保存在 SQLite，重启后可从图册继续。顶部服务状态入口打开[健康页](http://127.0.0.1:8000/#/service)，接口为 [`/api/health`](http://127.0.0.1:8000/api/health)。FastAPI 托管 `frontend/dist/`，用 `Ctrl+C` 停止服务。

开发时在两个终端分别运行，同样从工程根目录执行。

```powershell
uv run --locked --extra imaging-binary python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload --reload-dir backend
```

```powershell
npm.cmd --prefix frontend run dev
```

打开[开发图册](http://127.0.0.1:5173/)。Vite 将 `/api` 转发到 `127.0.0.1:8000`，开发资源和生产资源都从本机加载。

## 校园图三稿样例

样例工作区可切换三稿，选择核对位置，通过拖动、滚轮或缩略图定位。用 `↑` / `↓` 或 `[` / `]` 切换上一处、下一处，按 `Esc` 退出框选。样例批注保留在当前浏览器。

实际图册打开第一稿后，点击「导入新版」上传同尺寸 PNG。先查看两处未改动固定标记，再声明是否同坐标。系统生成变化清单后，可按原尺寸逐段核对。叠看用于观察差异，并排模式用于确认。 [对照规则与 API](./docs/p3-comparison.md)

在实际图册点击「查看校对交接」，按状态筛选校对格，并从地图或清单定位。选择「进入原图复核」可查看该格的原图分段。用「框选关联」拖出两个区域，任一端出现像素变化时，对端进入重审范围。校对格可退回、答复、复核结案或重新打开；「生成报告快照」可下载同一份 HTML 和 JSON。 [离线 HTML 样例](./evidence/p4/campus-handoff.html) · [JSON 样例](./evidence/p4/campus-handoff.json)

```powershell
uv run --locked python examples/generate_campus.py --size 16384
uv run --locked python tests/test_campus_samples.py --directory data/campus-full --size 16384
```

小图随工程提供。以上命令生成并校验三张 16,384×16,384 的大图，生成目录为 `data/campus-full`。种子、较小开发版的复现方法、坐标和样例来源见[样例说明](./examples/README.md)。

## openEuler 验证步骤

先将工程源码和已在 Windows 构建好的 `frontend/dist/` 解包到 VM 的独立磁盘目录。`/tmp` 可能挂载为 tmpfs，验证真实磁盘写入时可先用 `findmnt -T /var/tmp` 检查目录类型，再用 `mktemp -d /var/tmp/haoli-p0.XXXXXXXX` 创建验证目录。校验传输后的压缩包摘要，并可用 `python3 -m tarfile -e release.tar.gz .` 解包，适用于未安装 `tar` 的系统。

VM 需要 Python 3.10 或更高版本及 uv。如果 VM 没有 uv，可在隔离的工具环境中安装本轮使用的版本。首次安装需要访问包源。

```sh
tools_dir=$(mktemp -d)
python3 -m venv "$tools_dir"
"$tools_dir/bin/python" -m pip install uv==0.13.16
export PATH="$tools_dir/bin:$PATH"
```

以下命令从 VM 的工程根目录运行。`imaging-binary` 从预编译 wheel 安装锁定版本的 libvips，并安装对应的 pyvips 绑定。已有支持 PNG 的系统 libvips 时，可将 `IMAGING_EXTRA` 设为 `imaging`。

```sh
IMAGING_EXTRA=imaging-binary
uv sync --locked --no-dev --extra "$IMAGING_EXTRA"
uv run --locked --offline --no-dev --extra "$IMAGING_EXTRA" python -m scripts.check_environment
TMPDIR="$PWD" uv run --locked --offline --no-dev --extra "$IMAGING_EXTRA" python -m scripts.png_smoke
uv run --locked --offline --no-dev --extra "$IMAGING_EXTRA" python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Windows 另开终端建立 SSH 转发，将 `VM_USER` 和 `VM_HOST` 换为实际用户和地址。如果使用别的本地端口，浏览器地址也需要对应修改。

```powershell
ssh -o ExitOnForwardFailure=yes -N -L 127.0.0.1:18000:127.0.0.1:8000 VM_USER@VM_HOST
```

打开[转发后的图册](http://127.0.0.1:18000/)或[健康页](http://127.0.0.1:18000/#/service)。检查停服恢复时，保留健康页和转发会话，停止再重启 VM 上的后端。

如果转发日志显示 `Administratively prohibited`，请由 VM 管理员核对登录账号的 SSH 转发策略。本轮验收仅为该账号启用了 `AllowTcpForwarding local`，并用 `PermitOpen 127.0.0.1:8000` 限定目的地址。 [OpenSSH 配置说明](https://man.openbsd.org/sshd_config#PermitOpen) · [实测环境](./evidence/p0/openeuler-status.md)

## 验证命令

```powershell
uv run --locked --extra imaging-binary python -m pytest
npm.cmd --prefix frontend run build
uv run --locked python -X utf8 -m scripts.check_environment
```

- `pytest` 验证健康接口状态、版本、缓存控制和能力字段。`build` 先进行 TypeScript 检查，再生成生产静态文件。成功退出码为 `0`。
- `check_environment` 输出环境 JSON，退出码 `0` 表示报告成功生成。每项的探测结论以报告内容为准。
- `png_smoke` 通过临时目录验证 3×2 RGB PNG 解码、2×2 切块、落盘和逐字节回读，成功退出码为 `0`。缺少 pyvips、libvips 或 PNG 支持时退出非零。
- 保存好的前端静态文件和已同步的 Python 环境可以离线启动。uv 可加上 `--offline` 使用本地缓存，或使用虚拟环境里的 Python 直接启动后端。
- 服务启动后，从工程根运行 `python -m scripts.check_import data/campus-full/campus-v1.png`。命令会新建测试图册，实际流式导入并输出耗时、引擎峰值 RSS、暂存文件和最终文件字节。可通过 `--port` 指定测试服务端口。
- 用户数据默认写入 `data/app`。通过 `HAOLI_DATA_DIR` 指定独立目录；每个数据目录只运行一个服务进程。 [P2 接口和恢复说明](./docs/p2-api.md)

## 项目记录

- [项目计划书](./项目计划书.md) · [开发记录](./docs/development.md) · [AI 使用记录](./docs/ai-log.md)
- 源码许可拟选 Apache-2.0，文档拟用 CC BY-SA 4.0。待团队确认后补充正式许可文件。
