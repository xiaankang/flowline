# 浏览器回归

在 Node.js 24 或更新版本运行：

```sh
npm ci
npx playwright install --with-deps chromium firefox webkit
npm run test:e2e
```

仅跑一个浏览器或打开浏览器调试：

```sh
npm run test:e2e -- --project=chromium
npm run test:e2e -- --project=chromium --headed
npx playwright show-report output/playwright/report
```

每个用例启动独立的真实 Node 服务、临时 SQLite 数据目录和随机回环端口。只通过 API 初始化测试管理员，普通用户注册、作品写入、邀请、权限调整和模型配置都通过页面完成；只读 API 用于检查持久化。不会连接现有 4173 服务、读取 `.env.local`、复用用户账号或使用真实模型密钥。用例结束关闭服务并删除自己创建的临时目录。

三个浏览器运行相同的主流程：

- 注册后的空工作台、密码眼睛按钮、保存刷新、退出的短提示及未登录访问拦截。
- 缩放、连续绘图、快捷键组合、右键、同账号跨标签粘贴和取消组合。
- 思维导图的子主题/同级主题、原位改字、折叠/展开及保存刷新。
- 两个独立浏览器上下文的账号邀请、双向编辑、只撤销自己的改动、成员降级为只读、私人原件隔离。
- AI 未配置引导、模型配置后保留输入、生成预览、确认创建、后续编辑及保存刷新。

AI 用例使用本机独立 HTTP 模拟模型，经过真实后端认证、模型配置和出站传输。固定回复明确标注为模拟数据，只验证请求和产品流程，不代表真实模型质量、可用率或计费验收。

失败自动保留截图、trace 和 HTML 报告到 `output/playwright/`（已被 Git 忽略）。套件不自动重试，不跳过失败用例；CI 应上传该目录作为失败证据。报告仅包含一次性测试账号，但仍不要当作用户数据备份。
