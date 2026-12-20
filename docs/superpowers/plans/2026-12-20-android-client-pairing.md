# Android 客户端网络与配对闭环 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增可被 Android 复用的 Kotlin/JVM 客户端模块，能够解析独立宿主的配对载荷，完成 v2 密封配对、凭据状态查询、加密 POST 诊断和吊销，并用真实 Node 宿主进程证明跨语言互通。

**Architecture:** `android/client` 只依赖 `android/protocol` 与 `kotlinx-serialization-json`（只做 JSON AST，不引入网络库）。`HttpTransport` 是唯一出站接口，生产实现用 Android API 26 与 JDK 17 都支持的 `HttpURLConnection`；未启用自动重定向。`LanHostClient` 负责 v2 信封、AAD、签名、nonce 和错误映射，不保存磁盘凭据。

**Tech Stack:** Kotlin/JVM 2.0.21、JDK 17、kotlinx-serialization-json 1.7.3、JUnit 4.13.2、Node 24 独立宿主。

**Spec:** `docs/安卓-PC局域网远程DSH方案.md`（v5；N2 LAN-only，S1 HTTP + v2 正文加密，不加 TLS）。

## Global Constraints

- N2：客户端只接受配对载荷给出的 `http://` 直连根地址，且主机必须是 RFC1918 私网 IPv4 字面量（仅 JVM 回环测试允许 127/8）；拒绝公网、链路本地、CGNAT、主机名与 IPv6 字面量。传输必须绕过平台代理选择器，不自动跟随重定向；不做公网、P2P、中转、自动更新或公网回退。
- S1：保持明文 HTTP 与协议 v2 正文加密，不追加 TLS；这不是“全链路加密”，设备凭据头和元数据仍是明文。
- 配对成功等于完整权限；一次性票据只能用于一次成功配对，失败的配对不能消耗它。
- 凭据和 `deviceKey` 是敏感值：`DshSession.toString()` 不得输出它们，本次不落盘。
- 生产代码不读取系统属性；`dsh.repo.root` 只供测试定位 Node 宿主。
- 不修改上游快照 `dsh-mobile-plugin-app-v0.5.201/`。

## Review Focus

- 宿主返回重定向或 `https://` 配对载荷时，客户端不能把票据/凭据发到另一目标。
- 失败配对（错票据）后，原票据仍可用于一次成功配对。
- 同一会话连续两次 POST 诊断不能因 nonce 复用被宿主拒绝。
- 吊销后用同一会话查询状态必须得到 `device-revoked`，而不是继续成功。

---

### Task 1: 客户端模块骨架、配对载荷解析与公开健康检查

**Files:**
- Modify: `android/settings.gradle.kts`, `android/gradle/libs.versions.toml`, `android/app/build.gradle.kts`
- Create: `android/client/build.gradle.kts`
- Create: `android/client/src/main/kotlin/com/dshmobile/lan/client/HttpTransport.kt`
- Create: `android/client/src/main/kotlin/com/dshmobile/lan/client/JvmHttpTransport.kt`
- Create: `android/client/src/main/kotlin/com/dshmobile/lan/client/DshModels.kt`
- Create: `android/client/src/main/kotlin/com/dshmobile/lan/client/LanHostClient.kt`
- Create: `host/tooling/lan-host-fixture.mjs`
- Create: `android/client/src/test/kotlin/com/dshmobile/lan/client/PairingPayloadTest.kt`
- Create: `android/client/src/test/kotlin/com/dshmobile/lan/client/NodeHostFixture.kt`
- Create: `android/client/src/test/kotlin/com/dshmobile/lan/client/LanHostClientInteropTest.kt`

**Interfaces:**
- Produces: `fun normalizeLanBaseUrl(raw: String): String`（internal；只接受无路径/查询/片段的 `http://` 根地址和 RFC1918/回环 IPv4 主机）。
- Produces: `data class PairingPayload(val version: Int, val type: String, val name: String, val instanceId: String, val ticket: String, val urls: List<String>)`，`companion object { fun parse(json: String): PairingPayload }`。
- Produces: `interface HttpTransport { fun execute(method: String, url: String, headers: Map<String, String>, body: ByteArray?): HttpResult }` 与 `data class HttpResult(val status: Int, val headers: Map<String, String>, val body: ByteArray)`。
- Produces: `class JvmHttpTransport(connectTimeoutMs: Int = 5_000, readTimeoutMs: Int = 15_000) : HttpTransport`，不自动跟随重定向。
- Produces: `class LanHostClient(private val transport: HttpTransport = JvmHttpTransport(), private val clock: () -> Long = System::currentTimeMillis, private val random: SecureRandom = SecureRandom())` 的 `fun health(baseUrl: String): HostHealth`。
- Produces: `data class HostHealth(val instanceId: String, val apiVersion: String, val implementation: String)`。
- Consumes: `android/protocol` 的 `DshEncoding` 与 `ProtocolV2`。

- [x] **Step 1: Add module wiring and JSON dependency**

Add `kotlinx-serialization-json = "1.7.3"` / library alias `kotlinx-serialization-json`, include `:client`, add `implementation(project(":client"))` to the app, and create a JVM module with `implementation(project(":protocol"))`, `implementation(libs.kotlinx.serialization.json)`, `testImplementation(libs.junit)`. Set test system property `dsh.repo.root` to `rootProject.projectDir.parentFile.absolutePath`.

- [x] **Step 2: Add Node host fixture and write failing payload/health tests**

`host/tooling/lan-host-fixture.mjs` creates `createLanHost({ dataDir: process.argv[2], allowLoopbackForTests: true, bindAddressOverride: '127.0.0.1', portOverride: 0, retryDelays: [5, 5], logger: <silent> })`, starts it, and writes one JSON line `{baseUrl, instanceId, pairing}` where `pairing` is `host.pairing()`. Stop on SIGINT/SIGTERM. It is test-only and never imported by production code. It uses a name without `test` and lives outside `host/test/`, because Node's default discovery matches `*-test.mjs` and `test/**/*.mjs` and would execute the helper as a test.

`NodeHostFixture` spawns `node` + helper with a JUnit `TemporaryFolder`, parses the first JSON line with a timeout, and destroys/waits for the process in `close()`.

`PairingPayloadTest` must cover:

```kotlin
val payload = PairingPayload.parse(hostJson)
assertEquals(1, payload.version)
assertEquals("dsh-lan-host", payload.type)
assertEquals("http://192.168.0.101:51887", payload.urls.single())
assertFailsWith<IllegalArgumentException> { PairingPayload.parse(hostJson.replace("dsh-lan-host", "official-plugin")) }
assertFailsWith<IllegalArgumentException> { PairingPayload.parse(hostJson.replace("http://", "https://")) }
```

Also test a malformed ticket of 43 `"!"` characters is rejected. Use literal JSON shaped exactly like `host.pairing()`.

`LanHostClientInteropTest.health()` parses the fixture's pairing JSON, calls `LanHostClient().health(payload.urls.first())`, and asserts `instanceId` equals the pairing instanceId, `apiVersion == "1"`, and `implementation == "dsh-lan-host"`.

- [x] **Step 3: Run RED**

Run `android/gradlew.bat :client:test --tests '*PairingPayloadTest' --tests '*LanHostClientInteropTest'` from `android/`. Expected: compilation failure because `PairingPayload`, `HttpTransport`, `LanHostClient`, and `HostHealth` do not exist. Record the failure before writing production code.

- [x] **Step 4: Implement minimal GREEN**

- `PairingPayload.parse` parses JSON via `kotlinx.serialization.json.Json.parseToJsonElement`; requires object, `v == 1`, `type == "dsh-lan-host"`, nonblank `name`, `instanceId` matching `^[0-9a-f]{8}$`, ticket matching `^[A-Za-z0-9_-]{43}$` and decoding via `DshEncoding.decodeBase64Url` to 32 bytes, nonempty `urls`; normalizes each URL with `normalizeLanBaseUrl` and rejects any non-HTTP or non-root URL.
- `normalizeLanBaseUrl` trims, parses with `java.net.URI`, requires `http` scheme, nonblank host, no userInfo/query/fragment, path empty or `/`, and a canonical RFC1918 IPv4 literal (10/8, 172.16/12, 192.168/16) or loopback 127/8 for tests; returns `http://<authority>` without a trailing slash. Reject public, link-local, CGNAT, hostnames and IPv6 for now (host advertises IPv4 only).
- `JvmHttpTransport` uses `HttpURLConnection` via `URL.openConnection(Proxy.NO_PROXY)`, `requestMethod`, `instanceFollowRedirects = false`, `useCaches = false`, connect/read timeouts, buffered body output when body is non-null (no fixed-length streaming: JDK drops the 401 error body in that mode), reads `errorStream` with an inputStream fallback when status ≥ 400, returns lowercase header names, and always disconnects.
- `LanHostClient.health` GETs `/api/mobile/v1/health` with `Accept: application/json`; any non-2xx raises `DshApiException`; successful JSON requires `ok == true`, `service == "dsh-mobile-plugin"`, `implementation == "dsh-lan-host"` and nonblank `instanceId`/`apiVersion`.
- Add `class DshApiException(val status: Int, val code: String?, message: String, val serverTime: Long? = null) : Exception(message)` and `class DshProtocolException(message: String, cause: Throwable? = null) : Exception(message, cause)`. Error-body mapping: object `error` → `code`/`message`; string `error` → message only; missing message → `宿主返回 HTTP <status>`.

- [x] **Step 5: Run GREEN and commit**

Run `:client:test --tests '*PairingPayloadTest' --tests '*LanHostClientInteropTest'`; expect all pass. Commit with `feat(android): add client transport and LAN pairing payload parsing`.

---

### Task 2: v2 密封配对与不可泄露的会话对象

**Files:**
- Modify: `android/client/src/main/kotlin/com/dshmobile/lan/client/DshModels.kt`
- Modify: `android/client/src/main/kotlin/com/dshmobile/lan/client/LanHostClient.kt`
- Modify: `android/client/src/test/kotlin/com/dshmobile/lan/client/LanHostClientInteropTest.kt`

**Interfaces:**
- Produces: `data class DeviceIdentity(val deviceKey: String, val keyId: String)` with `companion object { fun generate(random: SecureRandom = SecureRandom()): DeviceIdentity }`; deviceKey is 43-char unpadded base64url decoding to 32 bytes, keyId is 16 lowercase hex chars.
- Produces: `data class DeviceInfo(val deviceId: String? = null, val name: String? = null, val platform: String? = "android", val model: String? = null, val osVersion: String? = null, val appVersion: String? = null)`.
- Produces: `class DshSession` holding `baseUrl`, `hostName`, `instanceId`, `identity`, `token`, `deviceId`, `expiresAt`, `hostPlatform`, `clockOffsetMs`, `urls`; `toString()` must never include token or deviceKey.
- Produces: `fun LanHostClient.pair(pairing: PairingPayload, identity: DeviceIdentity, device: DeviceInfo = DeviceInfo(), baseUrl: String = pairing.urls.first()): DshSession`.
- Produces: `fun LanHostClient.status(session: DshSession): HostStatus`（Task 3 实现完整行为；本任务测试只覆盖配对）。

- [x] **Step 1: Write failing pairing tests**

`LanHostClientInteropTest` adds tests that (a) pair with `DeviceInfo(deviceId = "test-device-0001", name = "Xiaomi 15", platform = "android", model = "24129PN74C", osVersion = "HyperOS 2", appVersion = "0.1.0")`, asserting session instanceId/hostName/baseUrl/urls match payload, `token` starts with `"<instanceId>."`, identity is preserved, `deviceId == "test-device-0001"`, `expiresAt > clock()`, and `abs(clockOffsetMs) < 5_000`; and (b) pair with a wrong (valid-shaped) ticket asserting `DshApiException` status 401 / message `配对码错误`, then pair successfully with the original payload and a new identity, proving the failed attempt did not consume the ticket. Also assert `DshSession.toString()` contains neither `token` nor `identity.deviceKey`.

- [x] **Step 2: Run RED**

Run `:client:test --tests '*LanHostClientInteropTest'`. Expected: compile failure for missing `pair`, `DeviceIdentity`, `DeviceInfo`, `DshSession`.

- [x] **Step 3: Implement pairing**

1. Serialize `{deviceKey, keyId, device}` (omit null device fields) as UTF-8 JSON, seal with `ProtocolV2.seal(ProtocolV2.derivePairKey(DshEncoding.decodeBase64Url(pairing.ticket), pairing.instanceId), plain, ProtocolV2.pairAad(pairing.instanceId))`.
2. POST `${normalizeLanBaseUrl(baseUrl)}/api/mobile/v1/pair` with `Content-Type: application/json` and body `{instanceId, sealed: DshEncoding.base64(sealed)}`.
3. Non-2xx → `DshApiException`; do not retry and do not rotate or modify the pairing payload.
4. For 200, require `ok == true`, `proto == 2`, string `sealed`; decrypt with the same pair key and `pairAad`; parse payload and require `ok == true`, `proto == 2`, matching `instanceId`, nonblank `token`/`deviceId`, positive `credentialExpiresAt` and `serverTime`. `clockOffsetMs = serverTime - clock()`; `expiresAt = credentialExpiresAt`; `urls = payload.lanUrls ?: listOf(baseUrl)`; `hostPlatform` defaults to `"unknown"`.
5. Return `DshSession`; override `toString()` to include only hostName/baseUrl/deviceId/expiresAt.

- [x] **Step 4: Run GREEN and commit**

Run `:client:test --tests '*LanHostClientInteropTest'`; expect all pass. Commit with `feat(android): pair with LAN host using protocol v2 envelopes`.

---

### Task 3: 受保护 GET、下行解密与吊销

**Files:**
- Modify: `android/client/src/main/kotlin/com/dshmobile/lan/client/DshModels.kt`
- Modify: `android/client/src/main/kotlin/com/dshmobile/lan/client/LanHostClient.kt`
- Modify: `android/client/src/test/kotlin/com/dshmobile/lan/client/LanHostClientInteropTest.kt`

**Interfaces:**
- Produces: `data class HostStatus(val implementation: String, val version: String, val instanceId: String, val name: String, val mode: String, val serverTime: Long, val credentialExpiresAt: Long)`。
- Produces: `fun LanHostClient.status(session: DshSession): HostStatus`。
- Produces: `fun LanHostClient.revoke(session: DshSession): Boolean`（POST `/api/mobile/v1/device-credential/revoke`，密封正文为 `{}`）。

- [x] **Step 1: Write failing guarded request tests**

In one `LanHostClientInteropTest` test, pair then call `status(session)`, asserting implementation `dsh-lan-host`, instanceId/name match the pairing, mode `lan-only`, `credentialExpiresAt == session.expiresAt`, and `abs(serverTime - clock()) < 10_000`. Call `revoke(session)` and assert `true`; then assert `status(session)` throws `DshApiException` with status 401 and code `device-revoked`.

- [x] **Step 2: Run RED**

Run `:client:test --tests '*LanHostClientInteropTest'`. Expected: compile failure for missing `status`, `HostStatus`, `revoke`.

- [x] **Step 3: Implement guarded calls**

- `generateNonce()` uses 12 random bytes → `DshEncoding.base64Url`; each call gets a fresh nonce. `ts = clock() + session.clockOffsetMs`.
- `guarded(session, method, path, payload: JsonElement?)`: for non-GET, encrypt `payload` JSON (or `{}` for revoke) with `ProtocolV2.seal(upKey, plain, ProtocolV2.upAad(method, path))`, wrap body as UTF-8 `{"v":2,"c":"<base64>"}`; GET has null body. Sign `ProtocolV2.canonicalString(method, path, "", ts, nonce, bodyBytes)` with the sig key. Headers: `Accept`, `X-Dsh-Proto: 2`, `X-Dsh-Key-Id`, `X-Dsh-Device-Credential: <session.token>`, `X-Dsh-Ts`, `X-Dsh-Nonce`, `X-Dsh-Sig`, plus `Content-Type: application/json` only when a body exists.
- Send through `transport.execute` to `session.baseUrl + path`; non-2xx/3xx → `DshApiException` with parsed code/message/serverTime. For 2xx, require JSON object `v == 2`, base64url `n` decoding to 12 bytes, standard base64 `c`; open `n || c` with the down key and `ProtocolV2.downAad(method, path, ts, nonce)`; parse plaintext as a JSON object. Any shape/auth failure → `DshProtocolException`.
- `status` validates `ok == true`, `instanceId == session.instanceId`, `mode == "lan-only"` and required fields, and returns `HostStatus`.
- `revoke` posts sealed `{}`; returns `revoked` boolean after requiring `ok == true`.

- [x] **Step 4: Run GREEN and commit**

Run `:client:test --tests '*LanHostClientInteropTest'` and `:client:test --tests '*PairingPayloadTest'`. Expect all pass. Commit with `feat(android): query protected host status and revoke credentials`.

---

### Task 4: 加密 POST 正文、连续 nonce 与文档、全量验证

**Files:**
- Modify: `android/client/src/main/kotlin/com/dshmobile/lan/client/LanHostClient.kt`
- Modify: `android/client/src/test/kotlin/com/dshmobile/lan/client/LanHostClientInteropTest.kt`
- Modify: `android/README.md`, `README.md`

**Interfaces:**
- Produces: `fun LanHostClient.ping(session: DshSession, payload: JsonElement = JsonNull): JsonObject`。

- [x] **Step 1: Write failing encrypted POST tests**

Add an interop test that pairs, builds a `JsonObject` echo payload containing Chinese text, arrays and numbers, calls `ping` twice with the same session, asserts both return `pong == true` and an identical echo, and the echo equals the sent JSON. A second assertion checks `ping(session)` (no payload) returns `pong == true` and JSON null echo. Expected RED: compile failure for missing `ping`.

- [x] **Step 2: Implement `ping`**

POST `/api/mobile/v1/ping` through `guarded` with the payload. If called with `JsonNull`, send no body (do not encrypt); otherwise send the encrypted envelope. Require `ok == true`, `pong == true` and return the decrypted object.

- [x] **Step 3: Run GREEN, then full verification**

Run from repo root:

- `npm.cmd test --prefix host` → all existing host tests pass.
- From `android/`: `.\gradlew.bat :protocol:test :client:test :app:assembleDebug` with `JAVA_HOME`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `GRADLE_USER_HOME` set as in `android/README.md` → protocol 21 tests, client all tests, APK builds.
- `git diff be0e29d -- dsh-mobile-plugin-app-v0.5.201` → empty upstream snapshot diff.
- `git status --short` → only expected files.

Update `android/README.md` with client module status, test command, Android cleartext/INTERNET permission still pending (app remains placeholder), and no secure storage yet. Update root `README.md` current phase line.

- [x] **Step 4: Commit**

Commit docs and ping as `feat(android): add encrypted ping and document client integration`. Do not push or merge until final review.

## 收尾核对

- [x] 上游快照 `git diff be0e29d -- dsh-mobile-plugin-app-v0.5.201` 为空，未修改上游。
- [x] 最终验证：Node 宿主 **63/63**；Android `:protocol:test` **21/21**、`:client:test` **15/15**、`:app:assembleDebug` 成功；`git diff --check` 通过。
- [x] fresh reviewer（`client-reviewer`，范围 `7329081..be00e5d`）初评 **With fixes**：1 个 Important（N2 未限制公网主机），另按实际影响提级 M4（平台代理绕过 N2）、M1（JSON API 依赖未传递到 app 编译类路径）、M3（重定向无回归测试）。修复提交 `27c2e78`；修复后全部测试通过，**按流程不做二轮复审**。
- [x] 评审、裁决与 deferred minors 记录在 [评审记录](../reviews/2026-12-20-android-client-pairing.md)。
- [x] 已自动决定并完成合并：PR #1（阶段 1A+1B）合入 `main` 的 merge commit 为 `d73eab4`；本地与远端 `phase1/host-lan-core`、本地 `phase1b/android-client-pairing` 已删除。
