<div align="center">

<img src="dist/favicon.svg" width="72" height="72" alt="Flowline 标志" />

# Flowline 流线

**开源、可自托管的 AI 绘图与思维整理工作台。**

流程图 · 思维导图 · 多人协作<br />
MIT 开源 · Windows / macOS 桌面版 · Docker 自托管 · 自选模型 · AI 生成后继续编辑

Open-source, self-hosted AI diagramming & mind mapping.<br />
Bring your own model. Generate, edit, collaborate.

[![CI](https://github.com/xiaankang/flowline/actions/workflows/ci.yml/badge.svg)](https://github.com/xiaankang/flowline/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-5B61D6?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-24%2B-43853D?style=flat-square)](#development)
[![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square)](#quick-start)

[快速开始](#quick-start) · [用户手册](docs/USER_GUIDE.md) · [案例预览](#examples) · [技术架构](docs/ARCHITECTURE.md) · [当前能力与计划](docs/PRODUCT_STATUS.md)

</div>

<a id="video"></a>

**36 秒看懂 Flowline** · 用一句话画出产品发布流程，和同伴一起修改《雾港来信》的人物关系图。

https://github.com/user-attachments/assets/281c120b-6c17-482c-8678-e013b6a95c07

<div align="center">

[下载宣传片（720p，5.9 MB）](https://github.com/xiaankang/flowline/raw/refs/heads/main/docs/media/flowline.mp4) · [下载安装](#quick-start) · [试试片中的三个可编辑案例](#examples)

</div>

---

用流程图理清步骤，用思维导图展开想法。Flowline 把绘图、结构化整理和 AI 辅助创作放进同一个工作台，适合梳理业务流程、规划项目、编写小说大纲和整理人物关系。

**从一段描述到一张能继续打磨的图。** 输入文字或粘贴大纲，让 AI 生成节点与连线；随后直接改字、拖动图形、调整连线和布局，保存后继续编辑，也可以邀请朋友一起完善。

**v1.7.0** · 大图改字和移动时减少上传量，拖动分组时更新受影响的连线和跨线桥。从备份恢复后，点「查看清单」即可找到副本或用模板新建作品。[查看变化](CHANGELOG.md) · [桌面版](desktop/README.md) · [最新 Docker 版](https://github.com/xiaankang/flowline/releases/latest)

| 你现在想做什么 | 从这里开始 |
| :--- | :--- |
| 已有可访问的 Flowline，开始画第一张图 | [用户使用手册](docs/USER_GUIDE.md)：从注册到编辑、保存、AI 与协作。 |
| 在 Windows 或 Mac 上直接使用 | [桌面版下载与安装](desktop/README.md)，作品保存在本机，可连接团队服务器。 |
| 为团队部署服务器 | [快速开始](#quick-start)、[备份与维护](#maintenance)、[安全部署边界](SECURITY.md#部署边界)。 |
| 了解实现、评估是否适合自己的场景 | [技术架构图](docs/ARCHITECTURE.md)、[当前能力与下一步计划](docs/PRODUCT_STATUS.md)。 |

个人可直接使用桌面版，小团队可自行部署单实例服务。公网运维、浏览器兼容性及账号自助能力的范围见[产品状态说明](docs/PRODUCT_STATUS.md)。

<a id="why-flowline"></a>

## 为什么选择 Flowline

| 特点 | 对你意味着什么 |
| :--- | :--- |
| **MIT 开源** | 源码公开，可自行部署、修改和二次开发，欢迎参与共建。 |
| **自托管** | 用 Docker 部署到自己的电脑或服务器，自己管理账号、文件和备份，无需依赖项目作者提供的托管服务。 |
| **自选模型** | 每位用户在界面中配置自己的模型服务、API Key 和模型名称，支持兼容 Chat Completions 的接口。项目不绑定指定提供商，也不提供模型额度。 |
| **AI 生成后继续编辑** | 生成结果包含可编辑的图形、文字和连线；检查建议可逐条勾选、预览变化后采纳，并支持继续修改和撤销。 |

手工绘图、模板和协作无需配置 AI。使用 AI 时，输入与相关图结构会发送给你选择的模型服务，详见[模型配置](#ai)与[数据处理说明](PRIVACY.md)。

<a id="examples"></a>

## 三个案例，打开就能改

以下是 **Flowline 开发版 1.12.1 在本地 Docker 中的实际界面截图**。案例均使用专门编写的演示内容，附有可导入的 JSON；点击图片可查看大图。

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

**试用方法**：打开案例文件页，点击右上角 **Download raw file** 下载 JSON，再在工作台选择 **新建作品 → 导入文件**。导入会新建文件，原有文件保留。更多说明见[案例目录](docs/examples/README.md)。

> **不配置 AI 也能用。** 上述案例可直接导入、编辑；手工绘图、模板、保存与协作可独立使用。AI 功能需要你自己的模型服务，项目不提供 API Key 或模型额度。

<a id="features"></a>

## 作品工作台与作品集

登录后先进入作品工作台，查看最近编辑、我的作品、与我协作和回收站。支持按名称搜索、按类型筛选私人作品，以及网格 / 列表切换。点击作品继续编辑；编辑器左上角可以返回工作台，协作邀请链接仍直接进入对应作品。

- 在 **新建作品** 中选择空白流程图、空白思维导图、模板、AI 生成或导入文件。空工作台也有 **导入文件** 按钮。
- 在 **恢复空间备份** 中搜索并勾选要恢复的作品和模板，核对预览及用量。相同内容默认跳过，所选内容会保存为独立副本。
- **整理作品**：私人作品可以重命名、创建副本和移入回收站。
- **个人作品集**：可新建、重命名和删除作品集，移动私人或有权限访问的协作作品。每个账号的归类互相独立，不会授予、撤销或改变协作权限；删除作品集保留其中的作品。
- **升级与备份**：1.1 通过新增数据库迁移保存作品集，保留 1.0 的作品、账号、协作权限和模型配置。SQLite 与模型密钥的完整备份包含云端作品集；现有 JSON 空间导出仍只包含作品和个人模板，不包含作品集归类。旧版浏览器文件仍保留，可在登录后通过账号设置主动导入，不会自动归入新账号。 1.1.3 的新增迁移会开通旧版本地注册的待审批账号；已停用账号不变。升级前请备份数据库与模型密钥，回退时需使用升级前的成对备份，不能只换回旧镜像。

每个空间最多 100 个作品集，名称最长 60 个字符；每份作品可归入一个作品集。协作作品按当前访问权限展示，归类不会复制作品内容。

## 功能亮点

| | 你可以做什么 |
| :--- | :--- |
| **绘图与整理** | 流程图、思维导图、30 种图形、丰富的连线和箭头；从 14 个内置模板、个人模板或空白画布开始。 |
| **排版与组织** | 八方向缩放、无边框组合、容器归属与位置锁定；自动排版先预览再应用。 |
| **AI 辅助创作** | 描述或大纲生成图形、扩展主题、按要求改图、检查遗漏；建议可逐条勾选，预览变化后采纳，继续编辑或撤销。 |
| **多人协作** | 独立的协作副本，支持编辑与只读权限；增量同步、个人撤销，遇到冲突会保护同伴后续修改。 |
| **保存与找回** | 自动保存、冲突提示、版本预览与恢复、30 天回收站；私人文件与协作图各有历史和恢复入口。 |
| **大纲与长图** | 大纲和脑图双向编辑、分支折叠、图内搜索定位；适合持续扩展的章节、知识树与项目计划。 |
| **自己的工作台** | Docker 自托管、独立登录、账号私有空间；每人配置自己的模型，导出 SVG、PNG 或 JSON。 |
| **文件互通** | 常见 draw.io 图形与连线导入 / 导出，导入 Markdown / TXT 大纲；Flowline 导出的可编辑 PNG 可重新导入继续修改。 |

### 常用画布操作

- 拖动选框四角或四边调整大小；按住 **Shift** 拖角等比缩放，**Alt** 围绕中心缩放，**Esc** 取消本次拖动。关闭网格后保留精确尺寸。
- **Shift + 点击**增减所选图形或连线；**⌘ / Ctrl + G** 组合，增加 **Shift** 取消组合。组合不增加边框或标题，**Alt + 点击**可单独选择成员。
- 右键打开常用操作；**⌘ / Ctrl + Shift + L** 锁定或解锁位置，锁定后仍可双击改字。
- **⌘ / Ctrl + C / X / V** 复制、剪切、粘贴，可在同一账号的标签页间使用；**⌘ / Ctrl + D** 直接复制一份。文本输入时仍使用系统原有的文本操作。
- **⌘ / Ctrl + [ / ]** 下移 / 上移一层，增加 **Shift** 移到底层 / 顶层。
- 选中一个图形，按 **Alt + 方向键**自动连接同样式的下一步并输入文字；增加 **Shift** 可先选下一步的形状。按 Enter 确认后继续添加。

### 按自己的节奏开始

- **已经有内容**：导入 JSON / draw.io，或把 Markdown / TXT 大纲变成脑图。
- **只有一个想法**：从模板或空白画布开始，也可以用描述让 AI 生成初稿。
- **需要继续打磨**：改字、拖拽、调整连线，或让 AI 扩展主题、检查遗漏；每条建议先预览，再决定是否采纳。

<a id="quick-start"></a>

## 快速开始

v1.7.0 之后，小版本和补丁版只提供 Linux Docker 部署包。Windows 和 macOS 安装包随 `2.0.0`、`3.0.0` 这样的大版本更新。

### 个人使用 · Windows 和 macOS

在 [桌面版 v1.7.0 下载页](https://github.com/xiaankang/flowline/releases/tag/v1.7.0) 展开 **Assets**，选下面对应的安装包。桌面版自带运行环境，首次打开时直接创建本机账号。

| 电脑 | 文件名后缀 |
| --- | --- |
| Windows 64 位（Intel / AMD） | `Windows-x64-Setup.exe` |
| Mac，Apple 芯片（M 系列） | `macOS-arm64.dmg` |
| Mac，Intel 处理器 | `macOS-x64.dmg` |

Windows 包未签名，两个 Mac 包均未公证。请先核对来源，按[桌面版说明](desktop/README.md)校验文件。作品默认保存在这台电脑上。要和同事一起编辑，先导出 JSON，再通过「文件 → 连接团队服务器」登录团队站点，导入文件并创建协作副本。

### 团队自托管 · Docker

从 [最新发布页](https://github.com/xiaankang/flowline/releases/latest) 下载 Docker 部署包。Apple 芯片或 ARM 服务器选 `linux-arm64`，Intel / AMD 选 `linux-amd64`。需要 Docker Desktop 或 Docker Engine 和 **Compose v2.24.4+**，无需安装 Node.js。

解压后进入版本目录，执行 `sh flowline.sh install`。已有实例则执行 `sh flowline.sh upgrade`：先备份并校验，再保留数据卷、配置与原端口升级。完整命令见[安装与升级](docs/INSTALLATION.md)。

也可以用 Git 从源码构建：

```bash
git clone https://github.com/xiaankang/flowline.git
cd flowline
docker compose up -d --build
```

打开 **[http://localhost:4173](http://localhost:4173)**，先登录或注册，随后进入自己的作品工作台。新账号没有预置作品，点击“新建作品”开始绘图。首次构建需要下载依赖；可用 `docker compose ps` 查看服务状态。

### 初始化 Docker 实例和账号

1. 打开 [登录页面](http://localhost:4173/auth)。首次安装会显示管理员初始化入口。
2. 在终端读取本机初始化口令：

   ```bash
   docker compose exec app cat /app/data/setup-token
   ```

3. 将口令填入页面，设置邮箱、称呼和至少 **12 字符**的密码，完成管理员创建。
4. 其他用户注册后自动登录，直接进入自己的空工作台，无需管理员审批。

没有默认账号或默认密码。邮箱目前用作登录标识，不提供邮件验证或邮件找回。协作需由作品所有者单独邀请；注册不会获得其他人的文件权限。

> **访问说明**：默认端口仅绑定 `127.0.0.1`，其他电脑不能直接访问；把 `localhost` 链接发给朋友也无法连接你的实例。对外提供服务前，请配置 HTTPS 反向代理与正确的公开地址，详见[安全与部署边界](SECURITY.md#部署边界)。

<details>
<summary><strong>更换本地端口</strong></summary>

```bash
FLOWLINE_PORT=4188 docker compose up -d
```

随后访问 `http://localhost:4188`。若设置了自定义 `FLOWLINE_PUBLIC_ORIGIN`，请同步修改。请始终使用配置中的同一地址：`localhost` 与 `127.0.0.1` 是不同的浏览器来源。

</details>

<a id="ai"></a>

## 自选模型，让 AI 生成可编辑的图

**每位用户独立配置，无需修改代码，也无需向项目作者申请服务。** 没有配置时，AI 面板会给出前往设置的入口；配置后返回，原先输入的描述、大纲和图类型会保留。

### 三步配置

1. 登录后进入 **账号设置 → 我的模型**，或点击 AI 面板里的 **配置我的模型**。
2. 填写服务商提供的兼容 **Chat Completions** 的 Base URL、API Key 和准确的模型名称。
3. 点击 **测试连接**，成功后保存，回到画布开始生成。

不同服务和模型的兼容性、生成质量会有差异。测试连接通过后，可以先用一段简短描述验证实际绘图效果。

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

### 从初稿到成图

1. **生成初稿**：输入描述或粘贴大纲，选择流程图或思维导图。
2. **直接编辑**：修改节点文字、图形样式、连线和布局，保存或导出自己的版本。
3. **继续完善**：让 AI 扩展选中主题、按要求改图，或检查遗漏。
4. **决定保留哪些建议**：检查建议逐条勾选，预览差异后应用；应用后仍可继续编辑，也可一键撤销。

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
| **桌面版本机工作台** | 这台电脑的当前系统用户目录 | 本机账号，连接团队服务器不会自动上传作品。 |
| **浏览器工作台** | 当前浏览器 | 当前浏览器中的本地文件，不自动迁移到账号。 |
| **私有云空间** | 你部署的服务端 Docker 数据卷 | 当前登录账号；这里的“云”不代表项目作者提供的托管服务。 |
| **协作文件** | 你部署的服务端 Docker 数据卷 | 被房主邀请的成员，按编辑或只读权限访问。 |

获得实例访问资格，不代表能查看其他人的私人文件。管理员能管理成员资格，应用接口同样不会向管理员开放别人的私人空间。持有主机或数据卷管理权限的人能访问服务数据，账号权限不构成对主机管理员的隔离。

改字后按 **Enter** 确认，等到 **已保存** 再关闭页面。两个窗口修改同一张私人图时，在 **保存详情 → 处理冲突** 对比两版，再点 **将草稿另存为副本** 保留双方修改。若涉及多份作品、删除或模板变更，请先下载完整备份。详见[保存和恢复](docs/USER_GUIDE.md#saving)。

### 和朋友一起编辑

在团队站点打开私人图，创建**独立协作副本**，再邀请成员。协作中的修改不会自动改写私人原图。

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
| 导入文件 | 普通 JSON 最大 40 MiB，可识别的旧版缩进空间备份最大 192 MiB，外部格式最大 16 MiB。恢复时按所选内容及现有作品检查私人空间容量。 |
| 图片导出 | SVG / PNG |
| 完整图数据备份 | JSON |
| 文件互通 | draw.io 导入 / 导出；Markdown / TXT 大纲导入，合法脑图导出 Markdown；Flowline 可编辑 PNG 导入 |

历史与回收站使用单独预算。单图和私人作品可导出 JSON，协作图需单独导出。恢复整个站点的账号、历史和权限请使用[服务器备份](docs/BACKUP.md)。

</details>

<details>
<summary><strong>外部文件导入与兼容范围</strong></summary>

以下外部格式导入先预览，确认后创建新文件，不覆盖当前文件。Flowline 单图 JSON 校验通过后直接创建新文件，不经过该预览。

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
| 流程图精细移动 | `方向键` 移动 1 px；`Shift + 方向键` 移动 10 px。 |
| 思维导图主题导航 | `方向键` 在父子、同级主题间切换；`Shift + 方向键` 移动 10 px。 |
| 思维导图画布创建 | 选中主题后 `Enter` 新建同级、`Tab` 新建子主题；中心主题按 `Enter` 添加子主题。`F2` 或双击改字。 |
| 取消拖动 | `Esc`；完成一次拖动只产生一次撤销。 |
| 撤销 / 重做 | `⌘ / Ctrl + Z` / `⌘ / Ctrl + Shift + Z`。 |
| 图内搜索 | `⌘ / Ctrl + F`；`Enter / Shift + Enter` 跳转。 |
| 编辑脑图大纲 | `Enter` 新建同级；`Tab / Shift + Tab` 降级 / 升级；`⌘ / Ctrl + Enter` 保存文字。 |

智能对齐与网格可以在“绘图偏好”中分别关闭。

<details>
<summary><strong>连线、排版与容器的更多细节</strong></summary>

- **清爽的选择与拖放**：图形库无常驻卡片边框，每行 3 个；拖拽预览仅显示图形。画布选中态保留图形原有颜色与线宽，以细虚线框和四角小圆点提示；边中点按需出现，并保留较大的透明命中区域。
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

[安装与升级](docs/INSTALLATION.md) · [备份与恢复](docs/BACKUP.md) · [故障定位](docs/DIAGNOSTICS.md)

以下 `docker compose` 命令面向源码目录；安装包的操作入口见安装文档。

默认架构是 **单实例 Node.js + SQLite**。数据位于命名卷 `flowline-local_flowline-data`，数据库路径为 `/app/data/flowline.sqlite`。正常重启或重新创建容器会保留该卷。

> **重要**：不要用 `docker compose down -v` 卸载正在使用的实例，`-v` 会删除数据卷。升级前请备份数据库与配套模型加密密钥。

<details>
<summary><strong>备份与恢复</strong></summary>

在线备份包含已提交的 WAL 数据，并同时写入配套模型密钥和校验清单：

```bash
docker compose exec app node scripts/backup.mjs
```

将脚本输出的数据库、密钥（如有）和 `.manifest.json` **一起**复制到主机，再保存到另一台设备。恢复命令只接受新的空目录，不覆盖正在使用的数据；损坏、缺失密钥或不兼容的备份会被拒绝。

完整的校验、保留策略、定时示例和独立恢复步骤见[备份与恢复](docs/BACKUP.md)。安装包升级会自动在版本目录旁的 `flowline-backups` 保存升级前备份；仍需部署者安排定期离机备份。备份含用户内容和认证信息，不要上传 GitHub。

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

## 技术架构

浏览器负责绘图、大纲、布局和协作状态；单实例 Node.js 提供认证、作品、协作与 AI 接口，SQLite 持久保存数据。AI 请求由服务端转发至用户配置的模型服务。

[![Flowline 技术架构：浏览器编辑器、Node.js 业务服务、SQLite 与外部模型服务](docs/architecture/flowline-architecture.svg)](docs/ARCHITECTURE.md)

[查看架构与关键数据流](docs/ARCHITECTURE.md) · [下载交互图 HTML](docs/architecture/flowline-architecture.html) · [可编辑图源](docs/architecture/flowline-architecture.json)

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
npx playwright install --with-deps chromium firefox webkit
npm run test:e2e
npm run restore:drill
```

浏览器回归和恢复演练使用隔离临时数据库、合成账号及本地模拟模型，不访问日常数据或真实模型服务。CI 三种浏览器分别运行，失败保留截图与 trace；安装包还需通过原生 amd64/arm64 的安装及升级后数据读回检查。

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
| [用户手册](docs/USER_GUIDE.md) | 从注册、新建到 AI、保存、协作与快捷键。 |
| [技术架构](docs/ARCHITECTURE.md) | 实际组件、数据流、部署边界与可编辑架构图。 |
| [产品状态与计划](docs/PRODUCT_STATUS.md) | 已有能力、验证边界和按场景排序的待办。 |
| [验收记录](QA.md) | 自动测试、浏览器验证与当前边界。 |
| [安全说明](SECURITY.md) | 认证、权限、部署与私密漏洞报告。 |
| [隐私说明](PRIVACY.md) | 文件、账号与模型请求的数据处理方式。 |
| [开源维护说明](OPEN_SOURCE.md) | 源码发布与维护约定。 |
| [第三方许可](THIRD_PARTY_NOTICES.md) | 依赖及对应许可证。 |

Flowline 采用 [MIT License](LICENSE)。第三方依赖按各自许可证使用。请勿在公开 Issue 或 PR 中附带真实用户文件、数据库、模型密钥或漏洞利用细节；安全问题请使用[私密报告渠道](SECURITY.md#报告安全问题)。

<div align="center">

**从一个想法开始，把下一步画出来。**

</div>

## 合作与交流

如果你想一起做项目、共建模板，或聊聊 Flowline 在团队里的用法，欢迎联系我。

- 邮箱　[xiaankang163@163.com](mailto:xiaankang163@163.com)
- 微信　`xiaak4599`

<img src="docs/images/wechat.svg" width="180" height="180" alt="微信扫码添加好友，微信号 xiaak4599">
