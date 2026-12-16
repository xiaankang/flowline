# Flowline 技术架构

核心组件图对应 **v1.2.2**，本文补充 **v1.3.0** 的运维变化和 **v1.7.0** 的私人文档保存与恢复流程。Flowline 是可自托管的单体 Web 应用：浏览器负责绘图、排版和导入导出；一个 Node.js 进程负责认证、私人作品、协作与模型请求；SQLite 保存业务数据。当前架构适合单实例部署，不包含多副本高可用。

![Flowline 技术架构](architecture/flowline-architecture.svg)

[交互版 HTML](architecture/flowline-architecture.html) · [可编辑图源 JSON](architecture/flowline-architecture.json) · [用户使用手册](USER_GUIDE.md)

GitHub 中 HTML 链接展示源码；下载 HTML 后可直接用浏览器打开，支持浅色/深色、缩放、搜索、查看组件代码来源及图片导出。图中的箭头表示请求或数据依赖，响应沿原请求返回；同一 Node.js 边界中的方框是内部模块，不是独立服务。

## v1.3.0 运维补充

核心运行架构仍是浏览器、单实例 Node.js、SQLite 与外部模型服务。新增请求编号和有界进程内诊断统计，不引入日志平台；备份以 SQLite 在线快照、模型密钥和清单组成，恢复写入新目录。交付侧新增 Chromium/Firefox/WebKit 回归，以及 amd64/arm64 安装包的安装、升级和读回门禁。

附图保留 v1.2.2 的核心组件视图；运维操作见[安装升级](INSTALLATION.md)、[备份恢复](BACKUP.md)、[故障定位](DIAGNOSTICS.md)。

## 1. 运行组成

| 层 | 实现与职责 | 主要代码 |
| --- | --- | --- |
| 浏览器界面 | 原生 JavaScript、HTML、CSS；作品工作台、账号设置、模板与 AI 面板 | [app.js](../dist/app.js)、[dashboard-ui.js](../dist/dashboard-ui.js)、[account-ui.js](../dist/account-ui.js) |
| 画布与文档模型 | SVG 绘制、选择/连线/缩放、流程图与脑图结构、撤销、导入导出 | [canvas.js](../dist/canvas.js)、[model.js](../dist/model.js)、[outline-model.js](../dist/outline-model.js)、[diagram-interop.js](../dist/diagram-interop.js) |
| 自动排版 | ELK 在浏览器 Web Worker 中计算，预览确认后应用；不请求模型 | [advanced-tools.js](../dist/advanced-tools.js)、[layout-worker.js](../dist/layout-worker.js)、[graph-layout.js](../dist/graph-layout.js) |
| 私人空间与恢复草稿 | 同源 HTTP 保存；修订号冲突检查；未同步内容保存在账号隔离的 IndexedDB，不能替代服务器备份 | [cloud-workspace.js](../dist/cloud-workspace.js)、[cloud-draft-store.js](../dist/cloud-draft-store.js) |
| HTTP 应用 | Node.js 24+，`node:http` 提供静态资源及 `/api/*`，统一会话身份与来源检查 | [server.mjs](../server.mjs)、[auth.mjs](../server/auth.mjs) |
| 私人作品与作品集 | 按账号存储作品、模板、版本和回收站；作品集与文档内容分离 | [workspace.mjs](../server/workspace.mjs)、[library.mjs](../server/library.mjs) |
| 协作模块 | Yjs 文档增量、房间成员权限、版本恢复与个人撤销保护 | [collab-client.js](../dist/collab-client.js)、[collab-model.js](../dist/collab-model.js)、[collab-api.js](../worker/collab-api.js) |
| AI 代理 | 服务端读取个人配置、调用 Chat Completions 兼容模型，校验请求及返回结构 | [ai-api.js](../worker/ai-api.js)、[model-settings.mjs](../server/model-settings.mjs)、[model-transport.mjs](../server/model-transport.mjs) |
| 数据与迁移 | `node:sqlite`、WAL、事务、迁移校验；启动应用未执行的 SQL 迁移 | [sqlite.mjs](../server/sqlite.mjs)、[drizzle/](../drizzle/) |

`dist/` 是本项目直接维护的前端源码目录，不能当成可删除的临时构建目录。`worker/` 中的业务处理函数由本地 Node.js 服务复用；历史 Worker 适配器不表示当前 Docker 部署依赖云端 Worker。浏览器 `layout-worker.js` 则是实际运行的 Web Worker，两者用途不同。

## 2. 三条关键数据路径

### 私人文档：编辑 → 自动保存 → 再次读取

1. 画布修改文档模型，保存客户端收集变更并保留恢复草稿。
2. 客户端请求 `/api/workspace`，携带会话 Cookie、账号标识和 `expectedRevision`。支持增量保存时使用 `PATCH`，兼容路径使用 `PUT`。
3. 服务端验证账号及修订号，在 SQLite 事务内更新文档、工作区状态及适用的版本记录。
4. 客户端收到成功响应后更新已确认版本；发生冲突、断网或账号变化时保留未确认内容并提示处理，不能把“已发出请求”视为“已保存”。
5. 首次进入工作台可复用账号刚读到的无冲突、无待保存修改的空间快照，仍读取作品集与协作邀请。重获焦点、回到工作台或手动刷新时重新核对。
6. [单图冲突另存](../dist/conflict-copy.js)以原始草稿基线识别改动，预览绑定当次服务端修订号。另存前将副本编号与时间写入本标签页的恢复记录。丢失响应时先读回并比对同编号副本，确认前保留草稿。
7. [备份选择](../dist/backup-selection.js)独立校验源文件与目标空间，按选中内容估算 UTF-8 字节数和数量。确认时再次校验合并后的工作区，按既有版本检查保存。
8. 工作台的恢复清单只记录目标副本编号。确认保存或重新读取核实后才展示已恢复的批次。名称和预览从当前账号、当前工作区读取。关闭入口不改动工作区。

#### 私人图的小幅修改

客户端根据 `GET /api/workspace` 返回的 `capabilities` 选择保存方式。所有写入都携带 `expectedRevision` 并核对会话和账号。协作房间沿用原有协议。

| 条件 | 请求 |
| --- | --- |
| 不支持 `incremental` | `PUT` 完整工作区 |
| 支持 `incremental` | `PATCH` 提交修改的完整作品、顺序或模板等变化 |
| 同时支持 `documentDelta` 且符合下述条件 | `PATCH` 提交 `changes.documentDelta`，可附 `changes.currentId` |

仅一份已有作品变化，图类型、格式版本、节点与连线编号及顺序不变，且作品列表和模板未变时，才考虑发送局部修改。客户端要求作品的 UTF-8 JSON 至少为 8 KiB，差异内容不超过完整作品的一半。差异包括 `id`、`name`、`updatedAt` 和 `nodes`、`edges` 两组完整的变更条目。服务端从当前账号的原件按编号原位替换，校验还原的作品、容量与历史记录，在同一事务中写入。仅当服务端明确返回 `400 invalid_request` 才尝试按旧格式保存。

若上传结果未知且本机改动未变，客户端可用原修订号和 `X-Flowline-Retry-Delta: 1` 重试。服务端只在当前修订号恰好增加一次、同一账号的请求摘要和修订号均匹配时直接确认，不重复写入历史。摘要是请求体解析后再序列化的 SHA-256，提交后才缓存，最多保留 256 个账号的最近一次记录。进程重启、记录淘汰或并发写入导致无法确认时，按原有版本冲突流程重新读回核对。超时不会触发盲目整图覆盖。

### 协作：Yjs 增量 → HTTP 轮询 → SQLite

1. 私人作品创建独立协作副本，房间权限由所有者管理；私人原图和协作图不是自动双向镜像。
2. 浏览器协作客户端维护内存中的 Yjs 文档、待确认更新及个人撤销栈。
3. 客户端以 `POST /api/collab/rooms/:id/sync` 发送状态向量与可选增量，接收差异更新、成员状态及修订号。默认轮询间隔约 **1 秒**，在线状态约 **3 秒**更新；待同步修改可加快后续轮询，错误时按退避规则重试。
4. 服务端校验房间、账号、角色和版本代次，合并合法变更后事务持久化 Yjs 状态与相关记录。
5. 权限降级、版本恢复或撤销遇到同伴后续变更时，客户端/服务端会拒绝或保护冲突修改。未同步内容可另存或导出。

这里使用 **Yjs + HTTP 轮询**，没有 WebSocket、Redis 或消息队列。轮询间隔是实现默认值，不是同步延迟保证；网络、负载和重试会影响实际体验。

### AI：用户内容 → 服务端代理 → 模型 → 预览采纳

1. 用户在“我的模型”保存个人 Base URL、模型名和 API Key；也可由部署者提供可选的实例默认配置。
2. `/api/ai` 验证会话、来源、账号与持久化限流，按当前用户解析配置。个人配置不会成为其他用户的默认模型。
3. 服务端调用兼容 `/chat/completions` 的服务，校验输出结构及大小后返回浏览器。个人模型的传输层限制目标地址和重定向；内网模型须显式配置允许地址。
4. 浏览器展示生成结果或修改建议，用户预览并采纳，再进入相应私人空间或协作保存流程。

模型服务能收到本次生成所需的描述、大纲或相关图内容。API Key 保存在服务器，不在设置读取接口中回显；它不代表端到端加密，拥有服务器数据及配套密钥权限的部署者仍须承担数据保护责任。数据处理范围见[隐私说明](../PRIVACY.md)。

## 3. 持久化与认证边界

- **SQLite 是权威业务存储**：账号/会话、私人文档、作品集、模板、回收站、历史、协作房间/成员/状态及限流记录。
- **个人 API Key**：以 AES-256-GCM 加密存于数据库，关联用户身份；配套 `model-config-key` 位于数据目录。两者必须成对备份、恢复。
- **密码与会话**：密码使用 scrypt 摘要；会话令牌通过 HttpOnly、SameSite Cookie 发送，HTTPS 场景启用 Secure。会话身份由服务端确认，客户端账号头仅用于防止误写其他账号。
- **浏览器缓存**：IndexedDB / sessionStorage 用于恢复未保存内容；本地偏好、剪贴板辅助数据等不是服务器备份。清理浏览器数据可能移除本地恢复材料。
- **迁移**：启动时校验已执行迁移的摘要，并在事务内应用新增迁移。回退旧代码需要对应版本的数据库与密钥，不应直接让旧服务读取已迁移数据库。

## 4. 部署与交付

默认 [compose.yaml](../compose.yaml) 只运行一个 `app` 服务，主机端口绑定 `127.0.0.1:4173`；Node.js 在容器内监听 4173，命名卷挂载到 `/app/data`。数据库路径为 `/app/data/flowline.sqlite`。数据库与密钥都位于该持久卷，正常重建容器不会清空它。

公网访问需要部署者另外配置 HTTPS 反向代理、正确的 `FLOWLINE_PUBLIC_ORIGIN`、连接/速率控制、监控与外部备份。反向代理不包含在默认 Compose 中，也未在图中画成已经部署的服务。不要用 `docker compose down -v` 清理有真实数据的实例。

GitHub [CI](../.github/workflows/ci.yml) 使用 Node.js 24 检查语法、运行自动测试及构建，再以隔离 Docker 实例验证初始化、账号隔离、作品/作品集和重启后持久化。符合发布提交规则的版本在测试通过后生成 GitHub Release。CI 不配置模型密钥，不验证真实模型效果；浏览器验收范围见 [QA.md](../QA.md)。

## 5. 当前边界与演进方向

- 单实例 SQLite 尚无多副本、跨区域容灾或并发容量 SLA；扩展前需要负载数据和可靠性目标。
- 协作采用轮询；若大规模协作成为实际需求，再评估推送传输和共享状态方案。
- 健康检查存在，但备份演练、告警、审计与持续性能基准仍需由部署和运维流程补齐。
- 邮箱当前是登录标识，邮件验证、邮件找回密码、SSO/MFA 未实现。
- 图只描述当前代码，不把未来功能画成已经存在的组件。

## 6. 架构图的维护

图源绑定 [v1.2.2 的源码提交](https://github.com/xiaankang/flowline/tree/beb96abef2423540ef8e81c2d61d098b55406ffd)，交互版组件上的“来源”可定位对应代码。后续修改架构时，应先更新图源中的组件、关系、代码引用与基准 revision，再重新校验和导出 HTML/SVG，避免图与实现漂移。

本图使用 [Archify](https://github.com/tt-a1i/archify) 生成。发布文件为可编辑 JSON、独立 HTML 和可在 GitHub 展示的 SVG；本地校验记录与测试截图不属于运行依赖。
