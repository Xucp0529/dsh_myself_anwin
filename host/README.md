# dsh-lan-host · 独立 LAN-only 宿主内核（阶段 1A）

这是 `host/` 目录里**独立实现**的 Node.js ESM 包 `dsh-lan-host`。它只做局域网远程 DSH 所需的宿主能力，不引用、不复制、不修改 `dsh-mobile-plugin-app-v0.5.201/` 里的上游实现；上游只作为协议契约与行为参考。

- 零第三方运行依赖（只用 Node 内置模块），无 npm install 步骤。
- 只绑定用户明确选择的**本机私网 IPv4 地址**；没有 relay、公用中转、穿透、P2P、QUIC、远程电脑或自动更新代码。
- 当前是**阶段 1A 内核**：已打通协议 v2 扫码票据配对、每设备凭据、加密请求/响应信封与最小状态接口；**还没有接入 DSH 会话、文件、工作区、模型等业务接口**。

## 快速开始

需要 Node.js ≥ 22（本机 Node 24 已验证）。在仓库根目录运行：

```powershell
# 1) 选择一个本机私网 IPv4（失败时会列出候选；本机当前是 WLAN 192.168.0.101）
node host/bin/dsh-lan-host.js init --address 192.168.0.101 --port 51887

# 2) 启动，只监听上面这个地址。终端会打印带一次性 ticket 的配对载荷。
node host/bin/dsh-lan-host.js run
```

- 配置目录默认 `~/.dsh/lan-host/`；设置 `DSH_HOME` 时是 `$DSH_HOME/lan-host/`；`DSH_LAN_HOST_HOME` 可覆盖（测试用它隔离真实数据）。
- 目录内有 `config.json`（实例号、电脑名、绑定地址、端口、一次性配对票据）和 `devices.json`（设备记录，只存 token 的 SHA-256 与验签必需的 `deviceKey`）。写入使用同目录临时文件 + rename，权限尽力设 0600。
- 首次使用 `init` 会自动生成 8 位实例号与 32 字节随机配对票据。配对成功后票据立即轮换，旧二维码/旧载荷不能再次配对。轮换（新票据落盘）发生在签发凭据和回 200 之前；落盘失败会回 500、不签发任何凭据，绝不把已返回成功的旧票据留在可用状态。
- `run` 当前只打印配对载荷 JSON（`{v:1,type:"dsh-lan-host",name,instanceId,ticket,urls,...}`），**尚未生成二维码图片**；后续 PC 面板/安卓扫码会消费同一形状。
- 要停掉前台宿主按 Ctrl+C。尚未做 Windows 服务、防火墙自动配置、开机自启。

也可以作为 Cordis 插件加载：`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`，入口导出 `name='dsh-lan-host'`、`inject=[]`、`apply(ctx, config?)`。`apply` 用 `ctx.effect` 启动/停止宿主；`apply` 会捕获初始化异常（例如损坏的配置/凭据文件），只写日志并返回 `state:"error"` 的失效宿主对象，不从入口抛出。插件配置**只接受 `dataDir` 一个键**；`allowLoopbackForTests`、`bindAddressOverride`、`portOverride` 等测试注入不能通过 Cordis 配置打开。**尚未在真实 DSH profile 中集成验证**（只用 mock ctx 测过生命周期）；也**不要同时启用官方 `dsh-mobile-plugin`**，两者会争用同一组配对入口。

本包的配置仓/凭据仓按**单宿主进程**设计（文件整体原子替换，但没有跨进程锁或读-改-写合并）。宿主运行期间不要用 CLI `init` 改地址/端口，也不要同时运行第二个宿主实例；需要改地址时先停宿主，改完再启动。同一时刻多次 `start()` 会复用同一个启动任务；在启动/重试尚未完成时 `stop()` 会取消并等待它清理完监听。

## 已实现的路由

只有下列路径存在，其余一律 `404 {"ok":false,"error":{"code":"not-found"}}`：

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /api/mobile/v1/health` | 公开、明文 | `{ok:true,service:"dsh-mobile-plugin",implementation:"dsh-lan-host",instanceId,apiVersion:"1"}`；`service` 保持契约兼容值 |
| `POST /api/mobile/v1/pair`（别名 `/__lan_pair`） | 一次性票据封包 | 只收协议 v2 `{instanceId?, sealed}`；成功回 `{ok:true,proto:2,sealed}`，明文里是 token/cookie/deviceId/credentialExpiresAt/serverTime/hostPlatform/lanUrls 等 |
| `GET /api/mobile/v1/status` | 已配对 + v2 信封 | 最小 LAN-only 状态：实现名、版本、实例号、电脑名、`mode:"lan-only"`、绑定地址/端口/URL、serverTime、凭据到期时间；没有任何 relay/p2p/cloudflare 字段 |
| `POST /api/mobile/v1/ping` | 已配对 + v2 信封 | LAN 连通性诊断：`{ok:true,pong:true,echo:<解密的请求体>}`，也用于验证 POST 重放防护 |
| `POST /api/mobile/v1/device-credential/revoke` | 已配对 + v2 信封 | 吊销当前设备凭据，回 `{ok:true,revoked:true}`；下一发立即 `401 device-revoked` |

配对错误形状与上游契约一致：带 `proto` 的旧二维码形状回 `400 legacy-pairing-retired`，无 `sealed` 的六位码形状回 `400 pairing-code-retired`；非法 JSON `400`；解票失败统一 `401 {"ok":false,"error":"配对码错误"}`；配对请求体上限 24 KiB；同一 IP 默认 60 秒窗口内失败 8 次后 `429`（带 `Retry-After`）。

已认证请求的固定顺序：`X-Dsh-Device-Credential`（或 `Authorization: Bearer`）→ 凭据库状态 → `X-Dsh-Proto: 2` → `X-Dsh-Key-Id` → 对**线上密文字节**验 `X-Dsh-Sig` → ±5 分钟时钟窗 → 非 GET nonce 防重放 → 解 AES-256-GCM 请求信封 → 解可选的 `X-Dsh-Params`。成功响应封成 `{v:2,n,c}`，下行 AAD 绑定该请求的 ts 与 nonce；401/403/503 及所有带 `code` 的错误都保持明文。缺失 `X-Dsh-Proto` 返回 `400 e2ee-required`，**没有任何明文回退**。

凭据形状是 `<instanceId>.<expSec>.<43 字符 base64url>`，有效期默认 365 天；`devices.json` 不保存凭据原文。配对成功后默认全权（与方案一致），当前代码还没有细粒度权限或原子续期。

## 地址与端口

- 只接受 RFC1918 私网 IPv4（10/8、172.16/12、192.168/16）且必须实际挂在当前网卡上；拒绝 `0.0.0.0`、`127.0.0.1`、`169.254/16`、`100.64/10`、公网 IP 和未分配地址。回环仅存在于测试专用的 `allowLoopbackForTests` 选项，CLI 与 Cordis 入口不会打开它。
- 只调一次 `server.listen(port, bindAddress)` 绑定该 IPv4；**没有 IPv6 监听，也不会监听 `0.0.0.0` 或 `::`**。这是 LAN-only 宿主，不是上游 `lan-proxy` 的封装。
- 默认端口 `51887`。未勾选固定端口时：先对原端口重试两次（250ms/750ms），仍被占用就让内核另分可用端口，并把实际端口写回 `config.json`。`--fixed` / `lanPortFixed=true` 时占用即报错，不换口、不覆盖配置。
- 没有选择地址时 `start()` 返回 `state:"needs-address"` 且不监听；地址不合法或不属于本机时 `state:"error"` 且不监听。

## 还没做 / 不能声称的

- **没有会话、工作区、Git、文件、审批、提问、模型等 DSH 业务接口**；`/status` 是领域无关的最小状态。下一阶段要把 Cortex/DSH 的会话能力接进来。
- 没有 PC 管理面板/二维码渲染；没有 mDNS/Bonjour 发现（目前靠二维码载荷或手填地址）；没有 Windows 防火墙自动化或安装器；没有 IPv6/多网卡并发选择 UI。
- 没有设备列表管理 UI/独立解绑接口（只有当前设备自解绑）；没有自动续期、租约轮换、审计日志。
- 没有与真实 DSH 运行时的集成验证（Cordis 入口只做了 mock ctx 生命周期测试）。
- 没有在小米 15 真机或真实局域网完成端到端联调。

## 安全边界（S1，不加 TLS）

只用于你控制的**可信私人局域网**。配对后的业务正文受协议 v2 的 AES-256-GCM 与 HMAC-SHA256 保护，但 HTTP 头（包括 `X-Dsh-Device-Credential` 设备凭据）、请求路径等元数据在网络上仍是明文，可被同网嗅探/中间人利用；v2 不是 HTTPS，也不能宣传成“全链路加密”。配对票据等同于二维码资格，终端打印出来后不要截图转发。局域网外没有任何监听或回退路径。

## 代码地图与测试

```text
host/
  package.json / cordis.patch.yml
  bin/dsh-lan-host.js        init / run CLI
  lib/protocol.js            protocol v2 字节原语（不碰 HTTP）
  lib/envelope.js            鉴权/验签/时钟/重放/解封/封响应
  lib/pair-throttle.js       配对失败窗口
  lib/config.js              身份配置仓（首次生成，损坏拒绝覆盖）
  lib/devices.js             设备凭据仓（只存 token 哈希）
  lib/lan-network.js         私网 IPv4 候选与绑定校验
  lib/server.js              唯一 HTTP 入口（健康/配对/status/ping/revoke）
  lib/host.js                配置+设备+服务装配、端口状态
  lib/index.js               Cordis 生命周期胶水
  test/*.test.js             node:test（向量、存储、守卫、HTTP 集成、CLI、源码扫描）
```

在仓库根目录运行全部测试：

```powershell
node --test --test-concurrency=1 host/test/*.test.js
# 或在 host/ 目录：npm test
```

当前 63 项测试全部通过；覆盖上游 `e2ee-vectors.json` 的逐字节校验、严格编码、私网校验、配置/凭据损坏拒绝、Token 哈希落盘、配对→加密 status→ping→revoke 完整闭环、错误码、时钟偏差、重放、端口占用换口与固定端口失败、票据落盘失败 fail-closed、并发/取消启动生命周期、CLI init/run 拒绝路径，以及“零第三方依赖 + 无出站客户端/公网线路模块”的源码扫描。Android `:protocol:test` 的 21 项向量测试不变。

设计依据与取舍见 [方案 v5](../docs/安卓-PC局域网远程DSH方案.md) 与 [阶段 1A 计划](../docs/superpowers/plans/2026-12-20-host-lan-core.md)。
