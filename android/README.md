# DSH LAN · Android 客户端（阶段 0A）

独立自研的 Android 客户端，技术栈为 **Kotlin + Jetpack Compose**。当前只完成了阶段 0 的工程骨架与协议 v2 字节级原语；还没有网络请求、配对、会话或流式界面。

## 模块

| 模块 | 职责 | 现状 |
| --- | --- | --- |
| `protocol/` | 纯 Kotlin/JVM 的协议 v2 原语：编码、HKDF、AES-256-GCM、AAD、规范串、HMAC 签名 | 已实现，21 个 JUnit 测试全部通过 |
| `app/` | Compose 外壳；依赖 `:protocol` | 仅阶段 0 占位屏，可构建 debug APK |

## 环境与版本

- JDK 17（本机 `JAVA_HOME=C:\Program Files\BellSoft\LibericaJDK-17`）。
- Android SDK：`platforms;android-35`、`build-tools;35.0.0`、`platform-tools`。本机安装在 `D:\Android\sdk`，未写入版本库。
- Gradle Wrapper 8.8（`gradle/wrapper/gradle-wrapper.properties` 指向官方发行地址；本机把发行版缓存在 `D:\gradle-home`）。
- Android Gradle Plugin 8.6.1、Kotlin 2.0.21、Compose BOM 2024.12.01、Material 3。
- 版本目录在 `gradle/libs.versions.toml`。依赖仓库显式使用 `google()` 与 `https://repo1.maven.org/maven2`（本机 `repo.maven.apache.org` 超时，`repo1` 可达）。

当前构建机是 Windows，PowerShell 示例：

```powershell
$env:JAVA_HOME = 'C:\Program Files\BellSoft\LibericaJDK-17'
$env:ANDROID_HOME = 'D:\Android\sdk'
$env:GRADLE_USER_HOME = 'D:\gradle-home'
cd D:\project2\pc_shouji_contact\android

# 21 个协议向量/负例测试
.\gradlew.bat :protocol:test

# 构建 debug APK
.\gradlew.bat :app:assembleDebug
# 产物：app\build\outputs\apk\debug\app-debug.apk
```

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
- 不做时钟窗口（±5 分钟）、写请求 nonce 防重放、设备凭据存储或撤销。这些属于下一阶段的请求层，必须按 `docs/mobile-api-contract.md` 实现；本层只有字节原语。
- 不实现 TLS，也不做“解不开就按明文读”的回退。按已确认的 S1，局域网仍是 HTTP，v2 只保护正文；明文请求头里的设备凭据可能被同网嗅探，只适用于可信私人局域网。

## App 外壳

- 包名 / applicationId：`com.dshmobile.lan`；工作名 **DSH LAN**（暂定）。
- `minSdk=26`、`compileSdk=35`、`targetSdk=35`、`versionName=0.1.0-phase0`（按当前可用 SDK 选定，小米 15 真机的 Android API 级别与 HyperOS 构建号仍待核实）。
- 目前只有一个 Compose 占位屏；Manifest 未申请 `INTERNET` 权限，也未开启 `usesCleartextTraffic` —— 联网权限与仅局域网的明文 HTTP 策略应在阶段 1 的网络层落地时一起评审加入。
- 已确认 APK 的合并 Manifest：minSdk 26 / targetSdk 35，启动 Activity `com.dshmobile.lan.MainActivity`，除 AndroidX 内部的 `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` 外无额外权限。

## 下一步（阶段 1 起）

1. 宿主 LAN-only 裁剪：按方案禁用公用中转与所有公网线路，收窄 `lan-proxy` 的监听地址/防火墙策略，并补测试证明没有公网出站。
2. Android 网络层：绑定当前 Wi-Fi、局域网候选地址、扫码/手动地址、配对握手、凭据安全存储、v2 请求/响应信封、时钟与重放；届时再加入 `INTERNET` 权限与面向私网的明文 HTTP 配置。
3. 之后再进入 P0 会话/流式/审批界面。

设计依据：[方案 v5](../docs/安卓-PC局域网远程DSH方案.md)；本轮计划：[2026-12-20-android-protocol-core.md](../docs/superpowers/plans/2026-12-20-android-protocol-core.md)。
