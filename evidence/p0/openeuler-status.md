# openEuler VM 检查 · 2026-12-16

| 项目 | 状态 | 本轮依据 |
|---|---|---|
| VMware、SSH 登录和文件传输 | 可用 | 比赛 VM 正在运行。校验已有主机密钥并由用户在本机完成认证，通过 PuTTY 会话上传工程包，VM 端 SHA-256 校验通过 |
| 系统发行版 | 可用 | `/etc/os-release` 报告 openEuler 24.03 LTS-SP3，内核 `6.6.0-132.0.0.111.oe2403sp3.x86_64` |
| 架构、CPU、内存 | 可用 | `x86_64`、2 个逻辑 CPU，客户机可见内存 `3536412672` 字节 |
| 项目所在文件系统 | 可用 | 部署目录在 `/var/tmp`，实际挂载为根分区 ext4。环境报告记录总容量 `36749991936` 字节，当时可用 `32606908416` 字节。`/tmp` 是 tmpfs |
| Python、uv | 可用 | 系统 Python `3.11.6`，从独立工具环境执行 uv `0.13.16`，从新建应用环境按锁文件安装依赖 |
| 系统 libvips | 不可用 | 系统中找不到 `vips` 命令，`rpm -q` 确认未安装 `vips`、`vips-tools` 或 `libvips` |
| 应用 libvips 和 PNG 读写 | 可用 | `imaging-binary` 额外依赖提供 libvips `8.18.8`。在 ext4 测试目录成功解码、切块、写出和重读 PNG，逐字节比对通过 |
| SQLite | 可用 | Python 环境内 SQLite `3.42.0`，内存查询通过 |
| cgroup v2 | 不可用 | `findmnt` 只列出 cgroup v1 挂载，`/sys/fs/cgroup/cgroup.controllers` 不存在 |
| 内存 PSI | 不可用 | 当前启动实例缺少 `/proc/pressure/memory` |
| VM 本地健康接口 | 可用 | VM 内访问 `127.0.0.1:8000/api/health` 返回 HTTP `200`，SQLite 和 PNG 能力均可用 |
| SSH 转发与浏览器恢复 | 可用 | 旧连接返回 `Administratively prohibited`。经用户授权，在 VM 启用该账号到 `127.0.0.1:8000` 的本地转发。新 SSH 连接下，Windows Chrome 经 `127.0.0.1:18000` 显示服务状态，实停后端后显示离线，重启后同一页面自动恢复 |

原始输出见 [环境 JSON](./openeuler-environment.json)、[PNG 测试](./openeuler-png.txt) 和 [浏览器验证](./openeuler-browser.txt)。运行命令见 [README](../../README.md#openeuler-验证步骤)。
