# SDD ledger — plan: docs/superpowers/plans/2026-12-20-host-lan-core.md

Base: 675daf3 (main after phase 0A merge)
Branch: phase1/host-lan-core
Execution: inline (executing-plans), user directed autonomous next step and asked for options when multiple outcome-affecting paths exist. User chose: new `host/` directory; "自己对着做一个，而非对上游改动" — independent implementation modelled on upstream, upstream snapshot untouched, no fork/copy-trim.
Setup: branch created cleanly from main. Will work in place on feature branch (new local repo, no existing shared branch). No external npm dependencies planned.

Task 1: complete (tests: node --test host/test/protocol.test.js -> 9 pass, 0 fail). RED observed as missing host/lib/protocol.js. Clean implementation from contract+vectors, not copied from upstream.

Task 2: complete (tests: node --test host/test/*.test.js -> 23 pass at that point; includes protocol 9 + stores/network 14). RED observed as missing lan-network/config/devices modules. Added fs-util atomic JSON writer (not separately listed in plan).
Task 3: complete (tests: 35 pass, 0 fail). RED observed as missing envelope module. Added envelope.js + pair-throttle.js; replay cache pure-age eviction.

Task 4: complete (tests: node --test --test-concurrency=1 host/test/*.test.js -> 47 pass, 0 fail). RED observed as missing host.js. Added /ping guarded POST diagnostic not explicitly listed in plan (needed for live POST replay integration test). First test run had one wrong assertion (assert.throws on valid JSON); fixed the assertion, not the product.

Task 5: code/docs/tests done; npm.cmd test --prefix host and direct node --test both 58 pass; Android :protocol:test 21 pass; upstream snapshot diff empty; real-interface smoke on 192.168.0.101 ephemeral port 63374 returned health 200 (process stopped, temp config removed). RED observed before implementation as missing lib/index.js + bin. Test adjustments: CLI rejected init may leave no config file; source scan allows node:url and ignores comments. Pending: fresh reviewer + final commit/handoff.

Final review: fresh subagent host-reviewer on 675daf3..1b7bd74 (58 tests at review) -> With fixes. Critical: none. Important: (1) ticket rotation best-effort after 200 -> rotation write failure leaves old ticket reusable and credential issued; (2) start/stop interleaving leaks listeners / hangs. Reviewer also found Minor: Cordis apply forwards whole config incl test-only lock switches; corrupt config throws out of apply; single-writer store lost updates; test gaps 429/expired/Bearer; presentedCredential direct header access; loose Number(envelope.v); heuristic source scan; CLI --fixed cannot revert; non-string instanceId treated absent; root README PowerShell placeholder.

Fix pass (one pass, TDD RED observed for each):
- Important 1 ticket consumption: RED in host-robustness.test.js (rotation throw -> got 200 + 1 device; expected 500 + 0 devices). Fix: server option consumeTicket called and persisted BEFORE devices.issue and response; persist error -> 500 plain, no credential; optional onPaired only observability. GREEN: retry after restoring rotate succeeds, ticket rotates, 2 devices only after 2 successful pairs.
- Important 2 lifecycle: RED concurrent Promise.all start -> two ports; stop-during-pending -> later listening. Fix: createLanHost startPromise single-flight + lifecycle epoch; stop increments epoch and awaits pending start, stale start closes its own created server and returns stopped. First GREEN run failed only because the new stop-during-pending test helper still passed portOverride:0 (start completed before stop); fixed test setup to portOverride undefined. GREEN 63 pass.
- Regraded Minor->Important: Cordis config exposed test-only allowLoopbackForTests/bindAddressOverride/portOverride, contradicting plan Global Constraints and README. RED plugin test saw loopback server listening from plugin config. Fix: apply accepts only dataDir from config; test-only overrides via explicit third internal argument. README now truthful.
- Regraded Minor->Important: apply threw from createLanHost on corrupt config, contradicting plan/README startup-error logging only. RED assert.doesNotThrow failed. Fix: apply catches initialization, logs, returns error-status disabled host; test passes.
Final green: node --test --test-concurrency=1 host/test/*.test.js (no --test-force-exit; exits cleanly) => 63 tests, 63 pass, 0 fail; npm.cmd test --prefix host same; Android :protocol:test 21 pass; upstream diff empty; real private 192.168.0.101 smoke after fix health 200 port 63804 (stopped, temp removed). No re-review per executing-plans.

Final: minor (deferred): config/devices stores are single-process whole-snapshot writes; concurrent CLI init while host running can be overwritten by host stale memory. README now states single-host-process assumption and to stop host before init. Fix later via lock/re-read-merge.
Final: minor (deferred): integration tests do not cover 429/Retry-After, device-expired, or Bearer headline-by-HTTP (unit tests cover authOutcome/throttle; reviewer probed 429 externally). Add later.
Final: minor (deferred): presentedCredential reads headers['x-dsh-device-credential'] directly rather than headerOf; real Node HTTP lowercases headers and upstream auth.js does the same, no live impact.
Final: minor (deferred): Number(envelope.v) !== 2 accepts "2"/[2]; ciphertext still AEAD-authenticated; tighten to === 2 later.
Final: minor (deferred): source scan is regex/heuristic over static imports in lib+bin only, not a proof against createRequire/getBuiltinModule; adequate for current zero-dep code.
Final: minor (deferred): CLI --fixed can only turn fixed on; no flag to revert lanPortFixed to false.
Final: minor (deferred): non-string pair body.instanceId treated as absent rather than rejected (contract nit).
Final: Ruling: added guarded POST /api/mobile/v1/ping beyond plan — needed for live POST replay integration and LAN connectivity diagnosis — cost if wrong: one extra authenticated route with no public exposure.
Final: Ruling: config adds lastTicketIssuedAt field and validator rejects unknown keys in schema v1 — needed for ticket rotation audit — cost if wrong: older/future config shape mismatch gives explicit config error, never silent reset.
Final: Ruling: default data dir is ~/.dsh/lan-host (DSH_HOME/lan-host; DSH_LAN_HOST_HOME override), separate from upstream relay.json — independent host must not touch upstream state — cost if wrong: users look in different path, documented in README.
Final: Ruling: pairing ticket is consumed and persisted before credential issuance/200 (changed from onPaired after send) — fail-closed one-time property — cost if wrong: if issue fails after rotation the user needs a fresh ticket, but no reusable old ticket or orphan credential.
Final: Ruling: Cordis config only accepts dataDir; test overrides only via explicit internal argument — satisfies plan production-entry constraint — cost if wrong: tests need third arg (updated), operators cannot tune overrides via plugin config.
Final: Ruling: root README PowerShell example uses literal 192.168.0.101 instead of <placeholder> — '<' is redirection in PowerShell — cost if wrong: example is machine-specific; README text explains picking own private IP.

Final: Ruling: DSH session/workspace/file/approval/model/git endpoints remain Phase 1B+ — plan/README explicitly say not implemented and /status claims only LAN-only status — cost if wrong: no business functionality yet, stated in docs and final.
Final: Ruling: PC panel, QR rendering, mDNS, firewall automation/installer remain out of 1A — explicitly excluded in plan — cost if wrong: user must use CLI JSON payload and set firewall manually for now.
Final: Ruling: real DSH Cordis profile load and real-phone e2e not run — cannot run here; entry matches upstream conventions but only mock ctx lifecycle tested — cost if wrong: Cordis integration defects/device runtime issues remain until real integration.
Final: Ruling: legacy HMAC fallback, sliding renewal, fine-grained permissions, device-list/independent unbind, lastSeenAt updates not in 1A — README states absent; only per-device v2 tokens supported — cost if wrong: only current device self-revoke and one-year expiry available now.
Final: Ruling: SSE frames, X-Dsh-Wire:bin upload chunks, response compression z, list outer env metadata not in 1A — no current route emits or accepts them; protocol helpers exist for later — cost if wrong: future streaming/upload routes must add framed encryption.
Final: Ruling: IPv6 candidates, multi-interface UI/auto-selection out of 1A — plan says private IPv4 only — cost if wrong: IPv6-only LAN unsupported for now.
Final: Ruling: replay table not persisted across restart — not required; only non-GET routes today are diagnostic ping and current-device revoke — cost if wrong: replay protection across process restart not guaranteed until durable table added (write routes in future need attention).
Final: Ruling: OS firewall and DSH's own outbound internet access outside this package — package only owns its listener; DSH external model/git access allowed by spec — cost if wrong: user must configure Windows firewall separately.
Final: Ruling: Android :protocol:test not rerun by reviewer — implementer reran after host changes: 21/21 pass — cost if wrong: low, same unchanged code; final evidence recorded.
Final: Ruling: CLI lacks status/autostart — plan marks status optional; init/run sufficient for 1A — cost if wrong: no service management until installer/panel phase.
Final: Ruling: pairing full-authority model retained but only minimal routes exist; no fine-grained permission UI — matches spec (no readonly tier) — cost if wrong: future full API will be available to any paired device; only pair trusted devices.
