# ABP-mygo

AniBT Publish 的 [MyGo](https://mygo.run/zh/docs) 桌面版。基于 [Electron 版 ABP](https://github.com/smzase/ABP/tree/385a8e90f2e5e2e820c9652c31f51c194ef04373) 迁移，沿用 Vue 3 界面、模板、字幕识别规则和三种界面语言。Go 负责窗口、文件、网络请求、浏览器会话与发布。

主发布模式支持 AniBT 发布、预览、删除和状态查询。本地直发支持 AniBT、蜜柑计划、Nyaa、动漫花园、末日动漫、AcgnX、萌番组和 ACG.RIP。各站按顺序提交，可以从记录页单独重试失败的站点。网页验证由用户在站点原始页面完成。

## 从 Electron 版切换

先退出另一个版本。两版共用数据文件，同时写入可能覆盖刚修改的配置。首次切换前建议备份整个数据目录。

| 平台 | 默认目录 |
| --- | --- |
| Windows | 系统“文档”文件夹下的 `AniBT Publish` |
| macOS | `~/Library/Application Support/AniBT Publish` |
| Linux | `$XDG_CONFIG_HOME/anibt-publish`，未设置时为 `~/.config/anibt-publish` |

程序读取 `data-location.json` 指向的自定义目录。设置 → 其他可以将 `config.json`、`secrets.json` 和 `pending-torrents` 迁移到空目录，校验副本后才切换，保留原目录。迁移后请让两个版本都通过原来的默认目录读取定位文件。

账号、站点令牌和 Cookie 沿用 Electron 的 scrypt 和 AES-256-GCM 格式。派生密钥使用应用内固定口令，有文件和程序的人可以解密。请保护好备份。自定义代理的认证信息沿用旧配置格式，保存在 `config.json`。内嵌网页使用系统代理，Go 接口请求支持系统、直连和自定义 HTTP、HTTPS、SOCKS5 代理。系统 WebView 使用独立的浏览器资料目录，站点可能要求重新验证。

## 开发

使用 Node.js 24、npm 和 Go 1.27.3。Go 工具链和 MyGo 版本由 `go.mod` 指定。Windows 需要 WebView2 Runtime，macOS 使用系统 WebKit，Linux 需要 WebKitGTK。npm 脚本优先使用 PATH 中的 Go，也会查找 `~/.local/go/bin`。

```sh
npm ci
npm run dev
```

`src/renderer/src/lib/bridge.ts` 将前端调用映射到 Go 服务。`src/renderer/src/mygo.ts` 由 MyGo 生成。`src/reference` 与 `src/shared/secrets-crypto.ts` 仅供 Node 兼容性测试使用。

## 验证与打包

```sh
npm run typecheck
npm run lint
npm test
npm run pack:win
npm run smoke
npm run probe
```

`smoke` 和 `probe` 在 Windows 启动打包后的应用，使用临时目录、模拟账号和离线网页，退出后清理。前者检查首次启动，后者检查旧配置导入、加密回写、种子解析、失败重试、登录取消、仪表盘和独立菜单。Go 测试在内存中检查八站请求和文件内容。测试不会实际发布、删除站点资源或完成真实账号认证。

| 命令 | 默认输出 |
| --- | --- |
| `npm run pack:win` | `build/windows-amd64/` 下的独立程序和 NSIS 安装包 |
| `npm run pack:mac` | `build/darwin-universal/` 下的通用 `.app`，在 macOS 上可生成 DMG |
| `npm run pack:linux` | `build/linux-amd64/` 下的程序、tar.gz、DEB 与 RPM |

跨平台编译示例为 `npm run build -- -platform darwin/universal,linux/amd64 -skip-dmg`。macOS 分发签名、公证和 DMG 打包需要相应的构建环境。

在 GitHub Actions 手动运行 Build Artifacts 后，可按平台和架构直接下载单个文件，无需解压。Windows 提供独立程序和安装包，macOS 提供通用 DMG，Linux 提供独立程序、DEB 和 RPM。Linux 独立程序下载后需用 `chmod +x` 授予执行权限。

调试时可用绝对路径 `ABP_DATA_DIR` 指定独立数据目录。`ABP_OFFLINE=1` 禁止服务请求并用静态页面测试仪表盘和登录取消，建议配合临时目录使用。Windows 可用 `ANIBT_DISABLE_GPU=1` 禁用 WebView2 硬件加速。`ABP_DEBUG=1` 将启动与崩溃日志写到系统临时目录下的 `abp-crash.log`。
