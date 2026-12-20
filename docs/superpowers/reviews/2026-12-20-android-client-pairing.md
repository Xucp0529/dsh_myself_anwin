# Android 客户端网络与配对闭环 — 评审与裁决记录

计划：[docs/superpowers/plans/2026-12-20-android-client-pairing.md](../plans/2026-12-20-android-client-pairing.md)
依据：[方案 v5](../安卓-PC局域网远程DSH方案.md)（N2 LAN-only；S1 HTTP + v2 正文加密，不加 TLS）
基线：`7329081`（`phase1/host-lan-core`，阶段 1A 修复完成）
分支：`phase1b/android-client-pairing`
执行：inline（executing-plans）；用户要求全程中文、自主推进。

## 交付

- 新模块 `android/client/`：`PairingPayload`、`JvmHttpTransport`、`LanHostClient`（health / pair / status / ping / revoke）、会话/设备模型、错误类型。
- `host/tooling/lan-host-fixture.mjs`：仅用于 JVM 互通测试的真实 Node 宿主进程入口（回环地址、临时端口）。
- 应用已加入 `:client` 依赖但仍是占位屏：未加 `INTERNET` 权限、未开启 cleartext、尚未接入扫码/Keystore/业务 UI。
- 计划与文档已同步：`android/README.md`、根 `README.md`。

## TDD 与验证

| 任务 | RED（观察到的失败） | GREEN / 证据 |
| --- | --- | --- |
| 1 骨架/载荷/health | `compileTestKotlin`：`Unresolved reference 'PairingPayload'/'LanHostClient'` | 5/5 聚焦测试通过，提交 `d52dbc4` |
| 2 v2 密封配对 | `compileTestKotlin`：`Unresolved reference 'DeviceIdentity'/'DeviceInfo'/'pair'` | 7/7 通过；错误票据不消耗真票据，提交 `98f68d6` |
| 3 状态/吊销 | `compileTestKotlin`：`Unresolved reference 'status'/'revoke'` | 9/9 通过；吊销后 401 `device-revoked`，提交 `97993ff` |
| 4 加密 ping/文档 | `compileTestKotlin`：`Unresolved reference 'ping'` | 11/11 通过，提交 `be00e5d` |
| 评审修复 | 公网主机被接受；代理选择器把请求送到代理（得到 `via-proxy` 而非 `direct`）；往返重定向测试的变异检查为 RED | 15/15 客户端测试通过，提交 `27c2e78` |

最终验证（修复后）：

- `android/gradlew.bat :protocol:test :client:test :app:assembleDebug --rerun-tasks` → **21 个协议测试 + 15 个客户端测试 PASSED，BUILD SUCCESSFUL**；APK 9,716,960 字节。
- `npm.cmd test --prefix host` → **63 tests / 63 pass / 0 fail**。
- `git diff be0e29d -- dsh-mobile-plugin-app-v0.5.201` → 空；`git diff --check` → exit 0。
- 合并后的 debug Manifest 没有 `INTERNET`；只有 AndroidX 的 `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`。
- `:app:dependencies --configuration debugCompileClasspath` 显示 `kotlinx-serialization-json:1.7.3` 现在对 app 编译可见。

## 初评（fresh subagent `client-reviewer`）

范围 `7329081..be00e5d`，5 个提交；结论 **With fixes**，无 Critical。

### 重点行为核对

- 错误票据 401 → 同一载荷随后成功配对：真实 Node 宿主测试通过。
- 同一会话两次相同加密 ping：均成功（每次新 12 字节 nonce）。
- 吊销后同会话查询：401 `device-revoked`。
- 重定向不跟随、`https`/路径等地址拒绝：代码正确；重定向回归测试在评审时缺失（修复时补上）。

### 重要问题

1. **I1（已修）**：`normalizeLanBaseUrl` 只检查 http/主机/路径等，不检查主机是否在局域网；伪造或错误 QR 的 `http://example.com`、`http://169.254.169.254` 等会被接受并收到配对身份/凭据头，违反 N2。
2. **M4 按实际影响提级为 Important（已修）**：`URL.openConnection()` 继承平台 `ProxySelector`；Android Wi-Fi 配置 HTTP 代理时，明文设备凭据头会先发到代理，不是 N2 所要求的直连局域网。
3. **M1 按实际影响提级为 Important（已修）**：`ping` 的公开签名使用 `JsonElement`/`JsonObject`，但 JSON 库仅为 `implementation` 且模块不是 `java-library`；`:app` 调用该 API 无法通过编译。
4. **M3 按实际影响提级为 Important（已修）**：安全关键的“不跟随重定向”没有回归测试；另外 URL 负例只覆盖了 `https` 和路径。

### 其余评审 Minor（未修，保留为 deferred）

- **M2**：`NodeHostFixture.close()` 先关 BufferedReader 再销毁子进程；节点启动超时后可能卡在读锁上。
- **M5**：`DeviceIdentity` / `PairingPayload` 的 data-class `toString()` 会打印 deviceKey / ticket；只有 `DshSession.toString()` 有测试。
- **M6**：`JvmHttpTransport` 读取响应体无上限。
- **M3 剩余子项**：revoke 测试证明宿主吊销成功，但没有证明客户端确实发送了密封的 `{}`（宿主对空签名正文也会吊销）。
- 评审建议但未做：`e2ee-clock-skew` 后根据 `serverTime` 自动校准/重试一次；`HttpTransport` 接口文档补充不得重定向/重试/必须发送完全一致字节的契约。

## 修复（一次修复 pass，TDD）

没有第二轮复审（按 executing-plans 流程）。

- **I1**：先加失败测试（`example.com`、`localhost`、`0.0.0.0`、`169.254.169.254`、`100.64.0.1`、`172.32.0.1`、`192.168.0.101.nip.io` 被接受；RED）。`normalizeLanBaseUrl` 现在要求规范 IPv4 字面量，且为 RFC1918（10/8、172.16/12、192.168/16）或回环 127/8（仅供 JVM 测试）；拒绝公网、链路本地、CGNAT、主机名、IPv6；同时补充私网正例和 userinfo/query/fragment 负例。GREEN。
- **M4**：先加失败测试：设置返回本机代理的 `ProxySelector`，旧实现得到 `via-proxy`（RED）；改为 `URL.openConnection(Proxy.NO_PROXY)` 后 origin 命中 1、proxy 0、selector 未被询问。GREEN。
- **M1**：`:client` 应用 `java-library`，`kotlinx-serialization-json` 改为 `api`；依赖报告确认 app 的 debugCompileClasspath 包含它。
- **M3**：新增 `JvmHttpTransportTest` 重定向测试：302 的 Location 指向第二个本机记录服务器，带 `X-Dsh-Device-Credential` 头，断言得到 302 且目标命中 0。变异检查：临时将 `instanceFollowRedirects` 设为 true → 测试 RED；恢复 false → GREEN。

## 最终裁决（Rulings）

- **私有主机策略**：客户端只接受规范 RFC1918 IPv4 字面量与测试用回环 127/8；拒绝主机名、IPv6、公网、链路本地、CGNAT，主机名/IPv6 发现留到后续阶段。— 符合 N2 与宿主只广播 IPv4 的现状。若判断错误：IPv6-only 或 `.local` 局域网要等发现阶段才能支持；伪造公网 QR 仍被阻断。
- **直连传输**：必须 `Proxy.NO_PROXY` 且不跟随重定向；强制 Wi-Fi HTTP 代理的网络不能配对。— N2 直连；不静默把凭据头发给代理。若判断错误：这类企业/校园 Wi-Fi 需要单独显式设计。
- **公开 API 依赖**：`:client` 是 `java-library`，用 `api` 暴露 kotlinx-serialization-json，因为 `ping` 公开签名使用 JsonElement/JsonObject。— app 编译期需要的依赖已经传递；代价是编译类路径多一个库。
- **阶段范围**：1B 只是客户端库；App UI/扫码/Wi-Fi/mDNS/IPv6 发现、INTERNET 权限与 cleartext 配置、Android Keystore 凭据持久化都未做且已写入文档。— 手机端还不能端到端使用，下一阶段接 App UI。
- **测试辅助文件位置**：Node 的 `node --test` 默认发现规则会执行 `host/test/**` 或 `*-test.mjs` 辅助文件；测试专用真实宿主入口放在 `host/tooling/lan-host-fixture.mjs`（中性名称，不在测试目录）。— 代价是文档/路径需保持一致；生产宿主不受影响。
- **评审排除项 — 范围组**：App UI/QR 扫描/Wi-Fi 绑定/候选发现、INTERNET+cleartext 配置、凭据持久化、P0/P1 业务路由、Retry-After 专属 UX、IPv6/mDNS 发现均属后续；当前文档明确。若判断错误：这些功能尚未提供。
- **评审排除项 — 安全/传输组**：不加 TLS/证书固定/S1+ 是 S1 决定（仅正文加密、头明文）；不自动尝试 `pairing.urls` 的其他候选（默认第一个或调用方传入 baseUrl）；时钟偏差自动重校准延后；JDK `HttpURLConnection` 内部陈旧连接重试未单独测量，客户端没有自己的重试循环。若判断错误：元数据暴露/真实设备时延/多候选故障转移仍需后续工作。
- **评审排除项 — 协议组**：`X-Dsh-Params`、压缩协商和额外身份头未实现，因为当前路由不用；base64 非规范输入宽松是 0A 协议模块既有 minor，本轮未改。若判断错误：未来路由需要显式扩展；0A minor 仍在。
- **评审排除项 — 宿主/上游组**：生产宿主路由、CLI 回环拒绝、票据轮换/限流/token 格式是已评审的 1A 基线，未改；上游快照零 diff 且未复审。若判断错误：1B 的宿主变更只涉及测试辅助文件位置。
- **评审排除项 — 真机组**：没有小米 15/HyperOS 真机；证据是 JVM 测试 + 真实 Node 宿主回环互通。若判断错误：真机运行时、Wi-Fi/OEM 行为需在 App 接线后验证。

## Deferred minors（最终回复亦列出）

- **M2**：`NodeHostFixture.close()` 的关闭顺序（先关 reader 后销毁进程）在启动超时路径可能挂起。
- **M5**：`DeviceIdentity` / `PairingPayload` 的 `toString()` 会打印敏感值。
- **M6**：响应体读取没有大小上限。
- **M3 剩余**：没有断言 revoke 确实发送密封 `{}`。
- **时钟偏差**：没有自动校准/重试，只把 `serverTime` 放进异常。
- **接口文档**：`HttpTransport` 的自定义实现约束尚未写入接口注释。

（所有评审原始意见已合并到本记录；本阶段不二轮复审。）
