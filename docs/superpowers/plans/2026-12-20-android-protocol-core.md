# 阶段 0A：Android 工程骨架与协议 v2 内核 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立一个可构建的 Kotlin + Jetpack Compose Android 工程骨架，并用纯 Kotlin 实现协议 v2 的密码学原语，逐字节通过上游 `test/e2ee-vectors.json`。

**Architecture:** `android/` 是独立的 Gradle 多模块工程：`protocol/` 是无 Android 依赖的 Kotlin/JVM 库，只负责协议 v2 的字节级原语；`app/` 是调用它的 Compose 外壳。协议测试直接读取上游快照里的向量文件（单一事实来源，不拷贝、不改写）。本计划只交付阶段 0 的“契约原语 + 可构建外壳”，不包含网络、配对 UI 或业务端点。

**Tech Stack:** Kotlin 2.0.21、Gradle 8.8、Android Gradle Plugin 8.6.1、JDK 17、Jetpack Compose（Material 3）、JUnit 4；协议实现只用 JDK/Android 自带 JCA（HKDF 用 HmacSHA256 手写，AEAD 用 AES/GCM/NoPadding）。

**Spec:** [安卓-PC局域网远程DSH方案.md](../../安卓-PC局域网远程DSH方案.md)（2026-12-20 v5）；字节口径以 [mobile-api-contract.md](../../../dsh-mobile-plugin-app-v0.5.201/docs/mobile-api-contract.md) 与 [e2ee-vectors.json](../../../dsh-mobile-plugin-app-v0.5.201/test/e2ee-vectors.json) 为准，宿主参考实现是 [lib/shared/e2ee.js](../../../dsh-mobile-plugin-app-v0.5.201/lib/shared/e2ee.js)。

## Global Constraints

- 路线 A：独立自研 Android 客户端（Kotlin + Jetpack Compose），不复用官方或非官方客户端源码；本计划的协议实现只依据契约、测试向量和宿主源码。
- N2 仅局域网：本计划不引入任何 relay、中转、穿透、P2P 或公网回退依赖或地址。
- S1：局域网仍是 HTTP；v2 只加密正文，不实现 TLS。不得在文案或注释中宣称“全链路加密”。
- 协议常量：协议版本 `2`；AES-256-GCM，nonce 12 字节、tag 16 字节、密钥 32 字节；`seal` 输出 `nonce || ciphertext || tag`。
- HKDF-SHA256；配对密钥 info=`dsh-pair-v2`、salt=`instanceId` 的 UTF-8；会话三把密钥 info=`dsh-v2|up` / `dsh-v2|down` / `dsh-v2|sig`，salt 为空（等价 32 字节零）。
- 向量文件里的密文/密钥是 **hex**；线上 `sealed` 是标准 base64，`deviceKey`/签名/nonce 是 base64url（无 padding）。不得混用。
- `open` 认证失败必须抛异常、绝不返回半截明文；签名校验对畸形编码返回 false。
- `canonicalString`：`v2\n<METHOD 大写>\n<PATH>\n<QUERY 带?、原序>\n<TS>\n<NONCE>\n<HEX(sha256(body))>`；签名对象是线上密文请求体字节，HMAC-SHA256 用 `sig` 密钥，结果 base64url。
- 模块选择（builder calls，待真机确认后再调整）：工作名 `DSH LAN`，包名/applicationId `com.dshmobile.lan`；`minSdk=26`、`compileSdk=35`、`targetSdk=35`、JDK 17。
- 本地构建工具链安装在 D 盘：`ANDROID_HOME=D:\Android\sdk`、`GRADLE_USER_HOME=D:\gradle-home`；不提交 `local.properties`、构建产物或缓存。

## Review Focus

- 中文/非 ASCII 正文（`你好，世界`、`日志`）必须按 UTF-8 加解密，不能受 JVM 默认字符集影响。
- 密文被翻转、tag 被改、用错 key、用错 AAD、密文被截断（< 28 字节）时必须失败且不返回任何明文。
- 签名必须绑定线上密文字节与 QUERY 原序；改一个字节正文、改 query 顺序、把方法写成小写（仍应大写后计算）都要被正确处理。
- 畸形 base64/base64url、签名长度不是 32 字节、`ticket`/`deviceKey` 长度不对时必须拒绝，而不是静默解出一段字节。
- `canonicalString` 的空 query 保持空串（不是 `?`），方法默认/空白按 `GET`，不得对 path 或 query 做规范化。

---

### Task 1: Gradle 多模块骨架与向量测试夹具

**Files:**
- Create: `android/settings.gradle.kts`, `android/build.gradle.kts`, `android/gradle.properties`, `android/gradle/libs.versions.toml`
- Create: `android/protocol/build.gradle.kts`, `android/app/build.gradle.kts`（Task 5 填 app 源码，此处只让 settings 可配置）
- Create: `android/gradlew`, `android/gradlew.bat`, `android/gradle/wrapper/gradle-wrapper.jar`, `android/gradle/wrapper/gradle-wrapper.properties`
- Test: `android/protocol/src/test/kotlin/com/dshmobile/lan/protocol/VectorFixture.kt`, `VectorFixtureTest.kt`

**Interfaces:**
- Produces: `VectorFixture`（测试夹具）读取 system property `dsh.e2ee.vectors`，提供 `inputs: JSONObject`、`expect: JSONObject`；`hex(s: String): ByteArray`、`hex(bytes: ByteArray): String`。
- Produces: Gradle 任务 `:protocol:test`、`:app:assembleDebug`；版本目录别名见 `libs.versions.toml`。

- [x] 写 `VectorFixture.kt` + `VectorFixtureTest.kt`：断言 `proto == 2`、`inputs.instanceId == "a1b2c3d4"`、`expect.keyUp` 长度 64。
- [x] 写 Gradle 配置；用缓存里的 Gradle 8.8 生成 wrapper（`gradle wrapper --gradle-version 8.8`）。
- [x] 运行 `cd android; .\gradlew.bat :protocol:test --tests "*VectorFixtureTest"` → PASS（证明依赖解析、JUnit、org.json、向量路径都可用）。
- [x] 提交：`chore(android): scaffold Gradle modules and vector fixture`。

### Task 2: 编码与密钥派生

**Files:**
- Create: `android/protocol/src/main/kotlin/com/dshmobile/lan/protocol/DshEncoding.kt`
- Create: `android/protocol/src/main/kotlin/com/dshmobile/lan/protocol/ProtocolV2.kt`
- Test: `android/protocol/src/test/kotlin/com/dshmobile/lan/protocol/KeyDerivationTest.kt`

**Interfaces:**
- `object DshEncoding { fun base64Url(ByteArray): String; fun decodeBase64Url(String): ByteArray; fun base64(ByteArray): String; fun decodeBase64(String): ByteArray }`
- `object ProtocolV2 { const val PROTO_VERSION=2; const val NONCE_BYTES=12; const val TAG_BYTES=16; const val KEY_BYTES=32; data class SessionKeys(val up: ByteArray, val down: ByteArray, val sig: ByteArray); fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int = 32): ByteArray; fun derivePairKey(ticket: ByteArray, instanceId: String): ByteArray; fun deriveSessionKeys(deviceKey: ByteArray): SessionKeys }`

- [x] RED：写 `KeyDerivationTest`：向量 `derivePairKey(ticket, instanceId)` == `expect.pairKey`；`deriveSessionKeys(deviceKey)` 三把分别等于 `keyUp/keyDown/keySig`；`base64Url(ByteArray(12){0x44}) == "RERERERERERERERE"`；`decodeBase64Url("!!")` 抛 `IllegalArgumentException`；`derivePairKey(ByteArray(31), ...)`、`deriveSessionKeys(ByteArray(31))` 抛 `IllegalArgumentException`。运行 `.\gradlew.bat :protocol:test --tests "*KeyDerivationTest"`，记录编译失败（未实现）。
- [x] GREEN：实现严格的 base64/base64url 字符校验、RFC 5869 extract+expand（空 salt 用 32 字节零），实现两套派生；所有字符串显式 `Charsets.UTF_8`。
- [x] REFACTOR：抽取 `hmacSha256(key, data)` 私有助手；运行 `:protocol:test` 全绿。
- [x] 提交：`feat(protocol): add strict encodings and HKDF-SHA256 key derivation`。

### Task 3: AES-256-GCM 加解密与 AAD 口径

**Files:**
- Modify: `android/protocol/src/main/kotlin/com/dshmobile/lan/protocol/ProtocolV2.kt`
- Test: `android/protocol/src/test/kotlin/com/dshmobile/lan/protocol/AeadTest.kt`

**Interfaces:**
- `ProtocolV2.pairAad(instanceId: String): String` = `pair|v2|<instanceId>`
- `ProtocolV2.upAad(method: String, path: String): String` = `v2|up|<method>|<path>`
- `ProtocolV2.downAad(method: String, path: String, ts: Long, nonce: String): String` = `v2|down|<method>|<path>|<ts>|<nonce>`
- `ProtocolV2.sseAad(path: String, ts: Long, nonce: String, seq: Long): String` = `v2|down|sse|<path>|<ts>|<nonce>|<seq>`
- `ProtocolV2.fileAad(path: String, nonce: String, seq: Long): String` = `v2|down|file|<path>|<nonce>|<seq>`
- `ProtocolV2.paramsAad(ts: Long, nonce: String): String` = `v2|params|<ts>|<nonce>`
- `ProtocolV2.sealWithNonce(key: ByteArray, nonce: ByteArray, plaintext: ByteArray, aad: String): ByteArray`
- `ProtocolV2.seal(key: ByteArray, plaintext: ByteArray, aad: String): ByteArray`
- `ProtocolV2.open(key: ByteArray, sealed: ByteArray, aad: String): ByteArray`

- [x] RED：`AeadTest` 用向量断言四个密文逐字节相等：`sealWithNonce(pairKey, pairNonce, pairPlain, pairAad(instanceId)) == pairSealed`，`upSealed`（`POST /api/mobile/v1/session/send`），`downSealed`（非空 ts `1761292800123` + bodyNonce 的 base64url），`paramsSealed`；`open` 四个分别还原明文。负例：翻转 `upSealed` 最后一个字节、换成错误 AAD、用 `down` 密钥解 `upSealed` 都抛 `AEADBadTagException`；长度 27 抛 `IllegalArgumentException`；key 31 字节/nonce 11 字节抛 `IllegalArgumentException`。`seal()` 产出的长度 = 12 + 明文 + 16、能 `open`、两次 nonce 不同。先运行确认 RED。
- [x] GREEN：`Cipher.getInstance("AES/GCM/NoPadding")` + `SecretKeySpec(key,"AES")` + `GCMParameterSpec(128, nonce)`；加密输出 `nonce + doFinal(plaintext)`；解密先用后 16 字节作 tag（Java 的 GCM 接受 `密文||tag` 整体输入）；AAD 为空串时不调用 `updateAAD`。
- [x] REFACTOR：对 key/nonce/密文长度的前置校验集中到私有 `require...` 助手；全套测试通过。
- [x] 提交：`feat(protocol): add AES-256-GCM seal/open with protocol v2 AADs`。

### Task 4: 规范串与 HMAC 签名

**Files:**
- Modify: `android/protocol/src/main/kotlin/com/dshmobile/lan/protocol/ProtocolV2.kt`
- Test: `android/protocol/src/test/kotlin/com/dshmobile/lan/protocol/SignatureTest.kt`

**Interfaces:**
- `ProtocolV2.canonicalString(method: String, path: String, query: String, ts: Long, nonce: String, bodyBytes: ByteArray): String`
- `ProtocolV2.sign(keySig: ByteArray, canonical: String): String`
- `ProtocolV2.verifySignature(keySig: ByteArray, canonical: String, presented: String): Boolean`

- [x] RED：`SignatureTest`：用 `upSealed` 的标准 base64 组装 `{"v":2,"c":"<base64>"}` 作为 `bodyBytes`，`canonicalString(requestMethod, requestPath, requestQuery, requestTs, base64Url(bodyNonce), bodyBytes)` == `expect.canonical`；`sign(keySig, canonical) == expect.signature`；`verifySignature` 对正确签名 true；对改一字节 canonical、把 presented 换成别的 32 字节 base64url、改成 `"!!"`、把 `sig` 密钥换错都 false；小写 `post` 仍得到同一规范串；空 query 时第 4 段为空字符串；`bodyBytes` 为空时摘要等于 SHA-256 空串的小写 hex。先运行确认 RED。
- [x] GREEN：SHA-256 摘要用小写 hex；方法空白时按 `GET`、否则 `uppercase(Locale.ROOT)`；`sign` 返回无 padding base64url；`verifySignature` 长度必须 32 字节并使用 `MessageDigest.isEqual` 常量时间比较；非法 base64url 返回 false 不抛。
- [x] 运行 `:protocol:test` 全绿并提交：`feat(protocol): add canonical request string and HMAC-SHA256 signatures`。

### Task 5: Compose 外壳、工程说明与构建验证

**Files:**
- Create: `android/app/src/main/AndroidManifest.xml`, `android/app/src/main/kotlin/com/dshmobile/lan/MainActivity.kt`, `android/app/src/main/kotlin/com/dshmobile/lan/ui/theme/Theme.kt`
- Create: `android/app/src/main/res/values/strings.xml`
- Create: `android/README.md`, `README.md`（仓库根首页）
- Modify: `android/app/build.gradle.kts`, `android/settings.gradle.kts`（labelled in Task 1）

- [x] App 只做阶段 0 占位：Compose `MaterialTheme` + `Surface`，标题 "DSH LAN"，三行纯文字（"仅局域网连接 · 协议 v2" / "阶段 0 · Android 工程骨架" / "配对与会话界面将在后续阶段接入"）。不申请 INTERNET 权限、不添加明文 HTTP 开关、不展示任何公网线路入口。app 依赖 `implementation(project(":protocol"))`，证明接线。
- [x] `android/README.md`：工具链版本与位置、两个模块职责、构建/测试命令（`.\gradlew.bat :protocol:test`、`.\gradlew.bat :app:assembleDebug`）、当前状态、仍待真机确认的机型 API 级；说明 `protocol/` 尚无网络层，且不覆盖时钟/重放（下一阶段）。
- [x] 运行 `.\gradlew.bat :protocol:test :app:assembleDebug --stacktrace`；确认所有测试通过、`android/app/build/outputs/apk/debug/app-debug.apk` 存在、大小为 KB 级且非空。
- [x] 在根 `README.md` 记录当前为已开工的阶段 0A 及文档/代码入口，不改写设计文档。
- [x] 提交：`docs: document phase 0A toolchain and add root README`；最后检查 `git status` 干净（除被忽略路径）。

## 收尾核对

- [x] `git log --oneline main..HEAD` 可看到本计划的提交。
- [x] 最新测试输出：`:protocol:test` 所有用例 PASS，`:app:assembleDebug` BUILD SUCCESSFUL。
- [x] 没有任何协议回退到明文、没有新增公网依赖；向量文件未修改（`git diff be0e29d -- dsh-mobile-plugin-app-v0.5.201/test/e2ee-vectors.json` 为空）。
- [x] 把本计划中的所有事项完成状态与最终验证结果写入最终回复。

### 完成记录（2026-12-20）

- 分支 `phase0/android-protocol-core`，提交 `c4cb70d..cc98e7a`（5 个实现/文档提交；另有本条记录提交）。
- 最终验证命令：`.\gradlew.bat :protocol:test --rerun-tasks :app:assembleDebug --console=plain` → **BUILD SUCCESSFUL**；JUnit XML 合计 **21 tests / 0 failures / 0 errors / 0 skipped**（AeadTest 8、KeyDerivationTest 5、SignatureTest 7、VectorFixtureTest 1）。
- `app-debug.apk`：9,454,758 bytes；aapt2 badging：包名 `com.dshmobile.lan`、versionName `0.1.0-phase0`、minSdk 26、targetSdk 35、可启动 `MainActivity`；合并 Manifest 无 `INTERNET` 权限。
- `.\gradlew.bat :app:lintDebug` → BUILD SUCCESSFUL，0 errors / 2 warnings（缺应用图标、`allowBackup` 在新系统上的弃用提示；阶段 0 占位壳暂不处理）。
- 独立 fresh reviewer（deepseek-account/deepseek-flash，范围 `be0e29d..cc98e7a`）：无 Critical、无 Important，4 条 Minor；结论 **Ready to merge: Yes**。Minor、scope rulings 与逐任务验证记录见 [review record](../reviews/2026-12-20-android-protocol-core.md)。
- 未做真机验证：`adb devices` 为空；小米 15 的 Android API 级/HyperOS 构建号仍待确认，APK 只确认能构建、未安装运行。
- 宿主 LAN-only 裁剪、Android 网络/配对/凭据/时钟与重放/业务界面不在本计划内，均未开始。
