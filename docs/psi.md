# openEuler 应用组压力反馈实测

## P6.8　启动与验证

2026-12-17，openEuler 24.03 LTS-SP3，2 vCPU，内核 `6.6.0-132.0.0.111.oe2403sp3.x86_64`。原有内核配置为 `CONFIG_PSI=y`、`CONFIG_PSI_DEFAULT_DISABLED=y`。切换前是 cgroup v1，系统和应用均缺可用内存 PSI。[切换前](../evidence/psi/before.txt) · [切换后](../evidence/psi/after.txt)

1. 在 VMware 创建运行中快照。内存状态文件在正常关机后完成写入，再建立独立的关机快照。核对两条快照记录和状态文件，当前恢复点选用关机快照。未执行回滚测试。
2. 核对默认内核与正在运行的内核相同，备份现有 BIOS GRUB 配置。用 `grubby` 只更新这一内核的 `systemd.unified_cgroup_hierarchy=1 psi=1`，保留原有参数和救援项。核对后重启。未更换内核或修改 SSH 配置。[Linux 启动参数](https://docs.kernel.org/admin-guide/kernel-parameters.html) · [systemd 255 启动选项](https://www.freedesktop.org/software/systemd/man/255/kernel-command-line.html)
3. 核验启动命令行、挂载类型 `cgroup2fs`、memory 控制器、系统 PSI、应用组 `memory.pressure`、有限的 `memory.max`、`memory.swap.max=0` 及接口反馈。零压力是有效读数。全局 PSI 只作环境检查，调度器只读本应用资源组。[内核 PSI 说明](https://docs.kernel.org/accounting/psi.html)
4. 如需撤销，本机这次增加的参数可通过 `sudo grubby --update-kernel="/boot/vmlinuz-$(uname -r)" --remove-args="systemd.unified_cgroup_hierarchy=1 psi=1"` 移除，复核启动项后重启。仅适用于上述内核仍在运行、这两个参数确由本次新增的情况。快照回滚会连同快照之后的 VM 数据一起回退，先另存需要保留的变更。

## P6.9　测量设计

使用 [P6 原实验](./experiments.md) 的 0.7.0 应用包，冻结源码 `e60d183`，本轮从 `cca47ce` 工作区扩展测量工具。应用源码未变，包 SHA-256 与上轮一致。客户端在 Windows 通过 SSH 转发运行，应用和导入进程在 VM 内。分别用 512 MiB 和 1 GiB 的应用组硬上限，禁用组内交换，保留系统页缓存，关闭浏览器 HTTP 缓存。

- 常规实验从新建图册至导出，独立核对三稿文件与像素摘要、变化格和变化像素。各档 A 原生按需、B 固定预取、C 配对调度、D 压力反馈都走巡视、快跳、往返。每组 5 轮 × 30 站，首轮和后四轮分报。每组后另取快照，校验 JSON 与 HTML 内容摘要。
- 压力对照复用同档三稿，另起同硬上限的专用临时单元，仅重跑快跳，四策略仍各 5 轮 × 30 站。另设 `MemoryHigh=192M`，同组非特权进程循环触碰最多 176 MiB 私有匿名页，分块检查 320 MiB 安全阈值，最长 180 秒。组外进程按约 0.5 秒间隔观察，应用内部最短采样间隔 1 秒。达到二级才开始回放。该阈值用于触发真实回收等待，压力单元的内存包含负载进程。[memory.high 机制](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files)
- 检查是否由 PSI 独立触发。硬上限使用率始终低于 85% 时，只有 `some avg10` 达到 5% 才会升级。一级停止 D 的邻块预取，二级将 D 的缓存上限从 16 MiB 降到 4 MiB。用专属会话先填充超过 4 MiB，再量实际保留字节。另开新会话发出双侧各一块可见加一块邻块的请求，核对读取数。卸载压力后，内存占比不高于 70%、PSI 不高于 1% 且满足冷却时间才逐级恢复。所有策略共享压力状态读数，只有 D 据此调整预算。
- 计时取就绪站两侧的较大值。快跳前 29 站超过 55 ms 归入被取代，末站最多等 2 秒。P95 与就绪分母一起解释。跨组比对就绪签名，检查发生过的失败、超时、主动取消和过期，不以低延迟掩盖被取代的样本。

### 压力边界与失败记录

第一次 512 MiB 采用[连续负载](../evidence/psi/overload-512/worker.py.txt)，每次完整触碰 176 MiB，间隔 0.12 s。在该 VM 上，内存回收使每次分配本身耗时很长。应用组 `some avg10` 最高 96.87%，[回放前报告请求超过 90 s](../evidence/psi/overload-512/manifest.json)。未得到完整浏览器轨迹，这一轮单列，不混入快跳分母。组内未发生 OOM，监测到 [0 → 1 → 2 → 1 → 0](../evidence/psi/overload-512/trace.json)，读取数恢复。持续极端压力下报告响应时间仍无法保证，调低图块预算不能消除同组其他进程导致的等待。

正式压力对照统一使用[脉冲负载](../benchmarks/pressure_worker.py)。每轮从开始到下一次检查的目标时间上限为 0.28 s，每 2 MiB 检查一次，释放后休息 0.85 s。单次内核等待可能使实际脉冲长于目标值。两档都重新起服务并从压力级别 0 开始。没有放宽超时时间、缩短回放或移除慢站。

### 复算与重测

从仓库根目录直接复算随附证据，无需 VM。

```sh
python benchmarks/summarize.py --root evidence/psi --psi
```

实际重测沿用 [P6 环境准备](./experiments.md#p67复现)。VM 和主机都需要本次的 `benchmarks`，VM 使用有权限启动临时单元的普通账号。主机设置 `P6_RESULTS` 为新的结果目录，保持回环 SSH 转发。主机在同一提交中完成各档，使用同一组 PNG。默认结果目录为 `evidence/psi`。

1. VM 运行 `bash scripts/run_p5_scope.sh start 512M`，主机运行 `node benchmarks/run.mjs 512 --psi`，待结束后 VM 依次执行 `bash scripts/run_p5_scope.sh evidence`、`bash scripts/run_p5_scope.sh stop`。换成 `1G` 和 `1024` 重复。保留同一个 VM 数据目录供压力重放。
2. VM 运行 `bash benchmarks/pressure_scope.sh 512M`。读取主机常规结果 `512/manifest.json` 中的 `album` 值，作为下条命令的图册参数。在单元之外、同一项目目录执行 `.venv/bin/python benchmarks/observe_pressure.py 512 图册参数`。保持此窗口运行，另一个 SSH 窗口执行 `control=$(cat psi-control)`。
3. 当 `$control/ready` 文件出现后，主机立即运行 `node benchmarks/run.mjs 512 --pressure`，成功或异常退出后都在 VM 执行 `touch "$control/stop"`。监测脚本会等到反馈恢复或超时。将 `$control/trace.json` 复制到主机结果目录的 `pressure/512/trace.json`。核对 `memory.events` 和 `memory.pressure`，再按第一步采证并停止服务。压力负载最长 180 秒，单元最长 30 分钟。
4. 对 1 GiB 重复压力步骤，切换为 `1G` 和 `1024`，使用对应图册和目录。复算时将 `--root` 替换为新的结果目录。若某轮中断，先保留该轮文件并另起单元。

## 实测结果

[常规 512 MiB](../evidence/psi/512/) · [常规 1 GiB](../evidence/psi/1024/) · [压力 512 MiB](../evidence/psi/pressure/512/) · [压力 1 GiB](../evidence/psi/pressure/1024/) · [64 行冷暖汇总](../evidence/psi/summary.csv)

| 常规硬上限 | 三稿上传至可用，秒 | 组峰值 | 就绪 / 停靠 | 被取代 | A–D 回放总秒数 |
|---|---|---:|---:|---:|---:|
| 512 MiB | 5.92 / 5.14 / 5.45 | 288.15 MiB | 1,800 / 1,800 | 0 | 195.27 |
| 1 GiB | 4.88 / 5.09 / 5.12 | 246.48 MiB | 1,798 / 1,800 | 2 | 194.52 |

常规档 2 次被取代都来自 1 GiB 的 B 组快跳。D 组三条轨迹合计 900/900 站就绪，常规采样均在 0 级。512 MiB 暖快跳的 D 组 P95 为 31.3 ms，高于 C 的 29.2 ms。1 GiB 分别为 31.3 和 36.2 ms。两档硬上限都高于峰值，不能推断增大上限本身可以缩短等待。

| 脉冲压力 | A 就绪 | B 就绪 | C 就绪 | D 就绪 | C / D 暖轮就绪 P95，ms | C / D 无效读取，B |
|---|---:|---:|---:|---:|---:|---:|
| 512 MiB | 99 | 98 | 104 | 108 | 35.5 / 31.4 | 180,870 / 57,635 |
| 1 GiB | 97 | 101 | 108 | 106 | 42.5 / 50.3 | 100,561 / 88,359 |

每格就绪分母为 150。压力下 D 组两个限额的文件接口总读取各为 1,955,894 B，C 组各为 3,166,366 B。D 在两个限额下都减少了读取字节，1 GiB 下却比 C 少就绪 2 站，暖轮 P95 也更高。1 GiB 的 C 组冷轮有长尾，P95 240.1 ms，末站等待上限为 2 秒。实验按固定顺序回放，压力脉冲与单站请求的相位不固定。避免将单轮波动解读为确定的速度排名。

两档脉冲压力的 PSI 峰值分别为 36.81% 和 34.72%，组内峰值 199.29 MiB 和 198.73 MiB，均低于 85% 硬上限。两次都观测到 0 → 1 → 2 → 1 → 0，独立探针的读取数为 4 → 2 → 4，进入二级时缓存从 5,750,726 B 降至 4,190,232 B。清除探针会话后才进行浏览器回放。[512 采样](../evidence/psi/pressure/512/trace.json) · [1024 采样](../evidence/psi/pressure/1024/trace.json)

**验收范围**　两档常规全轨迹和脉冲快跳 4,800 站中 4,419 就绪、381 被取代，停靠超时、加载失败、主动取消和 OOM 击杀均为 0。62 个坐标的就绪签名一致，同图册跨模式、跨压力阶段的归一化 HTML 和 JSON 摘要一致。持续极端压力下的 90 秒报告请求超时另列，未计作成功回放。最后一次[单元释放与系统状态](../evidence/psi/finished.txt)确认测试组移除、SSH 仍在线、系统保留 cgroup v2。
