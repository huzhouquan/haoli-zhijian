# openEuler VM 检查 · 2026-12-16

| 项目 | 状态 | 本轮依据 |
|---|---|---|
| VMware 虚拟机 | 可用 | `vmrun -T ws start <vmx> nogui` 退出码 `0`，随后 `vmrun -T ws list` 显示比赛 VM 已运行 |
| SSH 网络和主机密钥 | 可用 | 首次连接超时，启动 VM 后，启用严格主机密钥校验的 SSH 收到服务端提示并进入认证 |
| 自动 SSH 登录 | 不可用 | `ssh -o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=yes <VM_USER>@<VM_HOST>` 返回 `Permission denied (publickey,gssapi-keyex,gssapi-with-mic,password)`，退出码 `255` |
| SSH 转发与健康页 | 未测 | 登录未通过，尚未在 VM 启动应用与转发 |
| 系统发行版 | 未测 | VMware 日志记录客户机启动内核为 `6.6.0-132.0.0.111.oe2403sp3.x86_64`，待用 `/etc/os-release` 核实发行版 |
| 架构 | 未测 | 内核日志标识 `x86_64`，待用 `uname -m` 核实 |
| CPU 和内存 | 未测 | VMware 配置分配了 2 个 vCPU、4096 MiB，待在客户机内核实可用资源 |
| 项目所在文件系统空间 | 未测 | 待运行环境脚本或 `df -h .` |
| Python | 未测 | 待运行 `python3 --version` |
| libvips 及 PNG 读写 | 未测 | 待运行环境脚本与 PNG 测试 |
| SQLite | 未测 | 待运行环境脚本中的 SQLite 内存查询 |
| cgroup v2 | 未测 | 待检查 `/sys/fs/cgroup/cgroup.controllers` |
| 内存 PSI | 未测 | 待检查 `/proc/pressure/memory` |

恢复登录后，在 VM 内先执行 `cat /etc/os-release`、`uname -m`、`python3 --version`、`df -h .`、`command -v uv` 和 `command -v vips`，再按 [README](../../README.md#openeuler-验证步骤) 运行环境与 PNG 检查。VM 保持运行，便于继续验证。
