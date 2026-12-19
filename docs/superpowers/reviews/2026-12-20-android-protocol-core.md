# SDD ledger — plan: docs/superpowers/plans/2026-12-20-android-protocol-core.md

Base: be0e29d (main baseline: design v5 + upstream 0.5.206 snapshot)
Branch: phase0/android-protocol-core
Execution: inline (executing-plans), user authorized autonomous next step 2026-12-20.

Setup: fresh git repo created; baseline committed on main; feature branch cut. Working in place rather than a linked worktree (new local repo, no existing branch to protect; user said proceed autonomously). Android SDK installing to D:\Android\sdk; GRADLE_USER_HOME=D:\gradle-home planned.

Task 1: complete (tests: `.\\gradlew.bat :protocol:test --tests '*VectorFixtureTest'` → BUILD SUCCESSFUL, 1 PASSED). Ruling: app module inclusion deferred to Task 5; :protocol stays Android-SDK-independent. Gradle wrapper distributionUrl reset to standard services.gradle.org URL; local runs use cached D:\\gradle-home distribution.
Task 2: complete (tests: :protocol:test -> BUILD SUCCESSFUL, 6 PASSED). RED observed as unresolved DshEncoding/ProtocolV2 compile errors. Test expectation corrected: 12 bytes is a multiple of 3 so standard base64 of it has no padding (padding check now uses one byte Zg==).
Task 3: complete (tests: :protocol:test -> BUILD SUCCESSFUL, 14 PASSED). RED observed: unresolved pairAad/upAad/downAad/sseAad/fileAad/paramsAad/sealWithNonce/seal/open. Four sealed vectors match byte-for-byte; tamper/wrong-AAD/wrong-key/truncation fail closed.
Task 4: complete (tests: :protocol:test -> BUILD SUCCESSFUL, 21 PASSED). RED observed: unresolved canonicalString/sign/verifySignature. Canonical and signature match the vector; negatives return false / throw as specified.
Task 5: complete (tests: .\\gradlew.bat :protocol:test --rerun-tasks :app:assembleDebug -> BUILD SUCCESSFUL in 13s; JUnit XML total 21 tests, 0 failures/errors/skipped; app-debug.apk 9,454,758 bytes). AAPT badging: package com.dshmobile.lan, minSdk 26, targetSdk 35, launchable MainActivity, no INTERNET permission. No Android device connected (adb devices empty), so install/launch on Xiaomi 15 not verified.

Extra verification: .\\gradlew.bat :app:lintDebug -> BUILD SUCCESSFUL, 0 errors / 2 warnings (MissingApplicationIcon; allowBackup deprecation). git diff --check reports CRLF trailing-whitespace only in generated android/gradlew.bat. Fresh upstream vector still unchanged.

Final review: fresh subagent reviewer (deepseek-account/deepseek-flash), range be0e29d..cc98e7a -> no Critical, no Important, 4 Minor; Ready to merge: Yes. It independently re-ran 21 tests and probed RFC 5869 A.1, US-ASCII default charset sealing, and empty-plaintext AEAD; all matched.

Final: minor (deferred): "strict" base64/base64url checks only the alphabet; non-canonical trailing bits and padded base64url are accepted (matches Node Buffer behaviour; not a MAC forgery, only matters if a later layer keys identity on signature text). Would require re-encode equality + extra negative tests.
Final: minor (deferred): extra pinning tests missing for non-UTF-8 default charset, more malformed base64 shapes, HKDF multi-block/non-empty-salt vectors, non-ASCII canonical/AAD, ticket length 33, one-byte body digest change. Reviewer probed (a)-(c) externally and they are correct today.
Final: minor (deferred): android/gradlew is 100644, missing executable bit for Linux/macOS clones; Windows gradlew.bat + PowerShell docs work.
Final: minor (deferred): plan tracking was stale at review time (closure checkboxes now ticked in the closing commit); placeholder copy differs slightly from the plan's literal example; VectorFixture helpers are top-level functions instead of object members. No functional effect.
Final: minor (deferred): lint warnings MissingApplicationIcon and allowBackup deprecation; debug wrapper/placeholder phase, not release packaging.
Final: minor (deferred): git diff --check flags trailing whitespace on every line of the generated CRLF android/gradlew.bat; generated Gradle wrapper, left untouched.

Final: Ruling: HTTP request/response envelope assembly, X-Dsh-* headers, private-param transport, retries, SSE/file frames and upload chunks stay out of Phase 0A — plan explicitly excludes them and docs say so — cost if wrong: Phase 1 must implement them before any real conversation works.
Final: Ruling: ±5 minute clock window, write-nonce replay table, device credential storage/revocation/unpair stay out of Phase 0A — documented as next-stage request layer — cost if wrong: these protections are absent until Phase 1 adds them; do not ship networking without them.
Final: Ruling: QR scanning, pairing handshake, LAN candidate selection/Wi-Fi binding and conversation/approval UI stay out of Phase 0A — only placeholder shell is in scope — cost if wrong: none for this milestone; they are scheduled next.
Final: Ruling: host LAN-only trimming (public relay fallback, 0.0.0.0/:: binding, firewall, mDNS, port 51887) stays a separate workstream — snapshot deliberately untouched and docs warn it is not deployable as LAN-only — cost if wrong: snapshot must not be treated as a finished LAN-only host.
Final: Ruling: Xiaomi 15/HyperOS install, launch, API level and ART/Conscrypt runtime not verified — no adb device connected; only static API compatibility and JVM tests — cost if wrong: provider-specific runtime defects or device compatibility surprises remain until real-device smoke tests.
Final: Ruling: release signing, R8/minification, store packaging and UI visual/accessibility polish are out of scope — debug-only Phase 0 placeholder — cost if wrong: none for this milestone; release work is later.
Final: Ruling: Gradle plugin/dependency downloads (services.gradle.org, google(), repo1.maven.org) are build-time developer traffic, not app runtime network paths under N2 — app has no INTERNET permission — cost if wrong: none to LAN-only runtime posture; builds still need network or a mirrored cache.
Final: Ruling: upAad/downAad interpolate the verb verbatim like Node; caller must pass uppercase METHOD and query already carrying '?' — primitive matches host e2ee.js — cost if wrong: a Phase 1 caller using a lowercase verb builds the wrong AAD and authentication fails (fail-closed, not silent).
Final: Ruling: whitespace-only method maps to GET here whereas Node's `method || 'GET'` would keep spaces — plan explicitly mandates blank→GET and whitespace-only is not a valid HTTP method — cost if wrong: negligible; only malformed callers are affected.
Final: Ruling: verifySignature throws IllegalArgumentException for a wrong-size keySig instead of returning false — programmer misuse of the key, same as sign; malformed presented signatures and wrong lengths return false — cost if wrong: programming error surfaces loudly, no security weakening.
