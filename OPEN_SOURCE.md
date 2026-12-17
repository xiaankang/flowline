# 源码发布与维护

Flowline 采用 [MIT 许可证](LICENSE)，版权归属见许可证。第三方依赖的版权和许可保留在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。项目不提供默认托管、模型账号或服务额度；自托管用户配置自己的模型服务，未配置时仍可手工绘图。

## 首次发布

本地开发仓库曾包含旧 Sites 部署材料。首次公开使用经过审查的当前源码快照建立独立 Git 仓库，不公开旧 Git 历史；保留原开发仓库、数据卷和验收材料。默认构建与 CI 不执行网站发布。

发布内容包括前后端源码、追加式数据库迁移、依赖锁文件、测试、Docker 配置、无真实密钥的配置样例、维护文档和许可证。发布前运行 `npm ci`、`npm run check`、`npm test`、`npm run build`，并验证无本机配置的 Docker 首次初始化。

明确排除：`.git/` 旧历史、`.env*`（仅保留 `.env.example`）、`.openai/`、数据卷、数据库、备份、`output/`、测试账号、浏览器验收材料、模型配置密钥及其备份 sidecar。`dist/` 中大部分文件是维护中的源码，不能整体排除；`dist/vendor-yjs.js` 和 `dist/server/` 为构建产物，不发布到源码仓库。

GitHub Actions 仅使用合成测试数据，包含测试、构建和隔离 Docker 验证，不需要任何模型或部署密钥。公开前检查全部候选文件及提交元数据，公开后核对远端提交、文件和 CI 结果；这些步骤完成前，不把准备文件等同于已经发布或验证成功。

## 部署与贡献

- 使用与配置：[README.md](README.md)
- 正式版本记录与编号约定：[CHANGELOG.md](CHANGELOG.md)
- 贡献约定：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全边界与私密报告：[SECURITY.md](SECURITY.md)
- 自托管数据处理：[PRIVACY.md](PRIVACY.md)

公开实例由部署者负责 HTTPS、访问管理、备份、监控和隐私联系渠道。公司或第三方模型服务的使用授权由部署者自行确认，源码许可证不授予任何模型服务的调用权限。

## 正式版本发布

正式发布从 `1.0.0` 起算，Git 标签使用 `v1.0.0`，后续功能版本使用 `v1.1.0`、`v1.2.0`，兼容性修复使用 `v1.x.y`。此前 `1.12.x` 等开发编号和对应验收记录保留，不改写旧提交或标签。封板仅重设产品发布编号，文档格式版本、协作数据和数据库迁移编号保持独立，已应用的迁移不可改名或重写。

每次发布先完成该提交的自动检查、本地 Docker 升级与数据读回，再为同一提交创建标签及 GitHub Release；发布说明注明功能变化、验收范围及升级要求。正式 `1.0.0` 的数值低于开发编号，因此需要在 GitHub 明确将它设为最新正式版本，不按历史版本号大小判断。未通过的验收或尚未完成的部署不写成已完成。

v1.7.0 之后，工作流按 `package.json` 中的正式版本号选择安装包。历史版本及附件保持原样。

| 版本 | 必需安装包 | 上传的附件数（含同名 `.sha256`） |
| --- | --- | --- |
| 功能版和补丁版，如 `1.8.0`、`2.0.1` | Linux Docker amd64、arm64 | 4 |
| 大版本 `N.0.0`（N 为正整数），如 `2.0.0` | 两个 Linux Docker 包，加 Windows x64、macOS arm64 和 macOS x64 | 10 |

每次封版都要验证两种架构的 Docker 安装与升级。仅大版本运行桌面打包、新装及升级检查。维护者在大版本封版时更新 [README](README.md#quick-start) 和[桌面下载页](desktop/README.md)中的桌面版本与链接。小版本保留上次桌面版下载入口。

`node scripts/release.mjs --plan` 仅校验封版信息并输出打包范围。发布作业通过 `scripts/publish-release-assets.mjs` 重新核对范围，验证安装包后再创建标签和发布。按 [GitHub Actions 的作业依赖规则](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idneeds)，仅当计划为 Docker 版时才允许跳过桌面作业。必需作业失败、取消或跳过都不能发布。

GitHub Actions 仅在 `main` 收到明确的封版提交时自动发布：提交标题必须恰好为 `release: v<package.json 版本号>`，例如 `release: v1.2.0`；`CHANGELOG.md` 的最新章节必须是同一版本且包含说明。普通提交、拉取请求和手动运行 CI 都不会触发发布。发布作业等待同一提交的测试、构建、隔离 Docker 与重启持久化检查全部成功，随后再次通过 GitHub API 核对 `main` 仍指向该提交。

发布脚本不强制移动标签，也不覆盖已有发布。重跑时，仅接受标签提交、版本名称与说明全部一致的发布。冲突或分支已前进时停止。若标签已创建但发布中断，保留标签，满足同样条件后可重跑。发布说明取自最新版本记录，纯 Docker 版本另附桌面下载指引。工作流不部署服务，也不上传本地验收文件。仅发布作业授予 `contents: write`，使用 GitHub 自动提供的 `GITHUB_TOKEN`。测试作业保持只读，不需要个人令牌、模型或部署密钥。
