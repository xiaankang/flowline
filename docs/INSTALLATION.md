# 安装与升级

**在自己的电脑上画图**，请直接看 [Windows 和 macOS 桌面版安装指南](../desktop/README.md)。Windows x64 下载 `.exe`，Mac 下载适合自己芯片的 `.dmg`。Windows 包未签名，Apple 芯片和 Intel 两个 Mac 包均未公证。升级桌面版前先导出作品备份并退出应用。桌面版自带运行环境。

**加入已有团队**，请在浏览器访问团队站点，或在桌面版选择「文件 → 连接团队服务器」。本机账号与团队账号独立，移动作品可通过 Flowline JSON 导出、导入。

**搭建团队站点**，请按下文安装或升级 Docker 实例。可在个人电脑或服务器上运行，无需另装数据库或 Node.js。

## 首次安装

1. 安装 Docker Desktop，或 Docker Engine 与 Compose **2.24.4 以上**。
2. 打开 [GitHub Releases](https://github.com/xiaankang/flowline/releases/latest)，下载安装包及同名 `.sha256` 文件。Apple Silicon 和 ARM Linux 选择 `linux-arm64`；Intel / AMD 选择 `linux-amd64`。macOS 通过 Docker 的 Linux 容器运行。
3. 在下载目录校验并解压。以下以 v1.7.0、ARM 为例，命令中的版本号须与所下载的文件一致。

   ```sh
   shasum -a 256 -c flowline-v1.7.0-linux-arm64.tar.gz.sha256
   tar -xzf flowline-v1.7.0-linux-arm64.tar.gz
   cd flowline-v1.7.0-linux-arm64
   sh flowline.sh install
   ```

   Linux 也可以用 `sha256sum -c`。安装时会再次校验包内文件、镜像平台和版本提交。镜像已在包中，不需要从镜像仓库拉取，也没有默认账号。

4. 打开 [http://localhost:4173](http://localhost:4173)，按首次初始化页面创建管理员。初始化口令：

   ```sh
   docker exec flowline-local-app-1 cat /app/data/setup-token
   ```

   后续用户注册即可使用，不需要审批。画图说明见[用户手册](USER_GUIDE.md)。

需要其他端口时，在首次安装使用 `FLOWLINE_PORT=4188 sh flowline.sh install`。多实例使用不同的 `FLOWLINE_PROJECT` 和端口，并在以后每次操作时保持同一项目名。默认仅监听本机，公网部署仍需 HTTPS 反向代理和正确公开地址，参见[安全部署](../SECURITY.md#部署边界)。

## 升级已有实例

下载并校验新版本包，在新版本目录执行：

```sh
sh flowline.sh upgrade
```

升级会查找同一 Compose 项目的应用，检查原数据卷和端口，将原有应用环境配置写入权限受限的 `runtime.yaml`，保留原端口、公开地址和服务端模型配置。随后在线备份数据库与模型密钥，拷到宿主机并校验成功后才替换容器。默认项目名为 `flowline-local`，也适用于此前源码 Compose 的默认安装。

升级前先让正在编辑的人确认“已保存”，升级期间不要继续编辑。备份反映备份时已提交的内容；备份完成后到容器替换之间的新增写入不会出现在该备份里。浏览器升级后刷新一次。

备份默认在新版本目录旁的 `flowline-backups/upgrade-时间-随机值/`；可用 `FLOWLINE_BACKUP_DIR=/绝对路径` 更换位置。其中包含数据库、密钥（如有）、校验清单（新版本备份）、原配置和旧镜像 ID。旧版本没有清单时会使用明确的旧备份兼容校验；有清单但损坏的备份不会被跳过。不要把这些文件上传到 GitHub。

备份失败时不会重建旧容器。新容器启动失败时，数据卷和备份会保留，脚本退出非零并提示日志入口；不会擅自回滚数据库。非标准挂载或非回环端口需要按自己的部署方式手动升级，脚本会在替换前拒绝。

`runtime.yaml` 保存升级时的实际环境配置，后续命令会加载它。修改服务端环境时，同时更新这个文件并按 Compose 规则将值里的 `$` 写成 `$$`；普通用户的模型配置直接在产品界面修改。首次安装可使用版本目录中的 `.env.local`。配置文件与备份都应限制读取权限。

## 状态、日志与日常维护

在当前版本目录执行：

```sh
sh flowline.sh status
sh flowline.sh logs
docker exec flowline-local-app-1 node scripts/diagnose.mjs
docker exec flowline-local-app-1 node scripts/backup.mjs
```

自定义项目请替换容器名。出现保存、AI 或协作错误时，记录界面上的请求编号，按[故障定位](DIAGNOSTICS.md)查日志。定时离机备份、保留策略和恢复演练见[备份与恢复](BACKUP.md)。自动升级备份不能代替平时的备份。

## 回退与源码安装

先保留失败现场和当前数据卷。旧版本镜像、旧版应用与升级前备份应一起保留；恢复到新目录 / 新数据卷，使用匹配版本验证账号、作品与权限后，再计划切换。不要用旧代码直接打开已经迁移过的数据库。恢复时不得覆盖运行中的库，具体操作见[恢复步骤](BACKUP.md)。

源码安装仍支持 `docker compose up -d --build --wait`。需要固定源码版本时，在单独目录检出对应 Release 标签再构建；已有源码安装升级前先完成备份。默认数据在 `flowline-local_flowline-data`，重新创建容器会保留它，**不要执行 `docker compose down -v` 删除正在使用的实例**。

## 安装包验证范围

Release 只从通过自动检查的 main 提交创建。CI 分别在原生 amd64、arm64 Linux runner 构建包、安装、创建合成账号与私人/协作数据、再次升级并读回会话、作品、作品集和成员权限。包内记录版本、提交、可移植镜像指纹和 SHA-256；发布时再次校验包内容及 GitHub 返回的资产摘要。

v1.7.0 之后，小版本和补丁版仅提供上述两种 Linux Docker 部署包。发布 `N.0.0` 大版本时，Windows x64、macOS arm64 和 macOS x64 桌面包也由[同一条 CI 工作流](../.github/workflows/ci.yml)检查。每个平台分别验证全新安装和从 v1.4.0 桌面版升级，使用临时账号和隔离数据，重启后读回作品。升级检查只下载使用旧安装包，保留原版本附件。

每个版本要求的安装包均须通过检查才可发布。具体结果见[对应提交的运行记录](https://github.com/xiaankang/flowline/actions/workflows/ci.yml)。这些检查覆盖默认配置，第三方代理、存储驱动和其他系统版本仍需按实际环境验证。

1.3.2 使用镜像内容与运行配置的规范化指纹，避免 Linux Docker 与 Docker Desktop 的本地 Image ID 表示不同而误拒绝同一个包。1.3.0 / 1.3.1 包遇到此提示时不会替换旧服务，请直接使用 1.3.2 或更新版本的包。
