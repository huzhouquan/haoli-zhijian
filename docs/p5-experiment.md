# P5 调度实验

「实验室」使用真实图册的最新两稿。没有可用图册时，可导入原创校园实验图。先记录预测，再选择相同轨迹切换策略。每轮均保留就绪、失败、超时和被下一站取代的停靠，完成后可以下载 JSON。实时状态显示服务端的队列、缓存与资源组，回放记录显示浏览器原图绘制和关联的服务端采样。

| 策略 | 图块路径 |
|---|---|
| A | 原有按需 HTTP GET。浏览器无持久的解码图块缓存。 |
| B | 有界队列、同图块读取合并、16 MiB PNG 字节缓存和普通的相邻图块预取。 |
| C | 在 B 的基础上，优先补齐当前视口已经绘出一侧的同位置图块，并取消没有当前需求的排队工作。 |
| D | 在 C 基础上使用应用内存资源组的 PSI 与内存上限。任一必需指标缺失时，保持固定预算并显示 D 无数据。 |

生产双稿工作区使用 C。每次回放创建空的独立应用缓存，同一浏览器画布、分层图块和原图判定适用于所有策略。浏览器 HTTP 缓存关闭，缩略预览始终使用相同策略。应用层冷启动没有清空操作系统页缓存。缓存命中来自前次读取或预取，当前停靠提前发起的可见读取单独计为 `primed`。读取字节来自应用读取接口，计量范围包括已由操作系统页缓存提供的数据。

受管调度的并发上限是 4 个读取，等待队列上限是 160 项。快速跳转时，已启动且无法取消的系统读取可以自然结束。若完成时已无当前视口，C/D 丢弃结果并累计无效读取字节。原图确认沿用 P3 的双侧绘制校验和 P4 的持久化规则。

D 每秒最多读取一次应用资源组数据。资源组使用量达到上限的 85% 或 PSI 的 `some avg10` 达到 5% 时先暂停预取。压力持续至少两秒时，将 D 的缓存预算缩到 4 MiB。使用量回到 70% 以下且 PSI 降到 1% 以下时，经过八秒冷却逐级恢复。按服务真实资源组读取 cgroup v2 指标，也记录 cgroup v1 的有效限制和失败计数。 [Linux cgroup v2 文档](https://docs.kernel.org/admin-guide/cgroup-v2.html)

## 复验

本机从项目根先构建前端，然后运行下列命令。Playwright Core 的安装位置、浏览器和解释器可通过 `PLAYWRIGHT_MODULE`、`CHROME_PATH` 和 `PYTHON_EXE` 指定。默认使用 `.verification/node_modules/playwright-core/index.mjs` 及项目虚拟环境。

```powershell
uv run --locked --extra imaging-binary python -m pytest -q
npm.cmd --prefix frontend run build
node scripts/verify_p5.mjs
```

openEuler 使用已构建前端和锁定的 Python 环境。脚本启动临时系统单元，后端以当前普通账号运行。上限作用于服务和同组子进程，单元最长运行 30 分钟。cgroup v2 使用 `MemoryMax`，cgroup v1 使用 `MemoryLimit`。 [systemd 资源控制](https://www.freedesktop.org/software/systemd/man/251/systemd.resource-control.html)

```sh
bash scripts/run_p5_scope.sh start 512M
bash scripts/run_p5_scope.sh evidence
```

Windows 通过已有的 SSH 转发运行相同的浏览器验收。先结束其他正占用目标端口的测试服务。

```powershell
$env:P5_ORIGIN = 'http://127.0.0.1:18000'
$env:P5_EVIDENCE_DIR = 'evidence/p5/openeuler'
node scripts/verify_p5.mjs
```

在 openEuler 再运行 `bash scripts/run_p5_scope.sh evidence`，核对图像子进程继承的资源组、峰值和有效上限。最后运行 `bash scripts/run_p5_scope.sh stop` 回收临时单元。验收用的是 2048² 原创校园 PNG 和三条定长轨迹。16,384²、两档限额和多轮统计属于 P6。
