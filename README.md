# ABP-mygo

AniBT Publish 是面向动画资源的桌面发布客户端，使用 [MyGo](https://mygo.run/zh/docs) 和 Vue 3，支持简体中文、繁体中文和英文。Go 负责窗口、文件、网络请求、浏览器会话与发布。

主发布模式支持 AniBT 发布、预览、删除和状态查询。本地直发支持 AniBT、蜜柑计划、Nyaa、动漫花园、末日动漫、AcgnX、萌番组和 ACG.RIP。各站按顺序提交，可以从记录页单独重试失败的站点。网页验证由用户在站点原始页面完成。

番剧模板中的蜜柑 ID 可按名称搜索，也可从「当季番剧」选择。番剧和字幕组搜索会合并蜜柑 Public API v1 的资源结果与原有目录，按 ID 去重；发布组仍通过独立目录查询。公开查询不需要 Token，v1 主站网络异常或返回 5xx 时会尝试 `mikanime.tv` 镜像。直发仍使用原发布接口和 `MikanHash` Token，发布凭据不会发送到镜像。

## 数据与兼容性

可与 [ABP](https://github.com/smzase/ABP/tree/385a8e90f2e5e2e820c9652c31f51c194ef04373) 共用配置和数据。首次切换前建议备份整个数据目录，并先退出另一个版本，避免同时写入覆盖配置。

| 平台 | 默认目录 |
| --- | --- |
| Windows | 系统“文档”文件夹下的 `AniBT Publish` |
| macOS | `~/Library/Application Support/AniBT Publish` |
| Linux | `$XDG_CONFIG_HOME/anibt-publish`，未设置时为 `~/.config/anibt-publish` |

Windows 会跟随系统“文档”文件夹的重定向。若该位置没有数据，而 `%USERPROFILE%\Documents\AniBT Publish` 下有旧数据，则继续使用旧位置。两处都有数据时优先使用系统“文档”，不会合并两处文件。

程序读取默认目录中的 `data-location.json` 定位自定义目录。在“设置 → 其他”中选择空目录即可复制 `config.json`、`secrets.json` 和 `pending-torrents/`。副本校验成功后才更新定位文件，源文件仍保留。不要选择链接目录或原目录的父子目录。

配置无法解析、发布组结构异常或密文损坏时，程序会先为现有配置和密文保留带相同 `.broken-时间戳.json` 后缀的备份。恢复前请退出程序，另行备份当前文件，再按时间戳配对检查。未能匹配发布组的密钥仍保留在密文中。

账号、站点令牌和 Cookie 使用 scrypt 和 AES-256-GCM 存放在 `secrets.json`。派生密钥使用应用内固定口令，有文件和程序的人可以解密。自定义代理的认证信息保存在 `config.json`，请妥善保护这两个文件及其备份。内嵌网页使用系统代理，Go 接口请求支持系统、直连和自定义 HTTP、HTTPS、SOCKS5 代理。系统 WebView 使用独立的浏览器资料目录，站点可能要求重新验证。

## 开发

使用 Node.js 24、npm 和 Go 1.27.3。Go 工具链和 MyGo 版本由 `go.mod` 指定。Windows 需要 WebView2 Runtime，macOS 使用系统 WebKit，Linux 需要 GTK 4.14 或更高版本和 WebKitGTK 6.0。npm 脚本优先使用 PATH 中的 Go，也会查找 `~/.local/go/bin`。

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

`npm test` 检查共享规则、登录和语言切换时序、配置双向读写、目录迁移及八站请求。`smoke` 和 `probe` 在 Windows 启动打包后的应用，使用临时目录、模拟账号和离线网页，退出后清理。前者检查首次启动，后者检查旧配置与异常 Cookie、拖放、批量发布与重试、删除模板后重读、登录取消、仪表盘语言与独立菜单。测试不会实际发布、删除站点资源或完成真实账号认证。

| 命令 | 默认输出 |
| --- | --- |
| `npm run pack:win` | `build/windows-amd64/` 下的独立程序和 NSIS 安装包 |
| `npm run pack:mac` | `build/darwin-universal/` 下的通用 `.app`，在 macOS 上可生成 DMG |
| `npm run pack:linux` | `build/linux-amd64/` 下的程序、tar.gz、DEB 与 RPM |
| `npm run appimage` | 使用当前 Linux 架构已编译的程序，在同一输出目录生成 `.AppImage` |

跨平台编译示例为 `npm run build -- -platform darwin/universal,linux/amd64 -skip-dmg`。macOS 分发签名、公证和 DMG 打包需要相应的构建环境。

在 Linux 上生成 AppImage 需要 `curl` 和 `squashfs-tools`。先在 x86_64 上运行 `npm run pack:linux`，或在 aarch64 上运行 `npm run build -- -platform linux/arm64`，然后运行 `npm run appimage`。脚本会下载并校验固定版本的 AppImage 运行时，打包后解出并比对程序。AppImage 仍使用系统的 GTK 和 WebKitGTK。

在 GitHub Actions 手动运行 Build Artifacts 后，可按平台和架构直接下载单个文件，无需解压。Windows 提供独立程序和安装包，macOS 提供通用 DMG，Linux 提供独立程序、AppImage、DEB 和 RPM。Linux 独立程序和 AppImage 下载后需用 `chmod +x` 授予执行权限。

## 离线调试

同时设置 `ABP_DATA_DIR` 为独立临时目录的绝对路径、`ABP_OFFLINE=1` 禁止服务请求并使用静态网页。只设置离线模式仍会读写真实配置。Windows 可用 `ANIBT_DISABLE_GPU=1` 禁用 WebView2 硬件加速。

崩溃和渲染进程退出信息写入 MyGo 应用日志目录（`PathLogs`）下的 `abp-crash.log`。指定绝对路径 `ABP_DATA_DIR` 时日志也写入该隔离目录。设置 `ABP_DEBUG=1` 可额外记录启动平台和 GPU 禁用开关。
