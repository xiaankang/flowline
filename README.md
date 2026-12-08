<div align="center">

<img src="dist/favicon.svg" width="72" height="72" alt="Flowline 标志" />

# Flowline 流线

**把流程画清楚，让想法连起来。**

可自托管的流程图与思维导图工作台<br />
AI 辅助绘图 · 多人协作 · 自备模型 · Docker 部署

[![CI](https://github.com/xiaankang/flowline/actions/workflows/ci.yml/badge.svg)](https://github.com/xiaankang/flowline/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-5B61D6?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-24%2B-43853D?style=flat-square)](#development)
[![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square)](#quick-start)

[案例预览](#examples) · [功能亮点](#features) · [快速开始](#quick-start) · [配置 AI](#ai) · [数据与协作](#collaboration) · [参与共建](#contributing)

</div>

---

Flowline 是一款可自托管的绘图工具：用流程图理清步骤，用思维导图展开想法，也能把文字或大纲交给 AI 生成初稿，再逐个修改图形、文字和连线。

从业务流程、项目规划，到小说大纲、人物关系，都可以放进同一张画布。支持本地 Docker 部署、独立账号与多人协作，每位用户都能接入自己的模型服务。

<a id="examples"></a>

## 三个案例，打开就能改

以下是 **Flowline 1.12.1 在本地 Docker 中的实际界面截图**。案例均使用专门编写的演示内容，附有可导入的 JSON；点击图片可查看大图。

### 01 · 产品发布：把判断和回路画清楚

从收集需求到灰度发布、观察指标与复盘；用判断节点标出“通过”和“待完善”，用回路线说明修改后从哪里继续。右侧面板可直接调整所选图形的文字与样式。

[![产品发布流程实际截图，展示判断分支、修改回路、便签与图形属性面板](docs/images/product-release.jpg)](docs/images/product-release.jpg)

[获取这个案例 →](docs/examples/product-release.json)

### 02 · 小说大纲：一边写大纲，一边看全局

以原创演示故事《雾港来信》为例，把世界悬念、人物选择和三卷推进分成三条主线。左侧编辑大纲，右侧查看脑图；选中主题可同步定位，写长后还能折叠分支、搜索情节。

[![小说大纲实际截图，展示文字大纲、三条脑图分支与同步选中的主题](docs/images/story-outline.jpg)](docs/images/story-outline.jpg)

[获取这个案例 →](docs/examples/story-outline.json)

### 03 · 人物关系：把立场、秘密和伏笔连起来

谁在帮助主角，谁在阻拦，谁掌握尚未公开的过去？用颜色区分关系，用双向箭头表达互动，用虚线标出隐藏关联。关系文字和连接方式都可以继续修改。

[![人物关系图实际截图，展示五位角色、关键来信以及曲线、双向箭头和虚线关联](docs/images/character-map.jpg)](docs/images/character-map.jpg)

[获取这个案例 →](docs/examples/character-map.json)

**试用方法**：打开案例文件页，点击右上角 **Download raw file** 下载 JSON，再在 Flowline 顶部选择 **导入**。导入会新建文件，原有文件保留。更多说明见[案例目录](docs/examples/README.md)。

> **不配置 AI 也能用。** 上述案例可直接导入、编辑；手工绘图、模板、保存与协作可独立使用。AI 功能需要你自己的模型服务，项目不提供 API Key 或模型额度。

<a id="features"></a>

## 功能亮点

| | 你可以做什么 |
| :--- | :--- |
| **绘图与整理** | 流程图、思维导图、30 种图形、丰富的连线和箭头；从 14 个内置模板、个人模板或空白画布开始。 |
| **排版与组织** | 自动排版先预览再应用；分组、容器归属与位置锁定，让复杂图形更容易整理。 |
| **AI 辅助创作** | 描述或大纲生成图形、扩展主题、按要求改图、检查遗漏；建议可逐条勾选，预览变化后采纳，继续编辑或撤销。 |
| **多人协作** | 独立的协作副本，支持编辑与只读权限；增量同步、个人撤销，遇到冲突会保护同伴后续修改。 |
| **保存与找回** | 自动保存、冲突提示、版本预览与恢复、30 天回收站；私人文件与协作图各有历史和恢复入口。 |
| **大纲与长图** | 大纲和脑图双向编辑、分支折叠、图内搜索定位；适合持续扩展的章节、知识树与项目计划。 |
| **自己的工作台** | Docker 自托管、独立登录、账号私有空间；每人配置自己的模型，导出 SVG、PNG 或 JSON。 |
| **文件互通** | 导入 / 导出 draw.io，导入 Markdown / TXT 大纲；Flowline 导出的可编辑 PNG 可重新导入继续修改。 |

### 按自己的节奏开始

- **已经有内容**：导入 JSON / draw.io，或把 Markdown / TXT 大纲变成脑图。
- **只有一个想法**：从模板或空白画布开始，也可以用描述让 AI 生成初稿。
- **需要继续打磨**：改字、拖拽、调整连线，或让 AI 扩展主题、检查遗漏；每条建议先预览，再决定是否采纳。

<a id="quick-start"></a>

## 快速开始

需要 **Git、Docker Desktop / Docker Engine，以及 Docker Compose v2.24+**。

```bash
git clone https://github.com/xiaankang/flowline.git
cd flowline
docker compose up -d --build
```

打开 **[http://localhost:4173](http://localhost:4173)**，即可在浏览器工作台绘图。首次构建需要下载依赖；可用 `docker compose ps` 查看服务状态。

### 创建自己的账号空间

1. 打开 [登录页面](http://localhost:4173/auth)。首次安装会显示管理员初始化入口。
2. 在终端读取本机初始化口令：

   ```bash
   docker compose exec app cat /app/data/setup-token
   ```

3. 将口令填入页面，设置邮箱、称呼和至少 **12 字符**的密码，完成管理员创建。
4. 朋友注册后默认待审批，管理员可在 **账号与空间 → 好友访问管理**中核实并批准。

没有默认账号或默认密码。邮箱目前用作登录标识，不提供邮件验证或邮件找回；批准朋友前，请通过已有联系方式核实身份。

> **访问说明**：默认端口仅绑定 `127.0.0.1`，其他电脑不能直接访问；把 `localhost` 链接发给朋友也无法连接你的实例。对外提供服务前，请配置 HTTPS 反向代理与正确的公开地址，详见[安全与部署边界](SECURITY.md#部署边界)。

<details>
<summary><strong>更换本地端口</strong></summary>

```bash
FLOWLINE_PORT=4188 docker compose up -d
```

随后访问 `http://localhost:4188`。若设置了自定义 `FLOWLINE_PUBLIC_ORIGIN`，请同步修改。请始终使用配置中的同一地址：`localhost` 与 `127.0.0.1` 是不同的浏览器来源。

</details>

<a id="ai"></a>

## 接入你自己的 AI

**每位用户独立配置，无需修改代码，也无需向项目作者申请服务。** 没有配置时，AI 面板会给出前往设置的入口；配置后返回，原先输入的描述、大纲和图类型会保留。

### 三步配置

1. 登录后进入 **账号与空间 → 我的模型**，或点击 AI 面板里的 **配置我的模型**。
2. 填写服务商提供的兼容 **Chat Completions** 的 Base URL、API Key 和准确的模型名称。
3. 点击 **测试连接**，成功后保存，回到画布开始生成。

| 配置项 | 填写说明 |
| :--- | :--- |
| Base URL | 通常以 `/v1` 结尾，例如 `https://your-provider.example/v1`；不要附加 `/chat/completions`。 |
| API Key | 使用你有权调用的模型服务密钥。保存后不回显，留空可保留同一地址的已存密钥。 |
| 模型名称 | 填写服务商实际支持的模型标识；更换接口地址时需要重新输入密钥。 |

可以从这样的描述开始：

```text
生成一个小说创作流程图：
确定题材 → 设定人物与世界观 → 编写分卷大纲 → 撰写章节 → 检查剧情逻辑。
如果逻辑不通，返回修改大纲；如果通过，进入发布与收集反馈。
```

AI 返回的是可继续编辑的图结构。检查建议支持**逐条选择 → 预览差异 → 应用 → 撤销**，由你决定最终保留哪些改动。

调用时，输入与相关图结构会发送到所配置的模型服务。测试连接会发起最小模型请求，可能计费，并与绘图共用限额；个人模型出错时不会偷偷改用实例默认模型。详见[数据处理说明](PRIVACY.md)。

<details>
<summary><strong>部署者：设置共享默认模型或接入可信内网模型</strong></summary>

共享默认模型是可选项。复制 `.env.example` 为已被 Git 忽略的 `.env.local`，填写你自己的服务信息：

```dotenv
FLOWLINE_LLM_BASE_URL=https://your-provider.example/v1
FLOWLINE_LLM_API_KEY=your-server-only-key
FLOWLINE_LLM_MODEL=your-model-name
```

然后重新创建服务，使配置生效：

```bash
docker compose up -d --force-recreate
```

个人模型默认仅允许公网 HTTPS 地址。接入可信的本地或内网服务，需要由部署者显式允许其**协议、主机和端口**，多个 origin 用逗号分隔，不含路径：

```dotenv
FLOWLINE_LLM_ALLOWED_ORIGINS=http://host.docker.internal:11434
```

该配置仅放行列出的 origin，不是通配符。容器中的 `localhost` 指容器本身；Docker Desktop 访问宿主机通常使用 `host.docker.internal`。兼容接口、模型名称和服务端口仍需按实际服务配置。

</details>

<details>
<summary><strong>AI 调用限额</strong></summary>

| 限制 | 默认值 |
| :--- | :--- |
| 每位用户 | 6 次 / 滚动分钟，40 次 / UTC 日 |
| 整个实例 | 300 次 / UTC 日 |
| 同时进行的任务 | 每人 1 个，整个实例 4 个 |
| 单次 AI 输入 / 输出上限 | 6000 字输入；60 个节点、120 条连线 |

日额度于北京时间 **08:00** 重置。已开始但失败或取消的任务也计次；重启容器不会清除额度，额度数据库故障时拒绝调用。

</details>

<a id="collaboration"></a>

## 文件、协作与恢复

### 文件保存在哪里？

| 空间 | 保存位置 | 可见范围 |
| :--- | :--- | :--- |
| **浏览器工作台** | 当前浏览器 | 当前浏览器中的本地文件，不自动迁移到账号。 |
| **私有云空间** | 你部署的服务端 Docker 数据卷 | 当前登录账号；这里的“云”不代表项目作者提供的托管服务。 |
| **协作文件** | 你部署的服务端 Docker 数据卷 | 被房主邀请的成员，按编辑或只读权限访问。 |

获得实例访问资格，不代表能查看其他人的私人文件。管理员能管理成员资格，应用接口同样不会向管理员开放别人的私人空间。

### 和朋友一起编辑

打开私人图，创建**独立协作副本**，再邀请成员。协作中的修改不会自动改写私人原图。

- **一起编辑**：基于 Yjs 增量同步，支持编辑与只读成员。
- **个人撤销**：撤销本人的操作；同伴已改写相关内容时，冲突操作会取消或跳过，避免整图回退覆盖新修改。
- **先看再恢复**：私人文件与协作图都可预览历史版本中的变化，再决定是否恢复。恢复后可以继续编辑和撤销。
- **误删可找回**：回收站保留 30 天。协作图由房主管理，恢复保留原编号、数据和成员权限。

### 大纲和画布保持同步

脑图支持文字修改、添加子主题或同级主题、升降级、排序与删除分支。折叠只改变自己的视图，不隐藏协作者看到的内容，也不删减导出数据。搜索会自动展开被折叠的命中主题。

<details>
<summary><strong>保存、历史与回收站的具体规则</strong></summary>

- **自动保存**：按文档保存变化，使用串行队列、版本比较、失败重试与丢失响应核对。冲突时保留草稿，不覆盖已保存的新版本。
- **标签页草稿**：刷新后可恢复同账号的 IndexedDB 草稿；关闭标签页或清除浏览器数据后的恢复不作保证。非活跃草稿 30 天后可清理；不支持 Web Locks 的旧浏览器采用保守保留方式。
- **版本历史**：私人文件与协作图各保留最近 50 个已保存版本，各自的账号 / 房主历史预算为 128 MiB。未确认保存的每一次键盘输入不会单独形成版本。
- **私人回收站**：保留 30 天，上限 64 MiB；满额后拒绝继续删除并保留原文件。恢复保留文件编号和原有历史。
- **协作回收站**：每位房主最多 100 份或 64 MiB。只读成员可预览版本，房主和编辑成员可恢复版本；协作图删除与回收站管理由房主操作。
- **协作恢复冲突**：预览后出现新版本会停止恢复并提示刷新；删除或恢复后的旧会话必须重新打开，不会将旧草稿自动写回。有未同步改动时，可另存私人副本或导出备份。
- **撤销与彻底删除**：刷新会清空本页撤销栈，但服务器版本历史保留。彻底删除需确认，不可撤销；协作图彻底删除也会移除历史和成员权限。
- **大纲结构**：循环或多父节点的图会提示修正层级，保留原图，不擅自丢弃连线。

</details>

<details>
<summary><strong>当前容量与导出方式</strong></summary>

| 项目 | 当前上限 / 支持方式 |
| :--- | :--- |
| 单张图 | 1000 个节点、3000 条连线、2 MiB |
| 私人空间 | 200 份文档、30 个个人模板，活跃内容共 32 MiB |
| 图片导出 | SVG / PNG |
| 完整图数据备份 | JSON |
| 文件互通 | draw.io 导入 / 导出；Markdown / TXT 大纲导入，合法脑图导出 Markdown；Flowline 可编辑 PNG 导入 |

历史与回收站使用单独预算。完整备份推荐 JSON，不要把截图作为唯一数据备份。

</details>

<details>
<summary><strong>外部文件导入与兼容范围</strong></summary>

导入先预览，确认后创建新文件，不覆盖当前文件。

- **draw.io**：支持压缩或非压缩页面、多页转多份文件、常用图形、纯文字、分组、常见样式与连线折点。复杂形状降级、自由端点连线跳过等差异会提示；图片、链接、富文本与高级样式不保证保真，也不代表完整 Visio / BPMN 兼容。
- **Markdown / TXT**：标题、缩进列表和正文行可转为可编辑脑图；无循环、单父主题的脑图可导出大纲。每行最长 4000 字符，每图最多 1000 个主题；超限拒绝，不静默截断。
- **可编辑 PNG**：可恢复本工具嵌入的完整源数据。图片处理软件或社交平台压缩可能移除源数据；普通 PNG 与 draw.io 图片中的源数据不在恢复范围内。完整备份仍推荐 JSON。

</details>

## 顺手的小操作

| 操作 | 用法 |
| :--- | :--- |
| 智能对齐 | 拖近其他图形的边缘或中线时自动吸附；轻微手抖有容错。 |
| 移动画布 | 按住 `空格` 拖动。 |
| 多选 / 限制移动方向 | `Shift + 点击` 多选；`Shift + 拖动` 限制为水平或垂直。 |
| 临时忽略吸附 | 拖动时按住 `Alt`。 |
| 精细移动 | `方向键` 移动 1 px；`Shift + 方向键` 移动 10 px。 |
| 取消拖动 | `Esc`；完成一次拖动只产生一次撤销。 |
| 撤销 / 重做 | `⌘ / Ctrl + Z` / `⌘ / Ctrl + Shift + Z`。 |
| 图内搜索 | `⌘ / Ctrl + F`；`Enter / Shift + Enter` 跳转。 |
| 编辑脑图大纲 | `Enter` 新建同级；`Tab / Shift + Tab` 降级 / 升级；`⌘ / Ctrl + Enter` 保存文字。 |

智能对齐与网格可以在“绘图偏好”中分别关闭。

<details>
<summary><strong>连线、排版与容器的更多细节</strong></summary>

- **清爽的选择与拖放**：图形库无常驻卡片边框，每行 3 个；拖拽预览仅显示图形。画布选中态沿图形本身的轮廓高亮，方向圆点保持小巧，并保留较大的透明命中区域。
- **连完就能继续选图**：预设连线完成后自动退出；也可按 `Esc`、点击空白处、右键或使用“退出连线”按钮取消。点击两个图形主体会选择相向端口，手动指定端口时保留该方向。
- **折点跟手移动**：拖动小菱形添加经由点，拖动圆点调整已有折点；首次手调只生成当前折点，不固化旧自动拐角。曲线也会经过手动点，切换线型保留这些点；两端控制点可改接图形，文字可单独移动。
- **自动避让与跨线桥**：从圆点新建的连线默认避让普通图形，已有连线可在属性面板开启；空间不足时提示手动调整。跨线桥适用于水平与竖直线段的交叉，曲线不生成跨线桥。
- **排版先看效果**：支持上下 / 左右方向、整图 / 选区；预览后应用，单步撤销。锁定图形保持位置，脑图保留大纲同级顺序；选区成员需位于同一容器，结果不能越出容器。ELK 排版在浏览器 Worker 中执行，不调用模型。
- **分组与容器**：组内图形随组移动、复制或删除；`Alt + 点击` 可单独选择成员，取消分组保留位置。图形完整拖入容器会建立归属，拖出解除归属；容器移动带动成员，缩小不能裁掉成员。
- **位置锁定**：阻止拖动和排版，但仍可改字。包含锁定位置或容器的脑图在调整大纲层级时保留现有坐标，新主题放在下方；需要重新排列时使用带预览的自动排版。

以上操作支持私人空间保存和协作权限。协作成员升级后请刷新页面，再使用新增编辑能力。

</details>

<a id="maintenance"></a>

## 部署与维护

默认架构是 **单实例 Node.js + SQLite**。数据位于命名卷 `flowline-local_flowline-data`，数据库路径为 `/app/data/flowline.sqlite`。正常重启或重新创建容器会保留该卷。

> **重要**：不要用 `docker compose down -v` 卸载正在使用的实例，`-v` 会删除数据卷。升级前请备份数据库与配套模型加密密钥。

<details>
<summary><strong>备份与恢复</strong></summary>

在线备份包含已提交的 WAL 数据：

```bash
docker compose exec app node scripts/backup.mjs
```

脚本会输出数据库和配套 `.model-config-key` 文件。用实际文件名替换下面的占位名称，并把两份文件复制到主机：

```bash
mkdir -p backups
docker compose cp app:/app/data/backups/具体文件.sqlite ./backups/
docker compose cp app:/app/data/backups/具体文件.sqlite.model-config-key ./backups/
```

**两份文件必须成对保留。** 个人 API Key 使用 AES-256-GCM 加密；丢失原密钥会导致无法解密，服务会拒绝启动，不会生成新密钥覆盖。

恢复前先停止服务并保留当前完整数据卷副本。在停止写入后，将校验过的数据库恢复到 `/app/data/flowline.sqlite`，配套密钥恢复到 `/app/data/model-config-key`（权限 `0600`），移走该数据库原来的 `-wal` 与 `-shm` 文件，确保 UID 1000 可读写，再启动并检查账号和文件。不要直接覆盖运行中的数据库。

备份包含用户内容与认证摘要，应限制访问并在外部加密保存；不要上传到 GitHub。持有主机或数据卷管理权限的人能访问服务数据，账号权限不构成对主机管理员的隔离。

</details>

<details>
<summary><strong>忘记密码</strong></summary>

具有 Docker 数据卷权限的本机管理员可执行：

```bash
docker compose exec -it app node scripts/reset-password.mjs your-email@example.com
```

终端隐藏输入新密码并二次确认。成功后该账号的全部旧会话失效，不改变文件、成员资格或其他人的会话，也不会创建账号或提升权限。

</details>

<details>
<summary><strong>版本升级与旧数据迁移</strong></summary>

本地升级会自动应用新增数据库迁移。升级前请备份数据库和配套密钥；回退旧服务器代码时，也应恢复匹配版本的数据库，不要让旧代码直接读取已经升级的数据卷。

从 1.9.x 升级时，首次访问账号会原子迁移旧工作区，保留内容和修订号；新表为权威数据源，旧表保留迁移证据。

旧 Sites 与本地实例不共享浏览器存储或账号。从旧版“账号与空间”导出空间 JSON，或逐图导出，再在本地导入并保存到目标账号。协作成员关系与会话历史不会随普通图形 JSON 迁移；原站点数据不会被本地部署修改。

</details>

公网使用还需 HTTPS 反向代理、正确的 `FLOWLINE_PUBLIC_ORIGIN`、部署级速率 / 连接限制、外部备份和监控。当前不提供多副本高可用，也不把自动测试等同于外部安全审计。详见 [SECURITY.md](SECURITY.md)。

<a id="development"></a>

## 本地开发

前端使用 **原生 JavaScript + SVG**，服务端使用 **Node.js + SQLite**，协作基于 **Yjs**。需要 Node.js **24+**。

```bash
npm ci
npm start
```

验证代码：

```bash
npm run check
npm test
npm run build
```

`npm start` 与 Docker 使用同一套独立认证和持久化实现，默认数据目录为 `./data`。`npm run build` 检查本地服务和浏览器模块，不执行部署。

| 目录 | 内容 |
| :--- | :--- |
| `dist/` | 前端维护源码、画布、图形模型与界面；不要整体视为可删除的构建产物。 |
| `server/` | 本地认证、模型配置与 SQLite 持久化。 |
| `worker/` | 可复用业务 API 与历史 Worker 适配器。 |
| `drizzle/` | 数据库迁移。 |
| `tests/` | 保存、权限、协作、导入导出及恢复等自动回归。 |
| `scripts/` | 构建、备份、密码重置与 Docker 烟测。 |

GitHub Actions 使用 Node.js 24 进行语法检查、全量测试和构建，再运行隔离 Docker 烟测。CI 不需要模型密钥，也不会调用真实 AI 服务；具体业务和浏览器验收范围见 [QA.md](QA.md)。

<a id="contributing"></a>

## 一起把它做得更顺手

欢迎提交 [Issue](https://github.com/xiaankang/flowline/issues) 描述使用场景、问题和建议，也欢迎通过 [Pull Request](https://github.com/xiaankang/flowline/pulls) 参与改进。开始前请阅读 [贡献指南](CONTRIBUTING.md)。

如果 Flowline 对你有帮助，欢迎点一个 **⭐ Star**，也欢迎把它分享给同样需要整理思路的朋友。

| 文档 | 内容 |
| :--- | :--- |
| [验收记录](QA.md) | 自动测试、浏览器验证与当前边界。 |
| [安全说明](SECURITY.md) | 认证、权限、部署与私密漏洞报告。 |
| [隐私说明](PRIVACY.md) | 文件、账号与模型请求的数据处理方式。 |
| [开源维护说明](OPEN_SOURCE.md) | 源码发布与维护约定。 |
| [第三方许可](THIRD_PARTY_NOTICES.md) | 依赖及对应许可证。 |

Flowline 采用 [MIT License](LICENSE)。第三方依赖按各自许可证使用。请勿在公开 Issue 或 PR 中附带真实用户文件、数据库、模型密钥或漏洞利用细节；安全问题请使用[私密报告渠道](SECURITY.md#报告安全问题)。

<div align="center">

**从一个想法开始，把下一步画出来。**

</div>
