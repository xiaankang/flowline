# 当前运行架构

1.8.0 起默认运行在本地 Docker：Node.js HTTP 服务、独立密码账号、SQLite 持久卷；不再依赖 Sites 登录或发布。以下按版本记录历史设计，涉及 Sites 的描述仅适用于旧版。当前接口与安全边界以 README.md、SECURITY.md 为准。

# Flowline 流线

面向个人的流程图和思维导图编辑器。默认打开可编辑的内容发布流程，保留用户原有小说目录，在 flowline 子目录独立开发。

## 设计方向

用绘图工作台本身作为首页。采用白色 #FFFFFF、画布灰 #F6F8FC、墨蓝 #25324B、靛蓝 #5264D9、青绿 #218579、柔黄 #FFF2D8。中文使用 PingFang SC / Microsoft YaHei，数字和拉丁文使用系统无衬线。基础文字 16px，工具和标签 14px，辅助元信息 12px。

布局：顶栏放品牌和文件入口，第二行放当前文档及编辑工具；左侧为图形库，中间为点阵无限画布，右侧为样式属性。边框划分功能区，图形本身保留鲜明色彩，应用外壳保持安静。窄屏折叠两侧面板，所有按钮保留文字或可访问名称。避免营销首页、无效协作头像、虚假云端状态。

## 合同与验收

浏览器原生 ES modules + SVG，零运行时依赖。文档版本 1，节点坐标均为画布坐标，拖拽和缩放仅转换视口。JSON 导入验证版本、唯一 ID、有限坐标、颜色和边引用。渲染与 SVG 导出共用几何代码。

完成节点拖拽、连接、改字、尺寸和样式编辑；多选、复制粘贴、删除、撤销重做；流程图和思维导图模板；脑图子主题、同级主题和布局；多文档本地自动保存；JSON 导入导出、SVG 和 PNG 导出。测试覆盖导入边界和历史操作，实际浏览器检查保存后刷新、节点交互、模板与导出。Sites 默认私人发布，仅网站源代码上传，绘图数据仍存当前浏览器。

## v1.1 交互优化

根据用户实际截图：取消选中图形外围的额外矩形，直接改变图形原轮廓；指针操作不再显示整张画布的焦点框，键盘操作保留焦点提示。

方向连接点先显示候选目标和箭头，鼠标/笔停留 700ms 自动连接；离开、打开菜单、编辑文字、切换文件或隐藏页面会取消。目标按方向、距离与遮挡筛选，最近目标已连接时不跳过它连接更远图形。触屏不触发悬停，点击快连和拖拽连接保留。悬停自动连接可在偏好中关闭。

没有候选目标时，点击连接点选择新图形，自动留出间距并连线。新增拖动智能参考线、对齐/等间距/匹配尺寸、格式刷、右键层级操作和行内文字编辑。所有编辑沿用既有单文档撤销链，文档仍为版本1。绘图偏好另存，旧 JSON 不迁移、不覆盖既有文档。

参考的官方操作文档：
- https://www.processon.com/support/flow-1-10 （排列、分布、尺寸匹配）
- https://www.processon.com/support/flow-1-5 （格式刷）
- https://www.processon.com/support/question/5229b2820cf204f505bc6953 （快速创建图形）

悬停700ms自动提交为按用户要求设计的本工具行为，不声称与 ProcessOn 每个细节一致。


## v1.2 新建与模板库

将新建入口分为空白起步与用途模板两层。空白流程图没有节点，空白思维导图仅含中心主题并直接编辑。14 个精选模板按工作、生活、写作分类，搜索与画布类型可组合筛选。预览返回保留筛选，使用模板生成新文件。个人模板保存验证后的独立图快照，实例化重建所有 ID 与引用，删除模板不影响已经创建的文件。模板存储损坏或配额错误不覆盖旧值。原生 dialog 内展示操作反馈，避免普通 toast 被 top layer 遮挡。


## v1.3 AI 调用与编辑契约

站点由静态资源升级为 Worker；同一 project_id/网址/owner-only 权限及浏览器 localStorage key 保持。前端使用同源 `/api/ai/status` 与 `/api/ai`，真实模型只从服务端请求；本地预览仅监听 loopback，注入开发身份，生产仅信任 Sites 传入的用户身份。服务端凭据由 Sites secret 管理，不进入静态资源或部署源码。

| 边界 | 数据与行为 |
| --- | --- |
| 请求 | operation: generate/expand/rewrite/review；kind: flow/mind；text≤6000；graph为精简语义上下文；expand必须focusId |
| 生成结果 | title/kind/summary/nodes/edges；节点≤60，边≤120；ID唯一、引用有效、生成图连通；mind单根树，flow允许回环 |
| 检查结果 | summary与≤12条issues；severity为info/warning；nodeId只能引用上下文或null |
| 扩展 | 输出仅含选中anchor和新节点，以anchor为根；既有节点、边和样式保留，新增位置避碰 |
| 应用 | 与发起时完整原图快照比对；成功单次commit进入原有撤销栈；可改存新文件 |
| 保存 | 文档版本1不变，生成后所有节点和连线均可手动编辑；失败、取消、旧响应均不写图 |

模型配置来自当前获授权的公司看家狗服务，使用 `glm-5.3`、Chat Completions、max_tokens、reasoning_effort low、json_object。单次80秒，不自动重试；64KB请求/512KB响应上限。应用不给用户输入任意URL或密钥的入口；上游错误不回显原始正文。构建将公开文本资源打入Worker，并验证浏览器模块依赖图，避免仅语法检查漏掉导入名错误。


## v1.10 文档存储与编辑视图

本地 Node 路由接管 `/api/workspace`，按账号和 document_id 分行存储。兼容 GET/PUT 完整 `{workspace,revision}`；GET 额外 capabilities/limits，客户端协商后 PATCH `{expectedRevision,changes:{upsertDocuments,deleteDocumentIds,documentOrder,templates?,currentId?}}`，成功仅返回 revision。所有增删、版本存档、回收站与顺序变更在同一 SQLite 事务中完成；CAS 冲突不写任何表。旧 Worker 保持 PUT 兼容路径。

`GET /api/workspace/history/:documentId` 只读最近版本元数据；加 `/:versionId` 读预览。`GET /api/workspace/trash` 列表，加 `/:documentId` 读预览。恢复通过普通文档增量保存执行，不绕过保存队列与撤销。彻底删除 `DELETE /api/workspace/trash/:documentId` 必须传 expectedDeletionToken，防止旧预览删除后续删除代次；expectedDeletedAt 仅作附加检查。每条读取和写入均由认证身份、成员资格、Origin 和 X-Flowline-Workspace-Owner 约束。

仅对服务端明确拒绝且没有后续编辑的保存开放 discardRejected；网络不确定、409 和未知错误保留原草稿。IndexedDB 恢复草稿按账号与标签页锁隔离，写事务完成后才发布恢复指针；失败不声称已备份。

大纲对原图做不可变单次操作，复用应用层保存、历史与协作 CAS。折叠和搜索均不改变文档数据，导出保留全部节点。无效层级图禁用层级改造，仍保留全部节点及连线。


## v1.12 几何与层级扩展

文档版本保持 1，新增可选节点字段 `parentId`、`isGroup`、`locked`，以及连线字段 `waypoints`、`labelOffsetX/Y`、`autoRoute`、`lineJump`。缺省表示旧行为，验证拒绝悬空父容器、循环、过深层级、非有限坐标和超额折点。容器成员存绝对画布坐标，移动时对后代和内部折点应用同一偏移；模板与复制必须重映射父节点编号。

Yjs 实体白名单显式允许这些字段；折点以受验证 JSON 字符串作为原子字段。可选字段撤销允许恢复缺省状态，保留原有结构冲突及他人改动保护。并发删除容器后的存活成员投影到顶层，避免丢弃同伴图形。

自动排版使用 ELK Worker，20 秒超时可终止；应用前核对账号空间、文件和预览源快照，按完整事务生成一条撤销。容器作为不可拆分单位，锁定后代导致该单位保留位置。脑图使用大纲顺序及 ELK 模型顺序约束（https://eclipse.dev/elk/reference/options/org-eclipse-elk-layered-crossingMinimization-forceNodeModelOrder.html）。

外部文件在本地解析，XML 禁止 DTD / ENTITY，解压过程限制输出 8 MiB，页面/节点/连线数量有界，所有页面先验证再原子加入工作区。导入不获取外部图片或链接。PNG 源数据带 CRC 校验，仍通过统一文档验证，不能执行内容脚本。
