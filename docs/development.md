# 开发记录

## 2026-12-17 · P6.10 Windows 系统缩放

在 `18adb57` 的 0.7.0 应用上增加只读显示采样和可见 Chrome 验收模式。系统缩放 125% 时复查 21 张截图，双稿原图对齐、缺块阻断、重试、重启交接和离线打印通过。恢复至 150% 后，分辨率、屏幕数和 DPI 与基线一致。[实测与复现](./experiments.md#p610) · [浏览器记录](../evidence/windows-125/browser.txt)

前端类型检查和构建通过，两个浏览器脚本通过语法检查。pytest 通过 23 项，保留 FastAPI 遥测和 Starlette 测试客户端的两条上游弃用警告。核对 Git 远端及分支跟踪关系时，本地 `master` 仅跟踪 `github/master`，比赛 GitLab 尚未配置。

## 2026-12-17 · P6.8–P6.9 压力反馈补测

沿用 0.7.0 的冻结发布包，基于 `cca47ce` 增加压力脚本、采样与证据核对。运行中快照在正常关机后落盘，另建关机快照。原内核已含 PSI 支持，备份引导配置后，仅为当前内核启用统一层级和 PSI。重启后系统、SSH、控制器及应用压力接口可用。原 P6 的 cgroup v1 数据完整保留。

常规 3,598/3,600 站和脉冲压力 821/1,200 站就绪，其余被下一站取代。两档均验证 D 组逐级停止预取、回收缓存和恢复。512 MiB 首次连续压力使报告请求超过 90 秒，保存失败记录后在两档使用相同的脉冲压力复测，持续过载仍是限制。脚本、命令、逐档结果与恢复方式见 [PSI 报告](./psi.md) 和 [证据](../evidence/psi/)。

`python -m pytest -q` 共 23 项通过、两条上游弃用警告。`node --check benchmarks/run.mjs`、Python 编译、原 P6 复算及 `python benchmarks/summarize.py --root evidence/psi --psi` 通过。临时组已释放。下一项为 P7.1。[AI 记录](./ai-log.md#ai-p68-01)

## 2026-12-17 · P6 实测、精修与回归

受测版 0.7.0，冻结提交 `e60d183`。新增多轮回放、取消记录、按稿次和区域隔离的标签页草稿，以及 [测量与汇总脚本](../benchmarks/)。[完整环境、复现命令、问题和限制](./experiments.md) · [AI 记录](./ai-log.md#ai-p6-01)

| 项目 | 核验结果 |
|---|---|
| P6.1–P6.3 | 两档资源组已核验并释放。大图三稿共六次正式导入均成功，0 次 OOM。A/B/C 共 2,700 站，2,576 就绪、124 被取代，62 个位置就绪画布签名一致。无真实展板授权样本，缺 PSI，D 无数据。[汇总](../evidence/p6/summary.csv) |
| P6.4 | 全审和局部重审各比对 82 格。两组前三类错误均为 0，各保留 4 个未结问题。[对照结果](../evidence/p6/quality.json) |
| P6.5 | 三项工具资料查证。OpenSeadragon 6.1.1 在同图同坐标上实测 90/90 站双侧目标块绘制完成。[逐站记录](../evidence/p6/viewer.json) |
| P6.6–P6.7 | 干净环境离线重装、类型和静态检查、生产构建、21 项测试、浏览器重启复验、离线打印及实验复算通过。已打开复查 24 张截图。[视口和时间](../evidence/p6/three/screens.json) · [三稿流程](../evidence/p6/three/browser.txt) · [校对单](../evidence/p6/three/campus-handoff.json) |

首次 512 MiB 脚本选择器超时，修正后复用已核验输入。首次 1 GiB 运行中断，已单列原始数据并从头重跑。首次干净目录未创建 pytest 临时父目录，补齐目录后全套通过。界面测试早期错误地假设首稿自带选区，已改为实际进入校对格后验证草稿。故障注入时曾出现 Windows 连接重置，改为先取回右图、换稿后再释放响应，最终运行正常。下一项 P7.1。

## 2026-12-17 · P5 低内存调度与教学实验

版本 `0.6.0`。基线和三条回放轨迹冻结于 `4ed073f`。生产双稿工作区使用 C，实验室提供 A–D、可复位预测、双侧原图等待、缓存命中、应用资源组曲线和逐站记录。 [基线](../evidence/p5/baseline.md) · [实验说明](./p5-experiment.md)

| 验收项 | 实测结果 |
|---|---|
| P5.1–P5.2 · 可复现策略与有界队列 | A、B、C 使用相同画布和原图就绪判定。独立用例覆盖按实际字节淘汰、配对优先、去重、在途读取失效和迟到视口拒绝。openEuler 实测队列峰值 18、并发峰值 4、应用 PNG 字节缓存峰值 623,873 B。 [pytest](../evidence/p5/pytest.txt) · [汇总](../evidence/p5/openeuler/summary.json) |
| P5.3–P5.4 · 实际限额与降级 | openEuler 的内存控制器实际限制为 536,870,912 B，后端与两个 PNG 导入子进程位于同一应用组。资源组峰值 115,720,192 B（110.4 MiB），`memory.failcnt=0`。当前为 cgroup v1 且没有内存 PSI，D 组标为无数据。压力分级和冷却逻辑经过单元测试。应用单元在实验后已释放。 [运行环境](../evidence/p5/openeuler/release.txt) · [限额实测](../evidence/p5/openeuler/scope-memory.txt) · [释放](../evidence/p5/openeuler/scope-released.txt) |
| P5.5 · 实验室 | Windows Chrome 经 SSH 连接 openEuler，回放冷启动、连续跳转和反复回访，显示实测资源组曲线、配对时间和缓存。可切回预测任务重新实验，并下载逐站 JSON。 [回放截图](../evidence/p5/openeuler/lab-replay.png) · [D 不可用截图](../evidence/p5/openeuler/pressure-unavailable.png) |
| P5.6 · 导入到报告 | 512 MiB 资源组内，从空图册导入两张 2048² 原创校园 PNG，生成对照并导出 HTML 和 JSON。A–C 三条轨迹共 72 次停靠均完成，16 个不同坐标的浏览器原图取样跨策略一致。回放前后校对状态、审计数据和报告局部 PNG 一致。 [openEuler 回放](../evidence/p5/openeuler/browser.txt) · [Windows 回放](../evidence/p5/windows/browser.txt) |

openEuler 单轮双侧等待中位数如下。Windows Chrome 记录绘制时间，服务端资源组记录内存。浏览器 HTTP 缓存关闭，各轮应用缓存独立，操作系统页缓存未清空。

| 轨迹 | A | B | C |
|---|---:|---:|---:|
| 冷启动巡视 | 47.6 ms | 53.6 ms | 53.0 ms |
| 连续跳转 | 39.0 ms | 40.2 ms | 39.3 ms |
| 反复回访 | 53.5 ms | 47.8 ms | 53.5 ms |

本轮小图的快速跳转均在下一站前就绪，实测过期读取为 0。自动化测试另外阻塞一次读取，验证 C 撤销排队并丢弃迟到的原图。单轮结果未观察到 C 稳定缩短等待，保留全部 A–C 数据供 P6 复测。Windows 20 项测试和 TypeScript 构建通过，依赖保留两条弃用提示。生产双稿工作区使用 C 完成 P4 三稿、重启和离线打印回归。 [Windows 构建](../evidence/p5/build.txt) · [P4 回归](../evidence/p5/p4-regression.txt)

首轮 systemd 直接执行虚拟环境解释器返回 `203/EXEC`。改用系统 Bash 启动同一个解释器后通过，SELinux 继续保持 Enforcing。浏览器首次对完整分段像素取样遇到分数视口边界，改用同一原图分段的内部像素，再用独立 API 测试对整块 PNG 做字节校验。P6 仍需验证两档限额、大图和多轮回放。 [AI-P5-01](./ai-log.md#ai-p5-01)

## 2026-12-17 · P4 第三稿重审与校对交接

版本 `0.5.0`。SQLite 迁移到 `user_version=3`，保留已有稿次、原区域批注和人工确认记录。问题处理、关联建立与解除、对照分析和重审范围均追加记录。导入新版后，旧稿确认记录可以查询，迟到写入由服务端拒绝。 [迁移](../backend/migrations/003.sql)

| 验收项 | 实测结果 |
|---|---|
| P4.1 · 状态与问题 | 同一份校对格数据驱动地图、清单和统计。退回后保留待答复，答复后要重新覆盖整个格才能结案。重新打开会撤去原确认的结案依据。 |
| P4.2 · 重审与沿用 | 独立用例中单一内部格的差异和邻域共 9 格，角落共 4 格。另测直接远端关联、漏审、局部覆盖、撤销、改后还原与过期原图凭据。 |
| P4.3 · 框选与溯源 | 浏览器完成两处框选、原尺寸复核和第三稿来源查看。API 验证解除关系、手动全量重审与重新打开。解除关系后，本稿已纳入的重审理由仍可追查。 |
| P4.4 · 离线报告 | 同一快照下载 HTML 和 JSON。停服后本地 HTML 展示原图 PNG、原始坐标、长中文和转义字符，Chrome 成功打印为 6 页 A4。快照包含完整校对格和最多 24 格的原尺寸图片摘录。 [HTML](../evidence/p4/campus-handoff.html) · [JSON](../evidence/p4/campus-handoff.json) |
| P4.5 · 三稿与失败回归 | 从空图册导入三张原创校园图，重启浏览器和服务后核对界面、SQLite 记录及两个报告。第三稿 2 格沿用、13 格需重审、1 格待答复。验收用例观察到错误沿用和错误放行各 0 次。并发提交同一凭据只写入一条确认。 [复验输出](../evidence/p4/browser.txt) · [恢复截图](../evidence/p4/handoff-restored.png) · [阻止预览确认](../evidence/p4/confirmation-blocked.png) |

校对格固定为裁到画布边界的 512 像素格。历史人工区域可以合并成完整格。双稿按 256 像素分段核对，两侧原图就绪后才能确认。允许沿用的格保留上一稿链接、连续稿号及最终对应到的人工事件。任一端落入实际变化格时触发直接关联，下一稿采用仍有效的关联。

报告中的时间采用 UTC，坐标为原图左上角原点与右下开区间。图像摘录以实际原图像素生成，每处最大 96×96，HTML 内嵌 PNG。P2 的普通区域批注保留正文和坐标，P4 的「退回修改」建立可跟踪的未结问题。

在 Windows x64、Python 3.10.2、libvips 8.18.8 和 Chrome 上执行。API 回归通过 16 项，依赖有两条上游弃用提示，TypeScript 检查与 Vite 生产构建通过。三稿可用工程中的 2048² 图稿重演。本次 P4 验收在 Windows 完成，openEuler 的限内存运行留在 P5。 [pytest](../evidence/p4/pytest.txt) · [生产构建](../evidence/p4/windows-build.txt) · [原创三稿](../examples/README.md) · [AI-P4-01](./ai-log.md#ai-p4-01)

从工程根目录执行 `node scripts/verify_p4.mjs` 复演浏览器验收，退出码 0 表示通过。先构建前端并准备带 libvips 的 Python 环境、本机 Chrome 和 Playwright Core。脚本默认读取 `.verification/node_modules/playwright-core/index.mjs`，支持通过 `PLAYWRIGHT_MODULE`、`CHROME_PATH` 和 `PYTHON_EXE` 指定绝对路径。设置 `P4_EVIDENCE_DIR` 可写到新的证据目录。 [复验脚本](../scripts/verify_p4.mjs)

## 2026-12-16 · P3 双稿比对与确认保护

版本 `0.4.0`。从独立判定器提交 `6bf98c6` 开始，实现图册追加不可变稿次、原图差异定位、并排和叠看、分段确认与撤销。数据库从 P2 的 `user_version=1` 迁移到 2，保留已有第一稿和批注。 [接口与规则](./p3-comparison.md) · [数据库迁移](../backend/migrations/002.sql)

| 验收 | 实测结果 |
|---|---|
| P3.1 · 独立判定与产品结果 | 逐行 RGB 判定覆盖单像素、跨格、边缘角点、远处及多处改动、同像素不同编码。产品测试的 7 个预置变化像素、变化格和八连通包围盒逐项一致。 [判定器](../tests/pixel_oracle.py) · [pytest](../evidence/p3/pytest.txt) |
| P3.2–P3.3 · 对齐与差异定位 | 尺寸不同拒绝进入图册。测试的整体平移和摘要缺失转入全量重审。校园样例 1→2 的 6,334 个像素、3 个变化格，以及 2→3 的 3,010 个像素、2 个变化格均与独立清单一致。覆盖邻域与已有关系的关联提醒。 [浏览器输出](../evidence/p3/browser.txt) |
| P3.4 · 双稿与分隔线 | Windows Chrome 159，1440×900 CSS 视口，设备像素比例 1.25。验收时左右宽度设为 43% / 57%，开合定位栏、拖动分隔线和切回并排后，当前分段中心与各自画布中心的偏差在 1 CSS 像素内。 [正常截图](../evidence/p3/aligned-review.png) |
| P3.5–P3.6 · 确认保护 | 实测右图延迟、拖动后旧响应、缺块 404、重试、叠看遮挡和切换真实稿次。确认与撤销正确保存。旧稿 ID、低一级预览、视口截断、缺块、过期代次、旧结果版本以及撤销后的旧证据重放被服务端拒绝。上述测试中的漏检和误确认均为 0。 [右图等待](../evidence/p3/waiting-right.png) · [缺块与重试](../evidence/p3/missing-right.png) |

Windows x64 用 Python 3.10.2、libvips 8.18.8 执行 `python -m pytest -q`，退出码 0，13 项通过，保留两条上游弃用提示。用 Node.js 24.18.0 执行 `npm --prefix frontend run build`，退出码 0。浏览器对生产服务的请求均来自回环地址。已打开检查正常、等待和缺块三态截图。 [构建输出](../evidence/p3/windows-build.txt) · [浏览器输出](../evidence/p3/browser.txt)

首轮延迟用例的路由只匹配了一个文件路径段，修正为覆盖图块列和行后，确认实际挂起了右图请求。非等宽窗口测试捕捉到布局重排中间帧的旧尺寸，改用 CSS 中心投影，并在提交时重新核对画布尺寸。另覆盖了确认后撤销，再重放已使用证据的情形。

P3 使用已核实的本机离线环境验收，openEuler 本轮未重新部署 P3。平移检测用于在发现迹象时转为全量重审，对齐仍需要人工核对固定标记。下一项为 **P4.1**，实现跨稿业务状态、未结批注与业务事件。 [AI-P3-01](./ai-log.md#ai-p3-01)

## 2026-12-16 · P2 真实导入、切图和第一稿

版本 `0.3.0`，P2.1–P2.5 已验收。新增 [SQLite 迁移](../backend/migrations/001.sql)、[导入进程和队列](../backend/imports.py)、[图像处理](../backend/engine/png.py) 与 [最小 API](./p2-api.md)。界面沿用 P1 图纸查看器，新增真实图册、拖放和选取、导入进度、原图分段核对、确认与撤销。第一稿发布后保持不可变，浏览位置、待办与批注从后端恢复。

| 环境与命令 | 实测结果 |
|---|---|
| Windows x64，Python 3.10.2、pyvips 3.2.0、libvips 8.18.8，`python -m pytest -q`，退出码 0 | 四项通过。直接按像素比对 1031×577 PNG 的四角、跨格线和最末 7×65 图块，验证摘要、磁盘不足 507、损坏 PNG、重复导入 409、原图缺块拒绝确认、分段重复操作和异常重启状态恢复。两条依赖弃用提示仍存在。 [测试输出](../evidence/p2/windows-pytest.txt) |
| Windows，Node.js 24.18.0，`npm --prefix frontend run build`，退出码 0 | TypeScript 检查与 Vite 生产构建通过。 [构建输出](../evidence/p2/windows-build.txt) |
| Windows Chrome 159，1440×900，Uvicorn 生产服务和独立数据目录 | 导入实际 2041×2007 图稿，创建并重命名图册。原图分段确认、撤销、批注和位置重启恢复通过。上传中途实际停止 Uvicorn，重启后重新拖放成功。 [浏览器输出](../evidence/p2/windows-browser.txt) · [工作区](../evidence/p2/imported-workspace.png) · [分段校对](../evidence/p2/segmented-review.png) · [损坏 PNG](../evidence/p2/invalid-png.png) |
| openEuler 24.03 LTS-SP3，2 vCPU，Python 3.11.6、libvips 8.18.8，`python -m scripts.check_import campus-v1.png`，退出码 0 | 16,384×16,384 原创 RGB8 PNG，端到端 4.871 秒，图像子进程峰值 RSS 167.7 MiB，暂存文件采样峰值 16,873,148 字节，最终图像文件 16,749,619 字节。操作缓存关闭，配置缓存内存阈值 32 MiB。最后一个原图图块 (31,31) 可读。数字来自最终验收构建的单次测量。 [原始指标](../evidence/p2/openeuler-large-import.json) · [构建包摘要](../evidence/p2/openeuler-release.txt) |
| Windows Chrome 1440×900，经 SSH 转发到 openEuler | 已打开检查实际导入的大图工作区。适屏加载预览层，原尺寸下浏览器绘出原图层。 [浏览器记录](../evidence/p2/openeuler-browser.txt) · [VM 工作区](../evidence/p2/openeuler-large-workspace.png) |

开发途中修复 Windows 峰值 RSS 的本机调用参数类型、子进程监视父进程时的缓冲锁，以及前端模块在 Windows 上的大小写冲突，随后重新执行了测试。验收只使用项目原创且无具体校名的图稿。

下一个任务为 **P3.1**。先写产品之外的逐行像素判定器，再增加第二稿、对齐校验与双稿规则。P2 的服务端验证分段、层级、范围和文件可用性，浏览器根据当前帧判断是否实际绘制；跨稿绘制证据由 P3 接续。目标 VM 的 cgroup v2 和内存 PSI 条件保持 P0 记录。

本轮 AI 记录见 [AI-P2-01](./ai-log.md#ai-p2-01)。

## 2026-12-16 · 校园样例通用命名

按用户要求，图纸统一采用「校园导览图」等通用标注。更新三稿源文件、界面文案、测试清单和字体子集名称。2048² 与 16,384² 样例均重新生成两次，验证重复生成的 SHA-256，并确认四处改动的像素包围盒、像素数和图块索引与 P1 验收清单一致。Windows Chrome 重新验证图册和校对流程，刷新所有 P1 截图。 [生成证据](../evidence/p1/campus-generation.txt) · [浏览器验证](../evidence/p1/browser.txt) · [图册截图](../evidence/p1/collection-1366x768.png)

## 2026-12-16 · P1 验收

版本 `0.2.0`。原创样例提交 `f888ced`。Windows x64 使用 Python `3.10.2`、Pillow `12.2.0`、Node.js `24.18.0`、Vite `8.4.4` 和 Chrome `159.0.8154.58` 验收。openEuler 本轮沿用上一阶段的部署条件，未重新部署 P1。

| 任务 | 结果 | 证据 |
|---|---|---|
| P1.1 原创图稿、坐标与复现 | 固定种子和本地字体，2048² 与 16,384² 两种尺寸均独立生成两次，六张 PNG 的对应 SHA-256 一致。完整像素比对只发现四处预定改版。第二稿路线实际跨过开发版两个 512 像素图块和大图十一个图块 | [样例说明](../examples/README.md) · [改动清单](../tests/campus_changes.json) · [生成输出](../evidence/p1/campus-generation.txt) |
| P1.2 图册和工作区 | 真实 PNG 缩略图、稿次、上下文裁片和批注面板可用。FastAPI 托管本地样例，OpenSeadragon 随工作区按需载入。样例批注和上次核对位置保存到当前浏览器 | [生产构建](../evidence/p1/build.txt) |
| P1.3 真实交互 | 验证选择三稿、滚轮和按钮缩放、原寸、适屏、拖动、缩略图、面板收放、清单重复定位、框选、Esc 和批注。模拟输入法组合事件，快捷键保持在批注字段内 | [浏览器输出](../evidence/p1/browser.txt) |
| P1.4 视觉与回归 | 1366×768、1920×1080 的图册、工作区和局部截图均已打开检查，另查 1093×614、设备像素比例 1.25 的紧凑布局。阻断本地图像请求验证中文错误提示和恢复 | [异常截图](../evidence/p1/image-unavailable-1366x768.png) · [pytest](../evidence/p1/pytest.txt) |

| Windows 视口 | 图册 | 工作区 | 房号局部 |
|---|---|---|---|
| 1366×768 | [图册](../evidence/p1/collection-1366x768.png) | [工作区](../evidence/p1/workspace-1366x768.png) | [房号](../evidence/p1/detail-1366x768.png) |
| 1920×1080 | [图册](../evidence/p1/collection-1920x1080.png) | [工作区](../evidence/p1/workspace-1920x1080.png) | [房号](../evidence/p1/detail-1920x1080.png) |

复验命令为 `uv run --locked python -m pytest -q`、`npm --prefix frontend run build` 和 [样例说明](../examples/README.md) 中的两个尺寸比对命令。浏览器流程通过 Vite 开发代理和 FastAPI 生产入口操作，页面请求均为回环地址。pytest 两项通过，依赖仍有两条 P0 已记录的弃用提示。

首轮检查发现 1920×1080 上自动定位倍率偏大、房号标记压到楼名、缺图时查看器重复输出英文错误。修正为受限倍率和原图坐标中心定位，缩小楼名下方的核对框，并保留单一中文错误反馈。补测了拖动后再次点击同一位置、缺图重试和紧凑布局。初次字体读取发生于整份文件尚未下载完毕时，完整下载并校验 SHA-256 后从固定上游修订生成了字体子集。

交接边界为 P2 的正式导入、图块生成和 SQLite 图册保存，P3 的双图并排联动与叠看、自动差异和确认校验，以及 P4 的跨稿状态、关联重审和导出。样例定位数据由作者编写，应用文件不读取测试清单。下一项为 **P2.1**，先定义数据结构、迁移与最小接口。

本轮 AI 记录见 [AI-P1-01](./ai-log.md#ai-p1-01)。

## 2026-12-16 · P0.3–P0.5 复现与验收

版本 `0.1.0`，VM 实测源码提交 `341657afcce2d0788f1f984a3f2144b104b427d9`。工程从该提交归档，与 Windows 重新构建的静态资源打包，通过 SSH 放到 VM 的新 ext4 目录并校验 SHA-256。 [实测包记录](../evidence/p0/openeuler-release.txt)

| 验收项 | 命令或操作 | 结果及证据 |
|---|---|---|
| P0.3 · Windows | 新建环境执行 `uv sync --locked --offline --python 3.10 --no-python-downloads`，运行 `python -m pytest -q`、`npm ci --offline`、`npm run build`，验证 Vite 开发代理和生产健康页 | 依赖复现、接口测试和构建通过。接口测试有两条上游弃用提示。 [Windows 复验](../evidence/p0/windows-recheck.txt) |
| P0.3 · openEuler | 独立目录用 uv `0.13.16` 执行 `uv sync --locked --no-dev --extra imaging-binary`，以 `uv run --locked --offline` 运行 `scripts.check_environment` | openEuler 24.03 LTS-SP3、Python `3.11.6`、SQLite `3.42.0`。系统没有 libvips，使用锁定的 libvips `8.18.8`。运行中的内核使用 cgroup v1，内存 PSI 路径缺失。 [环境检查](../evidence/p0/openeuler-status.md) · [JSON 输出](../evidence/p0/openeuler-environment.json) |
| P0.4 · PNG | 设置 `TMPDIR` 为 VM 的 ext4 部署目录，按 README 以离线模式运行 `python -m scripts.png_smoke` | `0`，完成 3×2 RGB PNG 解码、2×2 切块、写入磁盘和重读，12 个 RGB 字节完全一致。 [测试输出](../evidence/p0/openeuler-png.txt) |
| P0.4 · SSH 健康页 | VM 生产后端绑定 `127.0.0.1:8000`，Windows 以 `127.0.0.1:18000` 转发到该端口。保留 SSH 会话，向原 Uvicorn 进程发出 `SIGTERM`，再重新启动 | VM 直连与转发后的健康数据一致。Windows Chrome 同一页面在线 → 离线 → 恢复，观察到的请求均发往回环地址。 [浏览器验证](../evidence/p0/openeuler-browser.txt) |
| P0.5 · 新环境复现和截图 | 使用新建的 Windows 验证环境及 VM 独立目录，按 [README](../README.md) 安装、构建、启动和复验 | 通过。已打开检查 1440×900 截图中的状态文字、应用版本和能力字段。 [在线截图](../evidence/p0/openeuler-health-online.png) · [离线截图](../evidence/p0/openeuler-health-offline.png) |

VM 的最小安装缺少 `tar`，改用 Python 标准库解包后安装通过。Windows 上首次无法复用已认证的 Git OpenSSH 连接，改用 PuTTY `0.85` 的会话共享完成远程操作。最初的转发请求被服务端以 `Administratively prohibited` 拒绝。取得授权后，针对该账号应用 `AllowTcpForwarding local` 和 `PermitOpen 127.0.0.1:8000`，验证了生效配置并重载 sshd。`sudo` 的中文提示在终端显示乱码，以英文提示重新认证后成功。新 SSH 会话验证了允许的实际转发，测试服务在取证后已停止。 [OpenSSH 配置说明](https://man.openbsd.org/sshd_config#PermitOpen)

下一项为 **P1.1**，实现可复现的原创校园导览图三稿及改动坐标清单。cgroup v2 和内存 PSI 的实际可用性留作 P5 的运行条件。

本轮 AI 记录见 [AI-P0-02](./ai-log.md#ai-p0-02)。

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
