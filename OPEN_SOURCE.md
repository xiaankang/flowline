# 源码发布与维护

Flowline 采用 [MIT 许可证](LICENSE)，版权归属见许可证。第三方依赖的版权和许可保留在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。项目不提供默认托管、模型账号或服务额度；自托管用户配置自己的模型服务，未配置时仍可手工绘图。

## 首次发布

本地开发仓库曾包含旧 Sites 部署材料。首次公开使用经过审查的当前源码快照建立独立 Git 仓库，不公开旧 Git 历史；保留原开发仓库、数据卷和验收材料。默认构建与 CI 不执行网站发布。

发布内容包括前后端源码、追加式数据库迁移、依赖锁文件、测试、Docker 配置、无真实密钥的配置样例、维护文档和许可证。发布前运行 `npm ci`、`npm run check`、`npm test`、`npm run build`，并验证无本机配置的 Docker 首次初始化。

明确排除：`.git/` 旧历史、`.env*`（仅保留 `.env.example`）、`.openai/`、数据卷、数据库、备份、`output/`、测试账号、浏览器验收材料、模型配置密钥及其备份 sidecar。`dist/` 中大部分文件是维护中的源码，不能整体排除；`dist/vendor-yjs.js` 和 `dist/server/` 为构建产物，不发布到源码仓库。

GitHub Actions 仅使用合成测试数据，包含测试、构建和隔离 Docker 验证，不需要任何模型或部署密钥。公开前检查全部候选文件及提交元数据，公开后核对远端提交、文件和 CI 结果；这些步骤完成前，不把准备文件等同于已经发布或验证成功。

## 部署与贡献

- 使用与配置：[README.md](README.md)
- 贡献约定：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全边界与私密报告：[SECURITY.md](SECURITY.md)
- 自托管数据处理：[PRIVACY.md](PRIVACY.md)

公开实例由部署者负责 HTTPS、访问管理、备份、监控和隐私联系渠道。公司或第三方模型服务的使用授权由部署者自行确认，源码许可证不授予任何模型服务的调用权限。
