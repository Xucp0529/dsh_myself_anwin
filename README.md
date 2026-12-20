# DSH 安卓–PC 局域网远程工作台

在小米 15 上用独立自研的 Android App，通过同一局域网远程使用 Windows 电脑上的 DeepSeek Harness：查看会话、继续对话、处理审批，以及 P1 的文件/工作区/Git/模型能力。**只做局域网直连，不做任何公网中转或穿透。**

> 目录名 `pc_shouji_contact` 是历史名称；本项目不是通讯录或通用同步工具。

## 当前状态（2026-12-20）

设计已定稿为 [方案 v5](docs/安卓-PC局域网远程DSH方案.md)。已完成 **阶段 0A**（Android 协议内核 + Compose 骨架）、**阶段 1A**（独立 LAN-only 宿主内核）和 **阶段 1B**（Android 客户端网络与配对库）。

**Android（`android/`）**
- Gradle 多模块工程（Kotlin 2.0.21 / AGP 8.6.1 / Gradle 8.8 / JDK 17）。
- `android/protocol/`：纯 Kotlin 的协议 v2 内核（HKDF-SHA256、AES-256-GCM、AAD、规范串、HMAC-SHA256），**21 个 JUnit 测试通过**，逐字节对上上游 `test/e2ee-vectors.json`。
- `android/client/`：Kotlin/JVM 网络与配对库，解析二维码载荷、公开 health、v2 密封配对、加密状态/POST、吊销；**15 个 JUnit 测试通过**，其中 7 个会启动真实 Node 宿主进程并以回环临时端口验证跨语言互通。地址仅接受私网 IPv4 字面量（127/8 仅供测试），网络实现为不跟随重定向、绕过平台代理的 `HttpURLConnection`；依赖仅 `protocol` 与 `kotlinx-serialization-json`。
- `android/app/`：Compose 占位外壳，已依赖 `:client` 但仍未接线；`:app:assembleDebug` 构建成功，产出 `android/app/build/outputs/apk/debug/app-debug.apk`（仅 debug 签名）。尚无扫码/凭据持久化/业务界面，未申请 `INTERNET` 权限，也未开启明文 HTTP。

**独立宿主（`host/`，包名 `dsh-lan-host`）**
- 按用户要求**自己对着上游契约做一个**：独立 Node.js ESM 实现，零第三方运行依赖；**没有修改、引用或裁剪上游快照**。
- 已完成协议 v2 配对握手、每设备凭据（只存哈希）、加密请求/响应信封、±5 分钟时钟窗、非 GET 重放防护、私有 IP 校验与仅私网 IPv4 监听、端口自动换口/固定端口失败、票据配对后轮换、配对失败限流。
- 当前路由只有 `health`、`pair`、`status`、`ping`、`device-credential/revoke`；**还没接入 DSH 会话/审批/文件/工作区等业务能力，也没有 PC 面板、二维码渲染、mDNS 发现或防火墙自动化**。
- **63 项 Node 测试全部通过**：向量、存储、守卫、HTTP 完整配对闭环、端口冲突、票据轮换失败 fail-closed、启停竞态、CLI、无出站源码扫描。详见 [host/README.md](host/README.md)。
- 尚未在真实 DSH profile 或小米 15 真机上联调。

上游参考 `dsh-mobile-plugin-app-v0.5.201/` 保持 **0.5.206** 快照原样；它仍默认开启公用中转保底、监听 `0.0.0.0`/`::`，**不得当作 LAN-only 成品使用**。

## 仓库地图

| 路径 | 说明 |
| --- | --- |
| [docs/安卓-PC局域网远程DSH方案.md](docs/安卓-PC局域网远程DSH方案.md) | 已确认的需求/设计基线 v5（G1 + T1 + U-A + N2 + S1，Windows，Kotlin + Compose，首期 P0+P1） |
| [docs/superpowers/plans/2026-12-20-android-protocol-core.md](docs/superpowers/plans/2026-12-20-android-protocol-core.md) | 阶段 0A 实施计划与完成记录 |
| [docs/superpowers/plans/2026-12-20-host-lan-core.md](docs/superpowers/plans/2026-12-20-host-lan-core.md) | 阶段 1A 独立宿主内核实施计划 |
| [docs/superpowers/plans/2026-12-20-android-client-pairing.md](docs/superpowers/plans/2026-12-20-android-client-pairing.md) | 阶段 1B Android 客户端网络与配对闭环实施计划 |
| [host/README.md](host/README.md) | 独立 LAN-only 宿主的用法、已实现路由、边界与未完成项 |
| `host/` | 独立 `dsh-lan-host` 包（`lib/` + `bin/` + `test/`），不依赖上游源码 |
| [android/README.md](android/README.md) | Android 工程说明、工具链、构建/测试命令、边界 |
| `android/protocol/`、`android/client/`、`android/app/` | 协议 v2 Kotlin 库、网络/配对客户端库、Compose 占位外壳 |
| `dsh-mobile-plugin-app-v0.5.201/` | 上游 PC 宿主插件**只读参考快照**（0.5.206，非 Android 源码） |
| [dsh-mobile-plugin-app-v0.5.201/docs/mobile-api-contract.md](dsh-mobile-plugin-app-v0.5.201/docs/mobile-api-contract.md) | 移动端接口契约（协议 v2） |
| [dsh-mobile-plugin-app-v0.5.201/test/e2ee-vectors.json](dsh-mobile-plugin-app-v0.5.201/test/e2ee-vectors.json) | 跨端字节级测试向量（hex 存盘、线上 base64/base64url） |

## 快速验证

```powershell
# Android 协议库 + 客户端互通测试 + 占位 APK
$env:JAVA_HOME = 'C:\Program Files\BellSoft\LibericaJDK-17'
$env:ANDROID_HOME = 'D:\Android\sdk'
$env:GRADLE_USER_HOME = 'D:\gradle-home'
cd D:\project2\pc_shouji_contact\android
.\gradlew.bat :protocol:test :client:test
.\gradlew.bat :app:assembleDebug

# 独立 LAN-only 宿主（从仓库根目录，Node >= 22）
cd D:\project2\pc_shouji_contact
node --test --test-concurrency=1 host/test/*.test.js
node host/bin/dsh-lan-host.js init --address 192.168.0.101 --port 51887
node host/bin/dsh-lan-host.js run
```

本机 Android SDK、Gradle 缓存不在版本库；换机器请按 [android/README.md](android/README.md) 准备。

## 必须守住的边界

- **N2**：只走同一 LAN；不引入 relay、中转、Cloudflare、FRP、ZeroNews、P2P、公网 IPv6/TCP、QUIC 等线路，失败也不回退公网。独立宿主 `host/` 的源码扫描确保没有出站客户端、没有第三方依赖、只监听显式私网 IPv4。
- **S1（不加 TLS）**：局域网入口保持 HTTP + 协议 v2 正文加密/签名/防重放/设备撤销。v2 不保护 HTTP 头、路径等元数据，`X-Dsh-Device-Credential` 仍可能被同网嗅探；仅限可信私人局域网，不能写成“全链路加密”。
- **权限**：配对为完整档，只给可信设备扫码；解绑/吊销即拒绝。独立宿主目前只实现当前设备自解绑。
- **客户端**：独立自研 Kotlin + Compose；协议实现以契约、向量和宿主源码为准，不复用官方/社区客户端源码。
- **上游快照**：只作只读参考，不改不裁。小米 15 的 Android API 级/HyperOS 构建号待真机确认。

## 下一步

1. **把独立宿主接入 DSH 业务层**：用 DSH 宿主能力实现首期 P0 端点（会话列表/消息/发送/流式、审批/提问），补真实 Cordis 集成与前端契约。
2. **PC 管理面板/二维码**：配对载荷渲染二维码、设备列表与撤销、地址选择/端口状态、自检。
3. **Android App 接入客户端库**：扫码/手动地址、Android Keystore 凭据持久化、Wi-Fi 绑定、请求时钟/错误界面；再进入 P0 会话与审批界面。
