# AniBT Publish · Claude Code 工作指南

@AGENTS.md

仓库的开发约定统一维护在 [AGENTS.md](./AGENTS.md)。如果当前工具未自动展开上面的导入，请在修改代码前读取该文件。

## 快速开始

先用 `git status --short` 确认已有改动。首次安装使用 `npm ci`，启动桌面应用使用 `npm run dev`。本机 Windows 默认使用 MSYS2 Bash，环境与路径约定见 `AGENTS.md`。

## 按问题定位

- **页面调用失败**　从 `src/renderer/src/lib/bridge.ts` 找到调用入口，核对 Go 方法、`main.go` 的注册和调用方权限。运行 `npm run typecheck` 更新绑定，避免手改生成的 `mygo.ts`。
- **设置丢失或账号无法恢复**　依次检查 `stores/app.ts` 的保存时机、`lib/bridge.ts` 的串行队列、`lib/web.ts` 的会话合并和 `storage.go` 的文件读写。只使用模拟凭据和临时目录复现。
- **仪表盘空白、遮挡或菜单失效**　对照 `AnibtDashboardView.vue` 的内容区尺寸、`webview.go` 的视图状态、`lib/web.ts` 的事件和 `DashboardMenu.vue` 的测量回执。检查路由切换后是否仍有旧请求回调。
- **发布失败或重试异常**　从 `stores/publish.ts` 或 `RecordsView.vue` 跟到 `lib/services.ts`，再检查 `publish.go` 的站点字段、`network.go` 的请求和 `torrents.go` 的归档。用本地样本复现，避免发送真实发布请求。

以上前端短路径均相对于 `src/renderer/src/`，页面组件位于 `views/`。

## 提交结果前

根据改动运行 `npm run typecheck`、`npm run lint`、`npm test`。涉及桌面交互时先运行 `npm run pack:win`，再运行 `npm run smoke` 和 `npm run probe`。说明修改了什么、如何验证，以及哪些平台或线上行为尚未验证。
