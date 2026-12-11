# 备份与恢复

这份备份保护整个自托管实例：账号与密码、私有作品、作品集、协作内容与权限，以及每个账号保存的模型配置。界面里的作品导出不能替代实例备份。

## 先记住三件事

1. 使用在线备份命令，不要直接复制运行中的 `flowline.sqlite`；最新内容可能仍在 WAL 文件里。
2. 一份完整备份包含同名的 `.sqlite`、`.sqlite.model-config-key` 和 `.sqlite.manifest.json`。三者一起保存，保持文件名不变。尚未生成模型密钥的旧实例可能只有数据库和清单。
3. 恢复到一个**不存在的新目录**，验证后再切换实例。恢复命令拒绝覆盖正在使用的数据，也不接受现有空目录。

密钥文件可以解开备份内的模型凭据，因此备份应与原数据库一样私密。脚本创建的文件权限为 `600`、新目录为 `700`。校验清单可发现损坏或配错文件，不是加密或数字签名；异地存储请使用自己信任且有访问控制的位置。

## 手动备份与校验

以下 Compose 命令默认从源码目录执行。离线安装包目录先执行 `export FLOWLINE_IMAGE="flowline:$(cat VERSION)-$(cat PLATFORM)"`，并在 `docker compose` 后带上 `-f compose.yaml -f runtime.yaml`（如已有 runtime.yaml）；自定义项目还需带 `-p 项目名`。也可用 `docker exec 容器名 node scripts/backup.mjs --json` 操作运行实例。

在运行实例对应的 Compose 目录执行：

```sh
docker compose exec -T app node scripts/backup.mjs --json
```

成功只向标准输出写一行 JSON，字段 `database`、`key`、`manifest` 是容器内绝对路径；`key` 在旧实例没有密钥时为 `null`。失败写标准错误并返回非零退出码。普通的 `node scripts/backup.mjs [目标.sqlite]` 仍然可用，且不会覆盖已有文件。

命令会生成一致的独立 SQLite 快照，检查数据库完整性与外键、校验迁移版本、验证密钥确实能解开模型配置，然后最后写入包含版本、大小和 SHA-256 的清单。缺少清单的中断备份不会被当作新格式的有效备份。

把 JSON 中列出的文件全部复制到宿主机，示例路径请替换为本次实际输出：

```sh
mkdir -m 700 -p ./saved-backups
docker compose cp app:/app/data/backups/flowline-实际时间.sqlite ./saved-backups/
docker compose cp app:/app/data/backups/flowline-实际时间.sqlite.model-config-key ./saved-backups/
docker compose cp app:/app/data/backups/flowline-实际时间.sqlite.manifest.json ./saved-backups/
```

有 Node.js 24 或更高版本及项目源码的机器，可以独立验证复制后的文件：

```sh
node scripts/backup-set.mjs /绝对路径/saved-backups/flowline-实际时间.sqlite
```

不需要安装新服务。校验不会启动应用、执行迁移或向模型服务发请求。

## 每天备份，保留最近 14 份

已有运行容器中可以直接执行：

```sh
docker compose exec -T app node scripts/backup-rotate.mjs /app/data/backups --keep 14
```

只有本次新备份完整写入且验证成功后，才清理超过保留数的旧备份。清理范围仅限本脚本命名规则下、清单及数据库/密钥全部有效的备份；不认识的文件、中断备份、损坏备份均保留，并在 JSON 的 `skipped` 中列出不通过验证的清单。不要在这里放其他业务文件。

只存在 Docker 数据卷中的备份不能抵抗主机或磁盘损坏。要让定时任务直接写到宿主机备份磁盘，在 Compose 增加一个挂载，例如新建 `compose.backup.yaml`：

```yaml
services:
  app:
    volumes:
      - /srv/flowline-backups:/backups
```

先创建宿主机目录并让容器的 `node` 用户（UID/GID `1000:1000`）可写。在 Linux 上可由管理员运行 `install -d -m 700 -o 1000 -g 1000 /srv/flowline-backups`。目录不能是符号链接。应用新增挂载需要一次 `docker compose -f compose.yaml -f compose.backup.yaml up -d`；原数据卷保持原样。使用离线安装包时，先按前文导出 `FLOWLINE_IMAGE`，命令还需包含已生成的 `-f runtime.yaml`（如有），保留已有配置。增加自定义挂载后，自动升级入口会拒绝非标准挂载；请保留所有 Compose 覆盖文件并按手动升级步骤操作。

手动先成功执行一次：

```sh
docker compose -f compose.yaml -f compose.backup.yaml exec -T app node scripts/backup-rotate.mjs /backups --keep 14
```

然后在有 Docker 权限的服务账号的 crontab 中添加每天凌晨 3 点的任务；路径、Compose 参数替换为安装目录中的实际值：

```cron
0 3 * * * cd /srv/flowline && docker compose -f compose.yaml -f compose.backup.yaml exec -T app node scripts/backup-rotate.mjs /backups --keep 14 >> /srv/flowline-backup.log 2>&1
```

确认定时任务的 `PATH` 能找到 Docker。查看日志中最近的成功时间，并把该宿主机目录纳入已有的异地备份工具。例如使用 SSH 的 `rsync -a /srv/flowline-backups/ backup-host:/备份目录/`，不使用 `--delete`；异地文件也用 `backup-set.mjs` 再校验。备份任务成功不代表异地同步成功，应分别检查两者的退出码。

如果进程异常退出留下 `.flowline-backup.lock`，下一次任务会停止并提示。先确认没有备份进程在运行，再只移除这个锁文件后重试。不要删除其他文件来“修复”校验失败。

## 恢复到新实例

源码环境下，选择与备份兼容的 Flowline 版本，执行：

```sh
node scripts/restore.mjs /绝对路径/备份.sqlite /绝对路径/新的-data目录
FLOWLINE_DATA_DIR=/绝对路径/新的-data目录 PORT=4180 FLOWLINE_PUBLIC_ORIGIN=http://localhost:4180 npm start
```

恢复命令先验证清单、文件大小与校验和、数据库完整性、迁移历史和密钥配对，再把文件写入新目录。复制过程也重新计算校验和，防止源文件在恢复中途改变。任何现有目标目录、符号链接文件、错配密钥、未知/修改过的迁移均会拒绝；不会自动删除旧数据。应用首次启动会按正常流程补齐兼容的新迁移。

只有 Docker 的机器可以用已加载的发布镜像恢复。下面的镜像名替换为安装包中的实际版本和架构；`recovery-stage` 是专门用于这次恢复的空父目录，不是原实例的数据目录：

```sh
mkdir -m 700 ./recovery-stage
docker run --rm --user 0:0 --network none --read-only \
  -v "$PWD/saved-backups:/backup:ro" -v "$PWD/recovery-stage:/restore" \
  flowline:版本-架构 node scripts/restore.mjs /backup/备份.sqlite /restore/data
```

恢复后让容器 UID/GID `1000:1000` 拥有 `recovery-stage/data`，用同版本镜像、独立端口和该目录作为 `/app/data` 启动验证实例。使用原来的账号密码登录，检查私有作品、作品集、协作读写权限以及模型设置，再确认一次保存和重启。若模型地址依赖额外允许列表或外部代理，需要同时恢复安装配置；数据库备份不包含宿主机、反向代理、环境变量或 TLS 证书。

确认验证实例正确后，再安排停写并切换生产数据挂载。不要让两个可写实例共同使用同一个 SQLite 目录，不要在有人编辑时用旧备份覆盖新数据。升级前的原数据卷与宿主机备份应继续保留，直到新版本验收完成。

Flowline `1.2.2` 及更早版本生成的备份没有清单，可显式加 `--legacy`：

```sh
node scripts/backup-set.mjs /绝对路径/旧备份.sqlite --legacy
node scripts/restore.mjs /绝对路径/旧备份.sqlite /绝对路径/新的-data目录 --legacy
```

旧格式仍检查数据库完整性、版本兼容性和密钥配对；无法验证历史文件在复制前是否已被修改。`--legacy` 只允许缺少清单，已经存在但损坏或不匹配的清单仍然报错。

## 一条命令做恢复演练

```sh
node scripts/restore-drill.mjs
```

演练不接收生产目录参数，全部使用临时数据和本地模拟模型服务，结束后自行清理。它真实执行注册与保存、在线备份、删除原测试目录、恢复到新目录、启动新服务，并检查：

- 三个账号使用原密码重新登录。
- 流程图、思维导图与私有空间隔离。
- 作品集、归类与保存版本。
- 协作图内容、拥有者/只读权限和拒绝越权修改。
- 原个人模型凭据可以解密，并完成一次本地模拟调用。
- 恢复后继续编辑，重启后仍保存正确。

成功输出 `ok: true` 和每项检查，失败退出码非零。这是发布回归演练；你自己的备份仍应按上面的新实例流程定期抽样恢复。
