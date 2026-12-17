# 毫厘之间 · P6 实测与质量回归

> 此页保留原 cgroup v1 实验。2026-12-17 在同一台 VM 启用 cgroup v2 和 PSI 后，已完成 [A–D 两档重测与压力反馈验证](./psi.md)。
>
> [P6.10 Windows 系统缩放实测](#p610) 补充了 P6.6 的等效视口测试。

2026-12-17，应用 0.7.0，受测源码 `e60d1833e645235a5f08bb43c719d335021317c7`。此提交冻结应用和轨迹，测量脚本、结果与本文随下一笔提交保存。

两档限额均完成三张 16,384² 图稿的导入、对照、回放及报告校验。512 MiB 快跳时 B 的就绪率最高，1 GiB 快跳时三组均能完成，C 在该档暖缓存下 P95 最短。现有证据无法支持某个策略普遍更快，也不能把两次运行的差异归因于内存上限。四对质量样本中，局部重审要求重看 40/82 格，全审要求重看 82/82 格。两者都保留全部 4 个未结项。没有真人计时。

## P6.1–P6.2　输入、环境与成本

- openEuler 24.03 LTS-SP3，内核 6.6.0-132.0.0.111.oe2403sp3.x86_64，2 vCPU，MemTotal 3,453,528 KiB，ext4，systemd 255，Python 3.11.6、SQLite 3.42.0、pyvips 3.2.0、libvips 8.18.8。VM 发布包 SHA-256 为 `bbb3e0da1c485a91aa802ada9d65eb25d35dcf3b99a7a465948a33920f673ffb`。
- Windows 主机运行 Chrome 159.0.8154.58、Playwright Core 1.61.1、Node 24.18.0，SSH 本地转发至 VM 回环服务。浏览器视口 1440×1000，DPR 1。限额覆盖后端和实际解码进程，排除 Windows 浏览器、SSH 和 VM 其他服务。两次采集系统交换空间总计与空闲量均为 4,112,380 KiB，未强制关闭交换。cgroup v1 读取 `MemoryLimit` 和内存控制器峰值。缺少内存 PSI，**D 无数据**，降级结果不算 D。
- [三稿生成器](../examples/generate_campus.py) 采用通用校园标注与无损 RGB8。每档清单记录文件及解码像素 SHA-256、大小、各任务状态和进程组。[独立答案](../tests/campus_changes.json) 与服务一致，1→2 变化 411,392 像素、13 格，2→3 变化 171,831 像素、7 格。另有 2048² 三稿和 2051×2053 残边样本。**缺少有授权的真实展板对**，本次只覆盖可再分发样例，不推断真实印刷、扫描偏移或有损图的效果。

| 后端上限 | 上传到可用，逐稿秒 | 解码进程最高 RSS | 组峰值 | 导入失败 / OOM 击杀 | 证据 |
|---|---|---:|---:|---:|---|
| 512 MiB | 10.81 / 9.58 / 9.08 | 169.93 MiB | 240.61 MiB | 0 / 0 | [清单](../evidence/p6/512/manifest.json) · [限额与成员](../evidence/p6/512/scope.txt) · [释放](../evidence/p6/512/released.txt) |
| 1 GiB | 5.39 / 5.62 / 5.81 | 169.45 MiB | 281.86 MiB | 0 / 0 | [清单](../evidence/p6/1024/manifest.json) · [限额与成员](../evidence/p6/1024/scope.txt) · [释放](../evidence/p6/1024/released.txt) |

上传到可用包含传输及约 200 ms 的轮询粒度。每档三稿任务的 `output_bytes` 合计 50,262,374 B。共享数据目录首档后为 55,706,470 B，末档停服后为 164,029,490 B，含中断实验及各次报告。末档在线统计 164,030,002 B 时 SQLite 正回收 WAL/SHM，以停服后读数为准。组峰值远低于上限，未触发强制回收，不能评价严重压力下的表现。

首档首次回放因测试脚本精确匹配下拉标签超时，修正选择器后核对三稿摘要并复用同组已导入图册，保留清单中的 `previous_errors`。1 GiB 首次运行在 5/9 组后中断，[750 站原始记录](../evidence/p6/interrupted-1024/) 单列排除。恢复 VM 后从新图册重新导入并完整回放。两档运行时间和宿主负载不同，未随机化顺序。每档各组执行后复取 JSON 与 HTML 快照，去掉快照编号和生成时间后，在同一图册内校验内容摘要不变。

## P6.3　双侧原图等待

[逐站 512](../evidence/p6/512/stops.csv) · [逐站 1024](../evidence/p6/1024/stops.csv) · [逐轮计数 512](../evidence/p6/512/rounds.json) · [逐轮计数 1024](../evidence/p6/1024/rounds.json) · [36 行分组汇总](../evidence/p6/summary.csv)

A 原生按需，B 固定预算与预取，C 配对优先与过期取消。每档按巡视、快跳、往返依次执行 A/B/C。每组 5 轮各 30 站，首轮新建应用缓存会话，后四轮复用同一会话。关闭浏览器 HTTP 缓存，保留系统页缓存。A 无应用缓存，冷暖只表示轮次，缓存计数留空。轨迹字段 `cold` 表示匀速巡视，缓存阶段看 `cache` 列。

每站用浏览器同一 `performance.now()` 从发起切换计至两侧各自绘制完目标原图。取两侧较大值为等待，绝对差为不同步时长。就绪站按事件计算中位数和最近秩 P95，保留慢样本。超时率分母为全部停靠。巡视和往返最短停留 125 ms，快跳 55 ms 后取代未就绪站，每轮末站及普通站最多等 2 s。总耗时含停留和轮末采样。每个就绪站对比两侧画布中心内缩后的像素签名，62 个不同位置跨组一致。签名仅用于绘制回归，全图判定另用独立像素答案。

| 快跳 | 首轮就绪 / 30 | 首轮中位 / P95 ms | 暖轮就绪 / 120 | 暖轮中位 / P95 ms | 暖轮左右差 P95 ms |
|---|---:|---:|---:|---:|---:|
| 512 A | 12 | 48.25 / 79.4 | 79 | 44.80 / 53.7 | 19.1 |
| 512 B | 29 | 42.70 / 48.6 | 104 | 40.85 / 49.1 | 18.0 |
| 512 C | 13 | 52.20 / 62.0 | 89 | 42.80 / 53.5 | 21.8 |
| 1024 A | 30 | 26.00 / 41.1 | 120 | 25.50 / 35.7 | 11.9 |
| 1024 B | 30 | 25.65 / 32.7 | 120 | 26.00 / 44.2 | 11.6 |
| 1024 C | 30 | 23.80 / 30.6 | 120 | 23.50 / 27.5 | 6.1 |

512 MiB 共 144.903 s，1,226/1,350 站就绪。快跳 A/B/C 分别有 59/17/48 站被取代。1 GiB 共 143.328 s，1,350/1,350 站就绪。两档超时、图块失败和用户取消各 0，用户取消另有界面用例。就绪样本有选择偏差，要同时看分母。512 MiB 暖巡视时 B 即使命中 100%，P95 仍为 68.6 ms，高于 A 的 61.5 ms。往返同档 B 为 54.5 ms，C 为 61.6 ms。两档 B/C 的应用层无效读取均为 0 B，未观察到过期取消带来字节收益。读取字节统计在文件接口层，包含预取，不能等同物理磁盘流量。

## P6.4　全审和局部重审

[测试代码](../tests/test_review_scope.py) 先给旧稿每格写入人工确认测试事件，再加入一个未结问题。新稿按独立变化坐标计算八邻域、边界裁剪、远端关联和未结格的并集，逐格比对实际状态。两对校园稿采用独立答案，两对非整格图分别仅改右下角或内部一个通道的一个像素，并关联远端。每对依次切换为局部和全审。[逐对原始计数](../evidence/p6/quality.json)

| 方式 | 样本格 | 重审格 | 漏检 | 错误沿用 | 错误确认 | 超出必要集合 | 未结问题 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 全审 | 82 | 82 | 0 | 0 | 0 | 42 | 4 |
| 局部重审 | 82 | 40 | 0 | 0 | 0 | 0 | 4 |

同一组 82 格重复比较。全审的额外格是策略成本。未声明同坐标、旧稿未完成、存在未结项或关联覆盖很大时，局部方式可能没有收益。测试验证程序状态，无法证明人的实际识读质量。

## P6.5　同类工具

以下三项仅查证公开文档。未知表示所查资料没有给出等价证据。

| 资料 | 联动与定位 | 确认依据 | 跨版重审 | 可核验记录 |
|---|---|---|---|---|
| [Mirador 项目页](https://exlibrisgroup.github.io/mirador/) | IIIF 多窗口、结构与视觉导航同步，使用 OpenSeadragon | 可查看和创建标注，双侧原图确认条件未知 | 确认沿用未知 | 可核对标注，逐站绘制证据未知 |
| [QuPath View tracker](https://qupath.readthedocs.io/en/latest/docs/advanced/view_tracker.html) | 多视图下每次记录一个查看器，双稿同步未知 | 可记录停留时间和缩放，人工确认机制未知 | 未知 | TSV、轨迹回放与停留热图 |
| [Ziflow 版本对比](https://help.ziflow.com/hc/en-us/articles/30725270836372-Compare-proof-versions) | 可锁定缩放、平移及翻页，可并排和叠看 | 可按权限标注和决策，原图块门槛未知 | 等尺寸静态图可调像素差异灵敏度，逐格确认继承规则未知 | 可查版本、标记与决策，逐块绘制证明未知 |

**实际运行**　[OpenSeadragon 双窗口脚本](../benchmarks/viewer.mjs) 在 1 GiB 档读取相同第二、三稿和三条轨迹各首轮的 30 个目标。脚本同步发出两窗平移、原尺寸定位请求，观察最高层目标块的 `tile-drawn` 事件并反算视口中心。6.1.1 版 [90/90 站](../evidence/p6/viewer.json) 双侧目标块已绘制，中心最大偏差 0 原图像素。此对照只验证共有操作，双窗由脚本联动，每站最多等待 2 秒，未比较速度、审批或跨版沿用。Mirador 未实际部署。

本项目的双稿画布共用原图坐标，门槛含当前稿次、绘制代次、双侧原图完整覆盖、并排模式和人工确认。可由事件、沿用链与导出快照复查。软件不能从画面已加载推断人已读懂内容。

## P6.6　逐屏复查

[24 张截图和离线报告](../evidence/p6/three/) · [逐张 UTC 时间、实际视口、DPR 和异常列表](../evidence/p6/three/screens.json) · [重启验证](../evidence/p6/three/browser.txt)

Chrome 只允许访问本次本地服务。已打开截图复看文字、选区、按钮和状态。并排页覆盖 [1366×768](../evidence/p6/three/split-1366.png)、[1440×900](../evidence/p6/three/split-1440.png)、[1920×1080](../evidence/p6/three/split-1920.png) 和 [125% 等效视口](../evidence/p6/three/split-1093.png)。最后一组用 Chrome DevTools 模拟 1093×614 CSS px、DPR 1.25，约合 1366×768 物理像素，未修改 Windows 系统缩放。四组均无页面横向溢出，左右目标中心偏差最大 0.0111 CSS px。矮视口中右侧复核栏可独立滚动，已滚到确认按钮并检查可用性。

| 复查对象 | 发现、处理与复测 |
|---|---|
| 图册和导入 | 延迟读取可见加载状态。空图册有创建入口，返回时可见最近项目。挂起上传后取消，损坏的 PNG [重试仍提示格式错误](../evidence/p6/three/failed.png)，清除后可导入正常首稿。 |
| 草稿和交接 | 原实现离开组件会丢未保存输入，问题说明还可能带入别格。改为同标签页按稿次、区域或校对格暂存，提交清除，存储不可用时提示。键盘切格、回退、[刷新恢复](../evidence/p6/three/draft-restored.png) 通过。未提交草稿不保证关闭标签页后保留。已提交的长中文问题、两处关联、[三稿沿用来源](../evidence/p6/three/carry-chain.png) 经重启保持一致。 |
| 原图证据 | 实操平移、滚轮、[叠看拖动](../evidence/p6/three/wipe.png)、折叠、轮廓、原尺寸与撤销。右侧原图[迟到](../evidence/p6/three/waiting.png)、切稿后立刻尝试确认、[缺块](../evidence/p6/three/missing.png)和叠看均阻止确认，重试恢复。故障注入产生 6 条 404，另有 6 个过期视口 409，核实响应正文并单列。无非预期错误或外站请求。 |
| 实验与输出 | [D 无数据](../evidence/p6/three/fallback.png) 时展示降级原因。取消回放记为[用户取消](../evidence/p6/three/lab-cancel.png)，重置后无旧结果。关闭服务再打开[离线 HTML](../evidence/p6/three/campus-handoff.html)，局部图片已嵌入，长中文和特殊字符[正常换行](../evidence/p6/three/print-note.png)，打印 PDF 生成成功。 |

## P6.7　复现

本次从冻结提交导出干净源码目录，加入本次验证脚本和测试，重新离线安装锁定依赖，使用独立数据库。Windows Python 3.10.2，前端构建包括 `tsc --noEmit`。21 项 pytest 全通过，FastAPI 遥测和 Starlette 测试客户端各有一条上游弃用警告。运行方式如下。首次安装需要本机缓存或下载依赖。浏览器默认使用本机 Chrome，可指定 `CHROME_PATH`、`PLAYWRIGHT_MODULE`、`PYTHON_EXE`。 [构建、静态检查、测试与复算输出](../evidence/p6/clean.txt)

```powershell
uv sync --locked --extra imaging-binary
npm.cmd --prefix frontend ci
npm.cmd --prefix frontend run build
npm.cmd install --prefix .verification --no-save playwright-core@1.61.1
.\.venv\Scripts\python.exe -m compileall -q backend scripts tests benchmarks
.\.venv\Scripts\python.exe -X utf8 -m pytest -q
.\.venv\Scripts\python.exe -X utf8 -m pytest -q -s tests/test_review_scope.py
$env:P6_SCREENS='1'
$env:P4_EVIDENCE_DIR='.verification/replay-three'
node scripts/verify_p4.mjs
.\.venv\Scripts\python.exe -X utf8 benchmarks/summarize.py
```

最后一条命令直接用仓库内原始数据复算。若要重新测量，按 [README](../README.md) 生成、验算大图，按 [P5 环境说明](./p5-experiment.md) 在 VM 准备同版应用、静态包和 Python 环境。从 Windows 保持本机 18000 到 VM 回环 8000 的 SSH 转发。用 `$env:P6_RESULTS='.verification/replay-p6'` 避免覆盖原证据。

1. VM 执行 `bash scripts/run_p5_scope.sh start 512M`，主机执行 `node benchmarks/run.mjs 512`。
2. VM 执行 `bash scripts/run_p5_scope.sh evidence`，记录 `du -sb data/p5-scope` 及对应内存控制组的 `memory.oom_control`，再执行 `bash scripts/run_p5_scope.sh stop`。
3. VM 改用 `start 1G`，主机执行 `node benchmarks/run.mjs 1024` 和 `node benchmarks/viewer.mjs`。采证并释放同一临时单元。运行脚本会创建独立测试图册，限额未生效会中止。
4. 主机执行 `python benchmarks/summarize.py --root .verification/replay-p6`。汇总前检查两次应用版本、输入、时间分组、轨迹坐标、就绪签名与每档报告。脚本要求完整轮次，未完成的运行分目录保存。

<a id="p610"></a>

## P6.10　Windows 系统缩放 125%

2026-12-17，应用 0.7.0，基于 `18adb57`。在 Windows 显示设置中只调整缩放。用 [Win32 采样脚本](../scripts/windows_display.py) 读取主屏有效 DPI、物理分辨率和显示器数量。三次均为单屏 2560×1600，横向。

| 北京时间 | Windows 缩放 | 有效 DPI | 记录 |
|---|---:|---:|---|
| 15:13:25 | 150% | 144×144 | [测试前](../evidence/windows-125/before.json) |
| 15:14:29 | 125% | 120×120 | [测试时](../evidence/windows-125/during.json) |
| 15:15:37 | 150% | 144×144 | [恢复后](../evidence/windows-125/after.json) |

Chrome 159.0.8154.58 使用独立配置、可见最大化窗口，关闭视口模拟。浏览器报告屏幕 2048×1280 CSS px，内容视口 2048×1146 CSS px，DPR 1.25。内容截图 2560×1433 px。逐张复查 [21 张截图](../evidence/windows-125/)，各页均无横向溢出，未见按钮遮挡或文字截断。[逐屏尺寸、时间和异常记录](../evidence/windows-125/screens.json)

- 导入、取消、失败重试、草稿恢复和关联框选通过。注入缺块时[确认被阻止](../evidence/windows-125/confirmation-blocked.png)，重试后恢复。日志中有 9 次注入缺块和 9 次过期视口响应，未见非预期错误。
- [双稿并排](../evidence/windows-125/split-native.png)图稿倍率为 100%。左右画布像素尺寸为 916×1160 和 915×1160，均在各自 CSS 尺寸乘 DPR 的 1 px 误差内。选段框中心到各自面板中心的距离分别约 0.000031 和 0.000043 CSS px，均低于 1 CSS px 上限。该指标衡量页面布局对齐。联动拖动、滚轮、[卷帘](../evidence/windows-125/wipe.png)和确认操作可用。
- 第三稿沿用两项，另有一项待回复。[重启服务与浏览器](../evidence/windows-125/handoff-restored.png)后，界面、JSON 和 HTML 与保存时一致。停服后打开独立 HTML，检查内嵌图、长批注、特殊字符与[打印版](../evidence/windows-125/print.png)，成功生成 PDF。[流程记录](../evidence/windows-125/browser.txt)

### 在 Windows 上复现

按 P6.7 安装依赖并构建前端。另开 PowerShell，在工程根目录记录基线，每次使用新目录。

```powershell
$env:P4_EVIDENCE_DIR = '.verification/native-125-' + (Get-Date -Format yyyyMMdd-HHmmss)
$env:P610_NATIVE = '1'
.\.venv\Scripts\python.exe scripts/windows_display.py before --dir $env:P4_EVIDENCE_DIR
```

记下原缩放值。在 Windows「设置 → 系统 → 屏幕」将主屏缩放改成 125%，保持分辨率和方向。等桌面布局稳定后运行下列命令。

```powershell
.\.venv\Scripts\python.exe scripts/windows_display.py during --dir $env:P4_EVIDENCE_DIR
if ($LASTEXITCODE -eq 0) { node scripts/verify_p4.mjs }
```

无论测试成功或失败，都先在显示设置恢复原缩放，再执行下列命令。采样脚本只读取设置，恢复值与基线不一致时会报错。核对生成的截图和 `screens.json`。

```powershell
.\.venv\Scripts\python.exe scripts/windows_display.py after --dir $env:P4_EVIDENCE_DIR
Remove-Item Env:P610_NATIVE, Env:P4_EVIDENCE_DIR
```
