# DSH LAN · Android 客户端（阶段 1B：网络与配对客户端库）

独立自研的 Android 客户端，技术栈为 **Kotlin + Jetpack Compose**。协议 v2 字节原语和独立的客户端网络/配对库已完成，并已对真实 Node 宿主跑通跨语言互通测试；**App 界面仍是占位屏**，尚未申请 `INTERNET` 权限，也没有扫码、凭据持久化或流式界面。

## 模块

| 模块 | 职责 | 现状 |
| --- | --- | --- |
| `protocol/` | 纯 Kotlin/JVM 的协议 v2 原语：编码、HKDF、AES-256-GCM、AAD、规范串、HMAC 签名 | 已实现，21 个 JUnit 测试全部通过 |
| `client/` | Kotlin/JVM 网络与配对库：配对载荷解析、HTTP 传输、v2 信封、状态、诊断与吊销 | 已实现，15 个 JUnit 测试全部通过（含 7 个真实 Node 宿主互通测试） |
| `app/` | Compose 外壳；依赖 `:protocol`、`:client` | 仍只有阶段 0 占位屏，可构建 debug APK |

## 环境与版本

- JDK 17（本机 `JAVA_HOME=C:\Program Files\BellSoft\LibericaJDK-17`）。
- Android SDK：`platforms;android-35`、`build-tools;35.0.0`、`platform-tools`。本机安装在 `D:\Android\sdk`，未写入版本库。
- Gradle Wrapper 8.8（`gradle/wrapper/gradle-wrapper.properties` 指向官方发行地址；本机把发行版缓存在 `D:\gradle-home`）。
- Android Gradle Plugin 8.6.1、Kotlin 2.0.21、Compose BOM 2024.12.01、Material 3；客户端 JSON AST 依赖 `kotlinx-serialization-json` 1.7.3。
- 版本目录在 `gradle/libs.versions.toml`。依赖仓库显式使用 `google()` 与 `https://repo1.maven.org/maven2`（本机 `repo.maven.apache.org` 超时，`repo1` 可达）。

当前构建机是 Windows，PowerShell 示例：

```powershell
$env:JAVA_HOME = 'C:\Program Files\BellSoft\LibericaJDK-17'
$env:ANDROID_HOME = 'D:\Android\sdk'
$env:GRADLE_USER_HOME = 'D:\gradle-home'
cd D:\project2\pc_shouji_contact\android

# 21 个协议向量/负例测试 + 15 个客户端/跨语言测试
.\gradlew.bat :protocol:test :client:test

# 构建 debug APK
.\gradlew.bat :app:assembleDebug
# 产物：app\build\outputs\apk\debug\app-debug.apk
```

`:client:test` 会通过 PATH 中的 `node` 启动 `../host/tooling/lan-host-fixture.mjs`，使用回环地址和临时端口；不需要先手动启动宿主。Node 须为支持本项目宿主测试的版本（本机 Node 24）。

## 协议内核

`protocol/src/main/kotlin/com/dshmobile/lan/protocol/`：

- `DshEncoding.kt`：严格的 base64 / base64url（畸形字符抛 `IllegalArgumentException`）。
- `ProtocolV2.kt`：
  - `derivePairKey(ticket, instanceId)`：HKDF-SHA256，salt=实例号的 UTF-8，info=`dsh-pair-v2`。
  - `deriveSessionKeys(deviceKey)`：HKDF-SHA256（空 salt），info=`dsh-v2|up` / `dsh-v2|down` / `dsh-v2|sig`。
  - `pairAad` / `upAad` / `downAad` / `sseAad` / `fileAad` / `paramsAad`。
  - `sealWithNonce` / `seal` / `open`：AES-256-GCM，12 字节 nonce、16 字节 tag，输出 `nonce || ciphertext || tag`。认证失败抛 `AEADBadTagException`，不会返回半截明文。
  - `canonicalString` / `sign` / `verifySignature`：方法大写（空白按 `GET`）、query 保持原序、对线上密文请求体取 SHA-256 小写 hex，HMAC-SHA256 结果用无 padding base64url。

测试直接读取 `../dsh-mobile-plugin-app-v0.5.201/test/e2ee-vectors.json`（经 Gradle system property `dsh.e2ee.vectors` 传入），没有复制或改写上游向量。向量里是 **hex**，线上用 **base64 / base64url**；`DshEncoding` 不替调用方猜编码。逐字节断言覆盖 `pairKey`、三把会话密钥、四个密文、规范串与签名；负例覆盖篡改、错 AAD、错 key、截断、非法编码和错误长度。

### 这一层不做什么

- 不处理 HTTP、请求头（`X-Dsh-*`）、私密 query 搬运、响应信封拼装、SSE/文件帧或上传分片。
- 不做时钟窗口（±5 分钟）、写请求 nonce 防重放、设备凭据存储或撤销。这些由 `client/` 请求层负责；本层只有字节原语。
- 不实现 TLS，也不做“解不开就按明文读”的回退。按已确认的 S1，局域网仍是 HTTP，v2 只保护正文；明文请求头里的设备凭据可能被同网嗅探，只适用于可信私人局域网。

## 客户端网络与配对层（`client/`）

- `PairingPayload.parse(json)`：解析 `host.pairing()` / 二维码里的 `v=1, type=dsh-lan-host` 载荷；校验 8 位十六进制实例号、43 字符一次性票据（解码 32 字节）和至少一个 `http://` 根地址。主机只接受 RFC1918 私网 IPv4 字面量（10/8、172.16/12、192.168/16）或回环 127/8（后者仅供 JVM 测试）；拒绝公网、链路本地、CGNAT、主机名、IPv6、`https://`、带路径/查询/用户信息或非本实现的载荷。主机名/IPv6 发现留到后续 mDNS 阶段。
- `JvmHttpTransport`：无第三方网络库，使用 JDK 17 与 Android API 26 都可用的 `HttpURLConnection`；通过 `Proxy.NO_PROXY` 绕过平台代理选择器，不跟随重定向、不使用缓存、设置连接/读取超时。请求体不采用固定长度流式模式，因为 JDK 在该模式下会丢弃 401 的错误正文（宿主配对失败需要该正文显示“配对码错误”）。
- `LanHostClient`：
  - `health(baseUrl)`：公开的 `GET /api/mobile/v1/health`，核对 `/api/mobile/v1/pair` 对应实现为 `dsh-lan-host`。
  - `pair(pairing, identity, device, baseUrl)`：HKDF 派生配对密钥，AES-256-GCM 密封 `{deviceKey,keyId,device}`，POST `/api/mobile/v1/pair`；只解封宿主响应并返回 `DshSession`。失败不重试、不自行轮换票据。
  - `status(session)` / `ping(session, payload)` / `revoke(session)`：`X-Dsh-Proto: 2`、`X-Dsh-Ts/Nonce/Sig`、设备凭据头；请求正文用上行密钥密封，响应 `{v,n,c}` 用下行密钥和绑定请求 ts/nonce 的 AAD 解封。每次请求生成新的 12 字节 nonce。`ping()` 不带 payload 时不发请求体。
  - `DshSession.toString()` 不包含 token 或 `deviceKey`；`DshApiException` 暴露状态码、`code`、`message`、可选 `serverTime`。
- `host/tooling/lan-host-fixture.mjs` 仅用于 JUnit 互通测试：它用回环地址和临时端口启动真实 `createLanHost`。测试通过 `node` 子进程跑 health → pair → status → 两次加密 ping → revoke → 再次请求得到 `device-revoked`，并验证错误票据不消耗一次性票据。另有本机 `HttpServer` 回归测试证明 3xx 不会被跟随、凭据头不会转到重定向目标，且平台代理选择器会被忽略。这是自动化跨语言/传输证据，不是小米 15 真机验证。辅助文件使用不含 `test` 的名字并放在测试目录之外，否则 `node --test` 的默认发现规则会把辅助文件也当成测试运行。
- 客户端依赖只看仓库与 Maven：`protocol`、`kotlinx-serialization-json`（仅 JSON AST，不引入网络库）；后者用 `java-library` 的 `api` 暴露，因为 `ping` 的公开签名使用 `JsonElement`/`JsonObject`。测试的 `dsh.repo.root` 系统属性由 Gradle 传入，生产代码不读取。

### 客户端层尚未做

- `app/` 尚未调用 `client`：没有扫码/手动地址、启动配对流程、Wi-Fi 绑定、候选宿主发现、凭据安全存储或错误/状态界面；Manifest 仍未申请 `INTERNET`、未开启 `usesCleartextTraffic`。接入 App 时要同时评审这些改动。
- `LAN HTTP` 只允许可信私人局域网。客户端不实现 TLS，也不实现任何公网中转/穿透/回退；当前请求层只消费配对载荷中的直连 `http://` 根地址。
- 未实现 SSE、文件/Git/审批/会话等 P0/P1 业务接口；宿主目前也还没有这些路由。
- `DshSession` 目前只在内存中。后续必须把 token 和 `deviceKey` 存入 Android Keystore/加密存储，不得用明文文件或日志保存。

## App 外壳

- 包名 / applicationId：`com.dshmobile.lan`；工作名 **DSH LAN**（暂定）。
- `minSdk=26`、`compileSdk=35`、`targetSdk=35`、`versionName=0.1.0-phase0`（按当前可用 SDK 选定，小米 15 真机的 Android API 级别与 HyperOS 构建号仍待核实）。
- 目前只有一个 Compose 占位屏；Manifest 未申请 `INTERNET` 权限，也未开启 `usesCleartextTraffic` —— 客户端库已可运行，但 App 还没有接上它；联网权限与仅局域网的明文 HTTP 策略应在接入界面时一起评审加入。
- 已确认 APK 的合并 Manifest：minSdk 26 / targetSdk 35，启动 Activity `com.dshmobile.lan.MainActivity`，除 AndroidX 内部的 `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` 外无额外权限。

## 下一步

1. 把独立宿主接入 DSH 业务层，实现首期 P0 端点（会话列表/消息/发送/流式、审批/提问）。
2. PC 管理面板/二维码：渲染 `host.pairing()`、设备列表与撤销、地址/端口状态、自检。
3. Android App 接入 `client/`：扫码或手动地址、配对、Android Keystore 凭据持久化、Wi-Fi 绑定与 P0 会话/审批界面；届时加入 `INTERNET` 权限与仅私网所需的明文 HTTP 配置。

设计依据：[方案 v5](../docs/安卓-PC局域网远程DSH方案.md)；协议内核计划：[2026-12-20-android-protocol-core.md](../docs/superpowers/plans/2026-12-20-android-protocol-core.md)；本轮计划：[2026-12-20-android-client-pairing.md](../docs/superpowers/plans/2026-12-20-android-client-pairing.md)。
