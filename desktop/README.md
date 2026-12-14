# Flowline 1.4.0 桌面版

从 [v1.4.0 发布页](https://github.com/xiaankang/flowline/releases/tag/v1.4.0) 选择对应文件。桌面版自带运行环境，不需要安装 Docker 或 Node.js。

| 电脑 | 选择文件 | 安装方法 |
| --- | --- | --- |
| Windows x64 | `Flowline-1.4.0-Windows-x64-Setup.exe` | 双击安装，在开始菜单中打开 Flowline |
| Mac，Apple 芯片（M 系列） | `Flowline-1.4.0-macOS-arm64.dmg` | 打开磁盘映像，将 Flowline 拖入「应用程序」 |
| Mac，Intel 处理器 | `Flowline-1.4.0-macOS-x64.dmg` | 同上 |

在「关于本机」中查看 Mac 芯片类型。每个安装包旁的 `.sha256` 是校验文件。当前 Mac 版使用临时签名，未通过 Apple 开发者签名和公证。Windows 版未附发布者证书。系统可能提示无法验证开发者或阻止运行。请核对文件来源和 SHA-256，并遵守所在组织的应用安装要求。

## 首次使用

- 打开后直接创建本机账号。记住邮箱与密码，用于退出后重新登录。作品保存在当前操作系统用户的个人目录。正常退出后再升级，保留应用数据。
- 基础绘图、保存、导入和导出可以离线操作。使用 AI 时，在账号设置里配置自己的模型。调用远程模型需要网络。
- 在「文件 → 连接团队服务器」输入团队的 Flowline HTTPS 站点地址。连接同一台电脑上的 Docker 版可用 `http://localhost:4173`。在独立窗口登录原账号即可访问该服务器上的作品和协作文件。通过「文件 → 本机工作台」回到个人工作区。
- 本机账号、团队账号及数据分别保存。桌面版不会接管或迁移已有 Docker 数据。需要移动作品时，可通过 Flowline JSON 导出、导入。
- 「帮助 → 查看新版本」打开 GitHub 发布页。安装新版前先退出应用。建议定期通过「账号设置 → 文件存储与备份」导出私人作品，协作文件另行导出。

## 构建和验证

本分支基于 v1.4.0 的原始提交，保留 Docker 版、网页和服务源码。构建在独立目录生成桌面版的首次账号页面以及 Windows 文件同步适配。重新构建需使用本分支的 Git 检出、Node.js 24 和目标平台的打包工具。

在仓库根目录执行 `npm ci`、`npm run vendor`、`npm ci --prefix desktop`、`npx playwright install chromium --only-shell`、`node desktop/icons/build.mjs`。在 Windows 上运行 `npm run pack:win --prefix desktop`，在 Mac 上运行 `npm run pack:mac --prefix desktop`。生成文件位于 `desktop/out`。

[桌面版工作流](../.github/workflows/desktop-v140.yml) 在各平台安装生成的应用，用隔离账号创建流程图和思维导图，退出后重新打开并核验文档。三个平台均通过后，才会向原有 v1.4.0 发布页追加安装包与校验文件。已有附件内容不符时停止，不替换已发布文件。
