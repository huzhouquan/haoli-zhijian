# P2 图册、导入与单稿校对接口

服务默认绑定回环地址。正文使用 JSON，图稿由独立的原始字节上传请求发送。请求失败以 HTTP 状态和 `detail` 返回，导入处理结果由作业接口提供。

## 数据和坐标

- 图册由 `albums` 保存。P2 每册开放一份不可变第一稿，后续扩展用 `revisions.number` 标识序号。提交成功前，图块目录和作业不可通过稿次 API 浏览。
- 左上角为原图坐标原点。区域 `{x0,y0,x1,y1}` 使用整数像素、左闭右开区间。`tiles` 的坐标采用该层像素，最大层即原图。层尺寸为 `ceil(原尺寸 / 2^(最大层-当前层))`，列、行从零开始。图块 512×512、重叠为 0，末格尺寸保留实际边界。浏览器把全图预览用于导航，不把预览作为确认依据。
- 原图图块摘要为 SHA-256，输入为解码后自左至右、自上而下的无填充 RGB8 字节。稿次像素摘要 `sha256-rgb8-tile-v1` 先纳入两个大端 32 位整数表示的图像宽高，然后按行优先顺序纳入每块的四个大端整数 `x,y,width,height` 和 32 字节原始摘要。源文件 SHA-256 独立保存。预览层无像素摘要。
- `regions`、`annotations`、`review_events` 和 `locations` 分别保存框选、当前批注、仅追加的确认与撤销事件，以及当前图册的最后位置。`region_links` 与 `rules` 建立持久化结构，P2 固定规则 1，关联区域操作留到 P4。
- 每个区域按与原图图块的交集切为分段。仅当所有分段都有当前有效确认，区域才返回 `confirmed`。重复提交同一个分段的相同操作不会再追加事件。客户端从当前画布帧检查原尺寸、可见范围和实际绘出的原图图块，服务端重查分段归属、范围、层级和图块是否存在。P2 服务端依赖同源浏览器提交的视口数据，P3 再扩展跨稿及绘制证据校验。

## 操作顺序

| 方法和路径 | 请求 | 结果 |
|---|---|---|
| `GET /api/albums` | — | 图册、第一稿、最近作业、位置和待校区域数 |
| `POST /api/albums` | `{name}` | 新建空图册 |
| `GET /api/albums/{id}` | — | 打开图册 |
| `PATCH /api/albums/{id}` | `{name}` | 重命名 |
| `POST /api/albums/{id}/imports` | `{filename,size}` | 生成等待上传的作业。图册已有稿次或活动作业时返回 409 |
| `PUT /api/imports/{id}/content` | PNG 字节流，可带 `Content-Length` | 按声明大小接收，完成后返回 202 并进入后台队列 |
| `GET /api/imports/{id}` | — | 状态、阶段、进度、失败原因、可否重试和成功时的资源指标 |
| `POST /api/imports/{id}/cancel` | — | 取消作业。正在上传或切图时先进入 `cancelling` |
| `POST /api/imports/{id}/retry` | — | 从完整暂存原稿重试。上传中断且无完整稿时须重新选取文件 |
| `GET /api/revisions/{id}/preview.png` | — | 导航用 PNG 预览 |
| `GET /api/revisions/{id}/tiles/{level}/{col}/{row}.png` | — | 图块。响应头 `X-Haoli-Layer` 标记预览或原图，原图附 `X-Haoli-Pixel-SHA256` |
| `GET /api/revisions/{id}/regions` | — | 区域、批注和分段状态 |
| `POST /api/revisions/{id}/regions` | `{x0,y0,x1,y1}` | 创建或返回同坐标的区域 |
| `PUT /api/regions/{id}/annotation` | `{body}` | 保存批注 |
| `POST /api/regions/{id}/events` | `{action,col,row}`。确认还需要 `{view,zoom,level}` | 事务中记录有效确认或撤销 |
| `PUT /api/albums/{id}/location` | `{revision_id,region_id,x,y,zoom}` | 保存位置，缩放单位为 CSS 像素／原图像素 |

## 本地存储与恢复

默认数据目录为 `data/app`，可以通过 `HAOLI_DATA_DIR` 指定独立目录。每个数据目录只启动一个 Uvicorn 工作进程。数据库使用 SQLite WAL，启动按 `user_version` 执行事务迁移。原稿只从暂存区发布到不可变稿次目录，应用无修改原稿入口。导入目录及原稿位于同一支持硬链接的文件系统，准备完整后通过同卷重命名发布。

上传阶段检查字节数、文件大小和磁盘余量，后台再次校验 PNG 签名、数据块 CRC、结束块、RGB8、真实尺寸和解码结果。文件上限为 1 GiB，图像宽高均为 1–16,384 像素。取消会清理该作业的临时文件。异常退出后，重启只清理对应作业的未完成输出，完整暂存原稿保留作重试，半份上传需重新选择，已排队作业继续处理。

单个图像子进程使用两个 libvips 工作线程和 32 MiB 缓存上限，导入逐阶段报告。作业指标包含客户端脚本测得的总耗时、子进程时间和峰值 RSS、暂存目录约每 150 ms 采样的峰值文件字节和最终文件字节。该采样可能漏掉更短的暂存峰值，文件字节为逻辑大小。
