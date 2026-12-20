# 阶段 1A：独立 LAN-only 宿主内核 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `host/` 里独立实现一个零运行时依赖的 Node.js ESM 精简宿主：只绑定用户明确选择的私网 IPv4 地址，完成协议 v2 扫码票据配对、每设备凭据、加密请求/响应信封和最小状态接口，不引用上游任何实现代码、不修改上游快照。

**Architecture:** `host/` 是独立包 `dsh-lan-host`，不是上游 fork。`lib/protocol.js` 只管协议 v2 字节；`lib/config.js` 与 `lib/devices.js` 管落盘；`lib/envelope.js` 管鉴权/验签/时钟/重放/解封/封响应；`lib/server.js` 是只监听一个私网 IPv4 的 HTTP 入口；`lib/host.js` 组装并管理端口策略；`lib/index.js` 只做 Cordis 生命周期胶水；`bin/dsh-lan-host.js` 提供本机 `init` / `run` 命令。没有 relay / 隧道 / P2P / 远程电脑 / 自动更新 / 浏览器面板代码。

**Tech Stack:** Node.js ≥ 22 ESM，只用内置 `node:http`、`node:crypto`、`node:fs`、`node:net`、`node:os`、`node:path`、`node:test`。无 npm 依赖。Android 端已有的 `protocol` 模块仍独立；两端共享同一份上游 `test/e2ee-vectors.json` 作为字节裁判。

**Spec:** [安卓-PC局域网远程DSH方案.md](../../安卓-PC局域网远程DSH方案.md)（v5，2026-12-20）。行为参考（只读）：[mobile-api-contract.md](../../../dsh-mobile-plugin-app-v0.5.201/docs/mobile-api-contract.md)、[e2ee-vectors.json](../../../dsh-mobile-plugin-app-v0.5.201/test/e2ee-vectors.json)。用户已确认：新建 `host/`，**自己对着上游做一个，不改上游、不做上游裁剪 fork**。

## Global Constraints

- N2：仅同一局域网直连；不引入任何公网中转、穿透、P2P、QUIC、远程电脑或公网回退，也不引入自动更新（否则会回到多线路上游）。
- S1：HTTP + 协议 v2 正文加密，不实现 TLS。文档不得写“全链路加密”；仅可信私人局域网。
- 监听只允许显式配置的私网 IPv4（RFC1918：10/8、172.16/12、192.168/16），且必须是本机当前网卡上的地址；不监听 `0.0.0.0`、`::`、回环、公网。测试可显式 `allowLoopbackForTests`，生产入口不暴露该选项。
- 协议常量：proto=2；AES-256-GCM 12-byte nonce / 16-byte tag；HKDF-SHA256（pair: salt=instanceId、info=`dsh-pair-v2`；session: salt 空、info=`dsh-v2|up`/`down`/`sig`）；`seal` 形状 `nonce||ciphertext||tag`。
- 向量文件里是 hex，线上是 base64 / base64url（按契约）。不得改写或复制向量文件。
- 所有已认证业务请求必须带 `X-Dsh-Proto: 2`；缺协议头返回 `e2ee-required`，绝不回退明文或 legacy HMAC token。
- 鉴权顺序：凭据 → 方法/路径式验签在密文上 → ±5 分钟时钟 → 非 GET nonce 防重放 → 解封。错误响应明文；成功业务响应封成 `{v:2,n,c}`，下行 AAD 绑定请求 ts 与 nonce。
- 设备凭据只存 SHA-256；`deviceKey` 必须保存以便验签。配置/设备文件权限尽力设 0600，保存用同目录临时文件 + rename 原子替换。
- 配置/身份目录默认 `~/.dsh/lan-host`（若设 `DSH_HOME` 则为 `$DSH_HOME/lan-host`，`DSH_LAN_HOST_HOME` 可覆盖）；测试注入临时目录，不碰用户真实配置。
- 包名/工作名 `dsh-lan-host`，插件 id `dsh-lan-host`；与官方 `dsh-mobile-plugin` 共存前需禁用官方插件（两者会争用扫码入口，后续写入文档）。
- 本轮不实现会话/工作区/文件等 DSH 域接口、PC 面板、mDNS 发现、二维码渲染、Windows 防火墙自动化。`/status` 最小响应不得宣称已有这些能力。

## Review Focus

- 任何启动路径都不能悄悄监听回环 / 公网 / 全接口；配置了不合法或不属于本机的地址时，不创建监听且给出明确错误状态。
- 端口占用：自动模式先重试原端口，仍占用则换内核分配端口并把实际端口写回配置；固定模式不换口并报错。
- 配对：错误票据、畸形封包、缺 `sealed` 的旧形状、错误 `instanceId`、超限 body、失败过多都要被拒；成功后同一张票据不能二次配对。
- 凭据：未知、过期、被吊销的 token 返回可区分的明文 401；`X-Dsh-Device-Credential` 优先于 `Authorization: Bearer`；吊销后立即 401。
- 信封：错 key / 跨方向 key / 错 AAD / 改密文 / 错签名 / 缺头 / 超时 / 重放（非 GET）都拒绝且不泄漏明文；GET 不记重放；成功响应必须能被手机用 down 密钥解开；GET 空 body 可正常解封。
- 持久化：凭据文件里不出现 token 原文；配置损坏或被并发写时不要静默重置身份；测试结束后关闭服务器、不留定时器。
- 无公网能力：`host/` 源码与 `package.json` 不得出现出站 HTTP/WS 客户端、外部域名或第三方运行依赖（测试扫描）。

---

### Task 1: `host/` 包骨架与协议 v2 原语

**Files:** `host/package.json`, `host/cordis.patch.yml`, `host/lib/protocol.js`, `host/test/protocol.test.js`

**Interfaces (Produces):**
- `PROTO_VERSION=2`, `NONCE_BYTES=12`, `TAG_BYTES=16`, `KEY_BYTES=32`
- `base64Url(buf)/base64(buf)/decodeBase64Url(text)/decodeBase64(text)` — 严格校验字母表并回编码比对，拒绝非规范形式。
- `derivePairKey(ticketBuf, instanceId)`, `deriveSessionKeys(deviceKeyBuf) -> {up,down,sig}`（Buffer）
- `pairAad(instanceId)`, `upAad(method,path)`, `downAad(method,path,ts,nonce)`, `sseAad(path,ts,nonce,seq)`, `fileAad(path,nonce,seq)`, `paramsAad(ts,nonce)`
- `sealWithNonce(key, nonce, plaintext, aad)`, `seal(key, plaintext, aad)`, `open(key, sealed, aad)`
- `canonicalString({method,path,query,ts,nonce,bodyBytes})`, `sign(keySig, canonical)`, `verifySignature(keySig, canonical, presented)`

- [x] 写 `host/test/protocol.test.js`：读取 `../dsh-mobile-plugin-app-v0.5.201/test/e2ee-vectors.json`，逐字节断言 pairKey、keyUp/Down/Sig、pairSealed/upSealed/downSealed/paramsSealed、canonical、signature；负例覆盖篡改 tag/密文、错 AAD、错方向 key、截断 <28、短 key/nonce、畸形 base64、错误签名/长度/编码；`seal()` 随机 nonce 且可解开；中文 UTF-8 明文字节完全一致。先运行 `node --test host/test/protocol.test.js` 确认因缺 `lib/protocol.js` 失败（RED）。
- [x] 实现 `host/lib/protocol.js`（只用 `node:crypto`，`createCipheriv('aes-256-gcm')` 输出 `nonce||ct||tag`，严格解码，`timingSafeEqual`）。
- [x] `host/package.json`：`"type":"module"`, `"main":"lib/index.js"`, `"bin":{"dsh-lan-host":"bin/dsh-lan-host.js"}`, `"scripts":{"test":"node --test --test-concurrency=1"}`, `"dsh":{"bundle":{"patch":"./cordis.patch.yml"}}`, 无 dependencies；`cordis.patch.yml` 用 `- insert: [{id: dsh-lan-host, name: 'dsh-lan-host'}]` 形状。运行 `npm test --prefix host`（或 `node --test ...`）→ GREEN。
- [x] 提交：`feat(host): add independent protocol v2 primitives`.

### Task 2: 私网地址、配置仓与设备凭据仓

**Files:** `host/lib/lan-network.js`, `host/lib/config.js`, `host/lib/devices.js` + tests `lan-network.test.js`, `config.test.js`, `devices.test.js`

**Interfaces:**
- `isPrivateIpv4(address)`, `listLanCandidates(interfaces=os.networkInterfaces()) -> [{name,address,netmask}]`, `assertBindablePrivateIpv4(address,{interfaces,allowLoopback=false}) -> true|throw Error(code)`
- `defaultDataDir({env=process.env,homedir=os.homedir()})`, `openConfigStore(file,{now,hostname,randomBytes}) -> {get(), update(patch), rotateTicket(now?), file}`；schema version 1：`instanceId`(8 hex)、`name`、`lanBindAddress`(空或 IPv4)、`lanPort`(1024..65535 默认 51887)、`lanPortFixed`(bool 默认 false)、`pairingTicket`(43 字符 base64url)、`createdAt`、`lastPairedAt`。首次打开自动生成身份+票据并落盘（0600）；损坏 JSON 拒绝加载，不静默覆盖。
- `openDeviceStore(file,{now,randomBytes,randomUUID,ttlMs=365天}) -> {issue({instanceId,device,deviceKey,keyId,ttlMs?}), lookupToken(token,instanceId), findByKeyId(keyId,instanceId), revoke(record), isLive(record), list(instanceId), file}`。凭据形态 `<instanceId>.<expSec>.<43 base64url>`；记录 `{instanceId,deviceId,tokenHash,keyId,deviceKey,createdAt,expiresAt,revokedAt,lastSeenAt, ...安全裁剪的device元信息}`；只存 token 的 SHA-256，不存 token 原文。

- [x] RED→GREEN 测试：10/8、172.16/12、192.168/16 通过；127/8、169.254、公网、0.0.0.0、100.64 拒绝；list 仅返回 non-internal 私网 IPv4；不属于本机网卡的私网地址拒绝；allowLoopback 时 127.0.0.1 才通过。配置首次生成/重载持久/rotateTicket 改变票据/坏 JSON 抛错/原子写入无残留 tmp。设备 issue 返回 token、文件无 token 原文、lookup 可区分 active/expired/revoked、keyId 冲突拒绝、不泄漏 `tokenHash`/`deviceKey` 到状态列表。
- [x] 实现三个模块并跑 `npm test --prefix host` → GREEN。提交：`feat(host): add private LAN validation and persistent config/device stores`。

### Task 3: 请求守卫（凭据 → 验签 → 时钟 → 重放 → 信封）

**Files:** `host/lib/envelope.js`, `host/lib/pair-throttle.js` + tests `envelope.test.js`

**Interfaces (Produces):**
- `headerOf(req,name)`、`presentedCredential(req)`（`X-Dsh-Device-Credential` 优先，其次 `Authorization: Bearer`）
- `createReplayCache({now,windowMs=300000}) -> {has(keyId,nonce),remember(keyId,nonce,ts),size()}`
- `authOutcome(req,{devices,instanceId,now}) -> {ok:true,record,credential}|{ok:false,reason:'unauthorized'|'credential-unknown'|'revoked'|'expired'}`；`authFailureBody(reason)` 按上游中文错误码映射。
- `openEnvelope({method,path,query,headers,rawBody,record,now,replay}) -> {ok:true,keys,request:{ts,nonce},body,params}|{ok:false,status,code,extra?}`；实现 §2.3 的全部顺序/错误码，包括可选 `X-Dsh-Params` 解密返回 `params`（不解密时 `params=null`）。
- `sealResponseEnvelope({method,path,request,keys,payload,nonce?}) -> {v:2,n,c}`（`n=base64url(nonce)`、`c=base64(ciphertext||tag)`）。
- `createPairThrottle({now,maxFailures=8,windowMs=60000}) -> {check(key)->{allowed,retryAfterSec},fail(key),clear(key)}`。

- [x] 先写失败测试：用固定事务向量/自造密钥构造头与 body，验证成功解封、`body` 一致、`params` 字段还原；负例覆盖缺 key-id/缺签名部分/错签名（含签名后改 body 一字节）/错 keyId/错方向或篡改密文/空 body GET/JSON 坏信封/clock-skew（附 serverTime）/重放（POST 第二次 409，GET 不记）/错误 params；authOutcome 四类 reason；Bearer 兜底与独立头优先；明文凭据不落日志。
- [x] 实现并 GREEN；提交：`feat(host): add v2 request guard with clock and replay checks`.

### Task 4: 私网 HTTP 服务 + 配对 + 最小已认证接口

**Files:** `host/lib/server.js`, `host/lib/host.js` + tests `server.integration.test.js`, `host.test.js`（测试可用 `createLanHost({dataDir:tmp, allowLoopbackForTests:true, bindAddressOverride:'127.0.0.1', portOverride:0?})`；生产启动仍需真实私网地址）

**Interfaces:**
- `createLanHttpServer({instanceId,name,currentTicket,rotateTicket,devices,replay,now,bindAddress,port,fixed,retryDelays,version,throttle,logger}) -> {start(),stop(),port(),url(),address()}`；`start()` 自动重试/换口并调用 `onPortChanged(actualPort)`（或返回实际端口由 host 保存）。
- `createLanHost({dataDir?,now?,hostname?,randomBytes?,networkInterfaces?,allowLoopbackForTests?,bindAddressOverride?,portOverride?,retryDelays?,logger?}) -> {start(),stop(),status(),pairing(),candidates(),config,devices}`；`status()` 至少 `{state:'stopped'|'needs-address'|'error'|'listening', address, port, url, instanceId, name, error}`。
- 路由：`GET /api/mobile/v1/health`（明文 `{ok:true,service:'dsh-mobile-plugin',implementation:'dsh-lan-host',instanceId,apiVersion:'1'}`）、`POST /api/mobile/v1/pair` 与别名 `/__lan_pair`（sealed v2 握手；旧形状 400 对应 code；成功后轮换票据；429 限流）、`GET /api/mobile/v1/status`（guarded，返回 LAN-only 最小状态）、`POST /api/mobile/v1/device-credential/revoke`（guarded，吊销当前设备）、其余 404 明文 `{ok:false,error:{code:'not-found'}}`。不暴露任何公网配置/中转/远程路由。

- [x] 先写集成测试（用内置 `http.request` 直连回环测试口，不使用任何外部网络）：health 明文；完整客户端配对 → 解封拿到 token/cookie/deviceId/credentialExpiresAt/lanUrls → 原票据二次配对 401；旧 proto / 无 sealed code 正确；非法 JSON/错误 sealed 401；body 超限 413；`status` 未带凭据 401 unauthorized，被吊销后 401 device-revoked；v2 加密 status 200 且响应用 down key 按请求 AAD 解开；POST revoke 后凭据立即失效；POST 重放 409。端口占用测试：占用首选端口 → 自动换口且配置写回新端口；`lanPortFixed=true` → state=error 且不换口。无地址 → state=needs-address 不监听；公网/回环地址（无测试开关）→ state=error 不监听。
- [x] 实现并跑全套测试；`host/` 源码/依赖扫描测试：`package.json` 无 dependencies/devDependencies，`host/lib` 无出站 HTTP/WebSocket 客户端、无外部 URL、无 relay/tunnel/p2p 模块名。提交：`feat(host): add private-address HTTP server, pairing and minimal guarded API`。

### Task 5: Cordis 入口、CLI、文档与最终验证

**Files:** `host/lib/index.js`, `host/bin/dsh-lan-host.js`, `host/README.md`, `host/test/plugin.test.js`, root `README.md`（更新当前状态/下一步）

**Interfaces:** `lib/index.js` 命名导出 `name='dsh-lan-host'`, `inject=[]`, `apply(ctx)`；用 `ctx.effect(() => { void host.start(); return () => host.stop() }, 'dsh-lan-host: lan server')` 风格持有生命周期；环境变量 `DSH_LAN_HOST_HOME` 指定配置目录，可选 autostart；启动错误只写日志不崩宿主。CLI：`node host/bin/dsh-lan-host.js init --address <private-ip> [--port 51887] [--fixed] [--name <name>]` 校验并保存；`... run` 启动并打印 URL/配对载荷字段（ticket 属于一次性资格，注意屏幕上会显示）；`... status` 可省略。若启动时缺地址，列出候选私网地址和提示。

- [x] 测试：mock ctx 捕获 effect 清理函数，确保 start/stop 可调用、不抛；CLI init 在临时 `DSH_LAN_HOST_HOME` 下生成配置且拒绝公网地址。
- [x] 写 `host/README.md`（当前能力/未实现项、配置目录、CLI 用法、安全边界、与官方插件冲突提示）；更新根 `README.md` 当前状态与地图，不改写设计文档与上游快照。
- [x] 最终验证：`npm test --prefix host`（全部通过并记录数量）→ `git status` 干净；fresh reviewer 审查 `main..HEAD`；无 Critical/Important 后收尾提交。若有 Minor 与 scope rulings 记录进最终回复与 `docs/superpowers/reviews/`。

## 收尾核对

- [x] 上游快照未改（`git diff be0e29d -- dsh-mobile-plugin-app-v0.5.201` 为空）；Android `:protocol:test` 仍 21 项通过（路径未变）。
- [x] `host/` 无任何第三方运行依赖、无出站客户端代码、无公网线路；只有显式私网 IPv4 监听。
- [x] 新提交全部在 `phase1/host-lan-core` 分支；完成后征询是否合并 main。

### 完成记录（2026-12-20）

- fresh reviewer（`host-reviewer`，范围 `675daf3..1b7bd74`）初评 **With fixes**：2 个 Important（票据轮换落盘失败仍回 200；start/stop 并发/取消会泄漏监听）。另把两条 Minor 按方案约束重判为 Important 并修复：Cordis 配置暴露测试用回环/覆盖开关；损坏配置会让 `apply` 抛出而不是只记日志。
- 修复均先写复现测试并看到 RED，再实现到 GREEN（详见 [review record](../reviews/2026-12-20-host-lan-core.md)）：配对改为在签发凭据/回 200 之前先持久化轮换票据，失败回 500 且不签发凭据；`createLanHost` 加 single-flight 与 lifecycle epoch，`stop()` 等待/取消挂起启动；`apply` 只从配置读取 `dataDir`，测试注入走显式第三参数；初始化异常被捕获并返回 error 状态宿主。
- 最终验证：`node --test --test-concurrency=1 host/test/*.test.js` 与 `npm.cmd test --prefix host` 均 **63 tests / 63 pass / 0 fail**（不带 `--test-force-exit` 正常退出，证明无服务器句柄泄漏）；Android `:protocol:test` 仍 21 项通过；`git diff be0e29d -- dsh-mobile-plugin-app-v0.5.201` 为空。真实私网地址 `192.168.0.101` 临时端口 smoke 改后仍返回 health 200（进程已停止，临时配置已删）。
- 其它评审 Minor 与 scope rulings 记录在 review record 与本轮最终回复，未做二轮复审。
- 仍待真实 DSH profile 集成与真机验证；未合并 main（见最终回复）。
