# AniBT Publish 开发指南

本指南适用于整个仓库。AniBT Publish（ABP）是面向动画资源的桌面发布客户端。优先验证 Windows，同时保持 macOS 和 Linux 可编译。涉及平台差异时，先查当前 `go.mod` 对应版本的 [MyGo 文档](https://mygo.run/zh/docs) 和模块源码。

## 工作环境

- 使用 Node.js 24、npm 和 Go。Go 工具链与 MyGo CLI 版本由 `go.mod` 固定，前端依赖使用 `package-lock.json`。升级 MyGo 时同步核对 `mygo-runtime` 的版本并重新生成绑定。
- 在本机 Windows 环境默认使用 `C:\msys64\usr\bin\bash.exe`。调用 `exec_command` 时显式指定该 shell 和 `login: true`，保留 `CHERE_INVOKING=1`、`MSYS2_PATH_TYPE=inherit`。命令内使用 `/c/...`、`/d/...` 路径，工具的 `workdir` 使用 Windows 绝对路径。仅在需要 PowerShell 专用 API 或用户指定时使用 PowerShell。
- 首次安装执行 `npm ci`。`npm run dev` 启动完整桌面应用，`npm run dev:web` 只启动 Vite。窗口、文件、会话等功能需要在桌面应用内验证。
- `scripts/go.mjs` 优先使用 PATH 中的 Go，也会查找 `~/.local/go/bin`。终端找不到 `go` 时可执行 `node scripts/go.mjs version` 检查工具链。
- 修改前查看 `git status --short`，保留用户已有改动。不要把 `build/`、`dist/`、`.mygo/`、本机数据、调试日志或凭据加入版本控制。

## 代码入口

| 要改的功能 | 首先查看 |
| --- | --- |
| 应用启动、单实例、窗口关闭、服务绑定与调用权限 | `main.go` |
| 登录页、仪表盘、浮层的创建、定位、可见性与销毁 | `webview.go`、`src/renderer/src/lib/web.ts` |
| 配置读写、敏感字段、数据目录切换 | `storage.go`、`src/shared/store-doc.ts`、`src/renderer/src/stores/app.ts` |
| HTTP 请求、代理、账号会话与 Cookie | `network.go`、`sessions.go` |
| 种子字节、上传请求、发布结果与重试 | `torrents.go`、`publish.go`、`src/renderer/src/lib/services.ts`、`src/renderer/src/stores/publish.ts` |
| 文件名识别、字幕、模板、站点规则与数据模型 | `src/shared/` |
| 路由、页面、公共组件、翻译与样式 | `src/renderer/src/` 下的 `router/`、`views/`、`components/`、`i18n/`、`styles/` |
| 资源、构建入口、产物和自动化 | `mygo.json`、`vite.config.ts`、`package.json`、`.github/workflows/release.yml` |

## 修改 Go 与前端接口

1. 在 Go 服务中定义方法、参数和返回类型，明确 JSON 字段名。新增服务要在 `main.go` 的 `mygo.Bind` 注册。只有需要向页面开放的方法才导出。
2. 运行 `npm run typecheck` 生成绑定并检查 Vue 与 TypeScript。`src/renderer/src/mygo.ts` 由工具生成，禁止手改。只需生成时执行 `node scripts/go.mjs tool mygo generate`。
3. 在 `src/renderer/src/lib/bridge.ts` 维护主页面的 `window.api`。业务逻辑放入 `lib/services.ts` 或 `lib/web.ts`，同步核对 `src/shared/types.ts` 中对应的模型和接口。修改事件时同时检查订阅和取消订阅。
4. 变更 Go 文件后用 `gofmt` 格式化。窗口和视图操作放在 `mygo.RunOnMain` 中。网络、文件复制、密钥派生及等待页面响应的操作应在主线程外执行。

## 数据与凭据

- `AppData` 的默认值和清洗逻辑集中在 `src/shared/store-doc.ts`。添加字段时同时考虑缺失值、空值、损坏输入、保存后重读和已有配置的兼容性。用户主动清空的字段不要在下次加载时自动补回。
- `config.json` 存放普通配置。站点 API Key、Token、账号密码、Cookie 和 User-Agent 由 `storage.go` 拆入 `secrets.json`。自定义代理认证信息现存于 `config.json`，因此两个文件都要按敏感数据处理。日志、错误提示和测试输出不得包含真实凭据或完整请求头。
- 保持 scrypt、AES-256-GCM、密文封装及字段键名兼容。涉及加解密时，用 `storage_test.go` 和 `src/shared/secrets-crypto.ts` 做双向读写测试，覆盖密文篡改和异常输入。`src/reference/` 与 `src/shared/secrets-crypto.ts` 仅用于测试，避免将 Node 专用模块引入页面。
- 保存和切换目录共用串行队列。保持保存前合并实时会话、临时文件原子替换和关闭窗口前提交待保存数据的行为。不要让较早的自动保存覆盖较新的设置。
- 默认数据目录由 `defaultDirectory()` 决定。`data-location.json` 固定保留在默认目录。切换时只接受用户选中的空目录，拒绝父子目录、链接及特殊文件。复制并校验配置、密文和 `pending-torrents/` 后再更新定位文件，保留源文件。

## 界面和状态

- 使用 Vue 3、TypeScript、Pinia、Vue Router、vue-i18n、Tailwind CSS 和 reka-ui。优先复用 `components/ui/`。界面文案同步更新 `zh-CN`、`zh-TW` 和 `en`，保持翻译键与占位符一致。
- `stores/app.ts` 管理持久化配置，`stores/publish.ts` 管理发布队列及跨页面保留的选项。子组件通过事件更新父级，或按 ID 从 store 取得当前条目。替换对象后，重新按 ID 查找，避免继续修改旧引用。
- 传递响应式配置和发布参数时用 `toPlain()` 转成普通对象。种子字节保留为 `Uint8Array`，在服务边界编码。`src/shared/` 中由 Node 直接执行的 TypeScript 只使用可擦除语法。
- 保留无边框自绘标题栏，交互控件使用 `.app-no-drag`。默认浅色，主背景为 `#fafafa`，深色为 `#191a1b`。主题色、字体和语言要同步到独立菜单。
- `App.vue` 的 `TooltipProvider` 需覆盖整棵组件树。Markdown 编辑器统一通过 `UiMarkdownEditor.vue` 使用，保留 `vite.config.ts` 中的语言数据别名和主页面、菜单两个构建入口。

## WebView 与登录

- 通过 `mygo.CallerPage` 核实调用方。主页面使用本地服务，独立菜单只允许 `Desktop.MenuReply`。远程页面使用 `Untrusted`，禁止向远程页面暴露本地 API、配置或发布凭据。
- 内嵌网页跟随系统代理，不向 WebView 注入自定义代理。Go HTTP 请求通过 `Network.Apply` 处理系统、直连和自定义代理。处理重定向时核对目标主机，避免认证信息跨站传递。
- AniBT 网页账号和发布组凭据分开管理。网页登录由用户完成站点原生验证，仅在 `/api/auth/get-session` 同时返回有效的用户与会话 ID 时确认成功。取消或离开登录页时销毁临时视图，忽略过期异步回调。
- 保留 Windows 下维持会话的独立 WebView。关闭最后一个业务视图后仍需保留会话 Cookie。验证时覆盖切换模式、切换语言、关闭仪表盘和退出保存。
- 仪表盘随内容区定位，离开路由时隐藏并缓存 15 分钟，切换本地模式、退出登录或关窗时销毁。菜单使用独立视图，按请求 ID 处理就绪、测量、显示和关闭事件。不要通过隐藏网页或截图实现菜单遮盖。
- AniBT 由路径决定页面语言。简体无前缀，繁体使用 `/zh-hant`，英文使用 `/en`。同时更新 `PARAGLIDE_LOCALE` 为 `zh`、`zh-Hant` 或 `en`。切换时保留子页、查询参数和片段，登录页的 `redirectTo` 也要同步。重复选择同一语言或调整主题无需重新加载网页。

## 发布规则

- 默认走 AniBT 发布，用户可切换本地直发。两种模式的记录分开显示。预览结果读取 `previewUrl`，正式发布读取 `result.releaseId`。请求字段与响应解析分别检查 `publish.go`、`src/shared/publish-validate.ts` 和 `src/shared/publish-response.ts`。
- 只规范化上传副本中的 tracker，保留种子 `info` 字典的原始字节。用原始字节计算 SHA-1，重试时保持相同的 info hash。不要改写用户选择的源文件。
- 本地直发按站点顺序执行，单站异常只影响本站结果。保留成功结果和可重试的归档，重试只提交用户选中的站点。使用 `src/shared/local-publish.ts` 维护串行与错误隔离逻辑。
- 简介源数据始终保存 Markdown。AniBT 和 Nyaa 使用 Markdown，蜜柑使用 BBCode，动漫花园、两个 AcgnX 站点及萌番组使用 HTML，ACG.RIP 使用 `[markdown]` 包裹。转换集中在 `src/shared/description-format.ts`。
- Nyaa 直发使用 Basic Auth，检查指定 tracker。蜜柑链接使用 info hash，番剧匹配优先核对 bgm.tv 条目 ID。动漫花园获取验证码和提交登录要复用会话，身份查询与上传使用同一主机，保留个人身份 `0`。找不到指定发布身份时提示用户，不自动替换。
- 字幕语言顺序统一由 `sortLanguages()` 处理。模板变量匹配忽略大小写，未知变量保留原文。修改识别、模板、站点响应或种子解析时，在 `scripts/run-checks.mjs` 补充正常输入和边界用例。

## 验证与交付

按改动范围执行检查。自动化测试使用临时目录和模拟数据，不读写用户的实际配置，不向真实站点提交登录、发布或删除请求。手动离线调试时同时设置 `ABP_OFFLINE=1` 和指向独立临时目录的绝对路径 `ABP_DATA_DIR`。仅设置离线模式仍会读写默认数据目录。

| 改动范围 | 验证命令 |
| --- | --- |
| 前端、共享逻辑或接口 | `npm run typecheck`、`npm run lint`、`npm test` |
| Go 服务、存储和请求构造 | `node scripts/go.mjs vet .`、`node scripts/go.mjs test -count=1 .` |
| Windows 窗口、会话或打包 | 依次运行 `npm run pack:win`、`npm run smoke`、`npm run probe` |
| macOS 和 Linux 交叉编译 | `npm run build -- -platform darwin/universal,linux/amd64 -skip-dmg` |

`smoke` 检查空目录首次启动，`probe` 检查带有模拟数据的桌面交互。两者默认启动 `build/windows-amd64/AniBT Publish.exe`，改动代码后要先重新打包。交付时列出实际执行的检查、产物路径和未验证的环境，区分交叉编译、真机运行与线上验证。
