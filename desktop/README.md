# Flowline 1.7.0 桌面版

从 [桌面版 v1.7.0 发布页](https://github.com/xiaankang/flowline/releases/tag/v1.7.0) 的 **Assets** 中选择下表对应的文件。桌面版自带运行环境，不需要安装 Docker 或 Node.js。

| 电脑 | 选择文件 | 安装方法 |
| --- | --- | --- |
| Windows x64 | `Flowline-1.7.0-Windows-x64-Setup.exe` | 双击安装，在开始菜单中打开 Flowline |
| Mac，Apple 芯片（M 系列） | `Flowline-1.7.0-macOS-arm64.dmg` | 打开磁盘映像，将 Flowline 拖入「应用程序」 |
| Mac，Intel 处理器 | `Flowline-1.7.0-macOS-x64.dmg` | 同上 |

在「关于本机」中查看 Mac 芯片类型。每个安装包旁的 `.sha256` 是校验文件。两个 Mac 包均使用临时签名，未经 Apple 公证。Windows 包未签名。系统可能提示无法验证开发者或阻止运行。请核对文件来源和 SHA-256，并遵守所在组织的应用安装要求。

在下载目录校验时，Windows 用 PowerShell 执行 `Get-FileHash .\Flowline-1.7.0-Windows-x64-Setup.exe -Algorithm SHA256`，与同名 `.sha256` 文件中的摘要逐位比较。Mac 用终端执行 `shasum -a 256 -c Flowline-1.7.0-macOS-arm64.dmg.sha256`，Intel 机型请将 `arm64` 换成 `x64`。校验失败请停止安装。

## 首次使用

- 打开后直接创建本机账号。记住邮箱与密码，用于退出后重新登录。作品保存在当前操作系统用户的个人目录。正常退出后再升级，保留应用数据。
- 基础绘图、保存、导入和导出可以离线操作。使用 AI 时，在账号设置里配置自己的模型。调用远程模型需要网络。
- 在「文件 → 连接团队服务器」输入团队的 Flowline HTTPS 站点地址。连接同一台电脑上的 Docker 版可用 `http://localhost:4173`。在独立窗口登录原账号即可访问该服务器上的作品和协作文件。通过「文件 → 本机工作台」回到个人工作区。
- 本机账号、团队账号及数据分别保存。桌面版不会接管或迁移已有 Docker 数据。需要移动作品时，可通过 Flowline JSON 导出、导入。
- v1.7.0 的「帮助 → 查看新版本」会打开 GitHub 最新发布页。后续小版本和补丁版仅提供 Linux Docker 包，请通过本页顶部链接下载桌面版。安装新版前先退出应用。建议定期通过「账号设置 → 文件存储与备份」导出私人作品，协作文件另行导出。

## 升级桌面版

从旧版升级时，先确认作品已保存，导出备份后完全退出应用，再用相同系统账号安装新版。首次打开时核对原作品和旧协作副本。重新安装时请保留本机数据目录。

## 从本机作品开始团队协作

1. 在本机工作台打开作品，点击「协作 → 导出 JSON 文件」。旧版创建的协作副本可通过「协作 → 查看本机协作副本」找回并导出。
2. 点击「协作 → 连接团队服务器」，在独立窗口输入团队网址并登录。也可以从「文件」菜单连接。此步骤不会上传作品。
3. 在团队窗口的工作台点击「新建作品 → 导入文件」，选择 JSON，然后点击「协作 → 创建并邀请」。之后请在团队窗口编辑共享副本，本机原件与团队副本不会相互覆盖。

## 无法启动时

先查看错误窗口中的本机数据目录。若提示 `model-config-key` 缺失、损坏或无法读取，请保留整个目录，核对文件权限。需要恢复时，请退出应用并使用同一份备份中的数据库和密钥。不要删除密钥或用其他电脑的密钥替换。

## 构建和验证

构建在独立目录生成桌面版的首次账号页面、本机保存提示以及 Windows 文件同步适配。重新构建需使用本分支的 Git 检出、Node.js 24 和目标平台的打包工具。

在仓库根目录执行 `npm ci`、`npm run vendor`、`npm ci --prefix desktop`、`npx playwright install chromium --only-shell`、`node desktop/icons/build.mjs`。在 Windows 上运行 `npm run pack:win --prefix desktop`，在 Mac 上运行 `npm run pack:mac --prefix desktop`。生成文件位于 `desktop/out`。

打包前可运行 `node --test desktop/test/*.test.mjs`，再依次执行 `node desktop/prepare.mjs`、`node desktop/test/local-ui.mjs`。后者使用临时数据和无界面 Chromium，验证本机保存、导出和旧副本访问。原生连接窗口需在安装包测试中验证。

v1.7.0 之后，仅在 `N.0.0` 大版本发布时更新桌面版。[发布工作流](../.github/workflows/ci.yml)在 Windows x64、macOS arm64 和 macOS x64 分别验证新装和升级。新装检查使用隔离账号创建流程图和思维导图，退出后重启并读回。升级检查先用 v1.4.0 安装包创建测试数据，再用新版打开同一测试目录核对原作品。三个桌面包、两个 Docker 包和其他发布检查全部通过后才能发布大版本。历史版本附件保留不变。
