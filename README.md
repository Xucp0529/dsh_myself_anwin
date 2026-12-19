# DSH 安卓–PC 局域网远程工作台

在小米 15 上用独立自研的 Android App，通过同一局域网远程使用 Windows 电脑上的 DeepSeek Harness：查看会话、继续对话、处理审批，以及 P1 的文件/工作区/Git/模型能力。**只做局域网直连，不做任何公网中转或穿透。**

> 目录名 `pc_shouji_contact` 是历史名称；本项目不是通讯录或通用同步工具。

## 当前状态（2026-12-20）

设计已定稿为 [方案 v5](docs/安卓-PC局域网远程DSH方案.md)。本轮完成了 **阶段 0A**：

- 新建 `android/` Gradle 多模块工程（Kotlin 2.0.21 / AGP 8.6.1 / Gradle 8.8 / JDK 17）。
- `android/protocol/`：独立于 Android 的协议 v2 内核（HKDF-SHA256、AES-256-GCM、AAD、规范串、HMAC-SHA256），**21 个 JUnit 测试通过**，逐字节对上上游 `test/e2ee-vectors.json`。
- `android/app/`：Compose 占位外壳，`:app:assembleDebug` 构建成功，产出 `android/app/build/outputs/apk/debug/app-debug.apk`（约 9.0 MB，仅 debug 签名，不是发布包）。
- 根目录 `dsh-mobile-plugin-app-v0.5.201/` 保持上游 **0.5.206** 快照原样，没有裁剪；它仍默认开启公用中转保底，监听也仍是 `0.0.0.0`。

**还没有做：** 宿主 LAN-only 裁剪、Android 网络层/扫码配对/凭据存储/请求信封/流式与业务界面。本轮 App 不申请 `INTERNET` 权限，也没有任何公网依赖。

## 仓库地图

| 路径 | 说明 |
| --- | --- |
| [docs/安卓-PC局域网远程DSH方案.md](docs/安卓-PC局域网远程DSH方案.md) | 已确认的需求/设计基线 v5（G1 + T1 + U-A + N2 + S1，Windows，Kotlin + Compose，首期 P0+P1） |
| [docs/superpowers/plans/2026-12-20-android-protocol-core.md](docs/superpowers/plans/2026-12-20-android-protocol-core.md) | 阶段 0A 实施计划与完成记录 |
| [android/README.md](android/README.md) | Android 工程说明、工具链、构建/测试命令、边界 |
| `android/protocol/` | 协议 v2 纯 Kotlin/JVM 库及测试；唯一事实来源是上游向量 |
| `android/app/` | Jetpack Compose 外壳（阶段 0 占位屏） |
| `dsh-mobile-plugin-app-v0.5.201/` | 上游 PC 宿主插件只读参考快照（版本 0.5.206，非 Android 源码） |
| [dsh-mobile-plugin-app-v0.5.201/README.md](dsh-mobile-plugin-app-v0.5.201/README.md) | 上游功能、安全边界与仓库地图 |
| [dsh-mobile-plugin-app-v0.5.201/docs/mobile-api-contract.md](dsh-mobile-plugin-app-v0.5.201/docs/mobile-api-contract.md) | 移动端接口契约（协议 v2） |
| [dsh-mobile-plugin-app-v0.5.201/test/e2ee-vectors.json](dsh-mobile-plugin-app-v0.5.201/test/e2ee-vectors.json) | 跨端字节级测试向量（hex 存盘、线上 base64/base64url） |

## 快速验证

```powershell
$env:JAVA_HOME = 'C:\Program Files\BellSoft\LibericaJDK-17'
$env:ANDROID_HOME = 'D:\Android\sdk'
$env:GRADLE_USER_HOME = 'D:\gradle-home'
cd D:\project2\pc_shouji_contact\android
.\gradlew.bat :protocol:test
.\gradlew.bat :app:assembleDebug
```

本机工具链（SDK、Gradle 缓存）不在版本库里；换机器请按 [android/README.md](android/README.md) 准备 JDK 17 与 Android SDK 35。

## 必须守住的边界

- **N2**：只走同一 LAN；不引入 relay、中转、Cloudflare、FRP、ZeroNews、P2P、公网 IPv6/TCP、QUIC 等线路，失败也不回退公网。
- **S1（不加 TLS）**：局域网入口保持 HTTP + 协议 v2 正文加密/签名/防重放/设备撤销。v2 不保护 HTTP 头、路径等元数据，`X-Dsh-Device-Credential` 仍可能被同网嗅探；仅限可信私人局域网，不能写成“全链路加密”。
- **权限**：配对为完整档，可装插件/读写工作区；只给可信设备扫码，解绑即撤销。
- **客户端**：独立自研 Kotlin + Compose，不复用官方/社区客户端源码；协议实现以契约、向量和宿主源码为准。
- **未完成项**：上游默认 `publicRelayFallback=true`、`lan-proxy` 监听 `0.0.0.0` 与 `::`，裁剪前不得把该快照当作“仅局域网”成品；小米 15 的 Android API 级/HyperOS 构建号待真机确认。

## 下一步

按方案第 7 节推进阶段 1 的横切前提：

1. **宿主 LAN-only 裁剪**：禁用/移除公网线路与公用中转保底，只绑定选定私网网卡，Windows 防火墙只放行专用网络/本地子网，并补“无公网出站”测试。
2. **Android 网络与配对闭环**：Wi-Fi 绑定、局域网候选与手动地址、二维码票据、v2 配对握手的 Kotlin 封装、设备凭据存储与撤销、请求/响应信封与时钟/重放。
3. 然后进入 P0 会话、流式回复、工具调用、审批/提问与排队插话。
