# Independent engines integration

Baseline: commit346f2c7 used Node/Rust HTTP wrappers with Qwen/shared JavaScript engine. Those prior tests do not prove native engine independence. Current work replaces both runtime paths; original Qwen sessions and root runtime data are retained separately.

Roles: root integration/docs/console compatibility, native Node developer, native Rust developer, independent isolation Tester/Critic. Inherited session models; no overrides. Each developer owns its folder and its test history. Independent tester owns standalone.mjs and standalone.md.

Acceptance: each folder alone runs its own tests and HTTP server; direct OpenAI/Ollama model loop, tools, skills and sessions live inside each folder. Rust has no Node runtime dependency. Real provider uses the user's original .env in isolated temporary storage; no key or endpoint value is printed. Qwen source is reference only, no runtime import. API streaming and console remain compatible. Tests must inspect actual file/tool effects and structured logs, not assistant success text alone.

Planned mandatory checks: package test/build, OpenAI and native Ollama cross-runtime requests, copy-outside-repository tests with node-free Rust PATH, skill injection/discovery, successful tool effects and denied escape, cancellation/timeout/recovery/session restart, actual configured-provider text/tool calls, console reducer/build/browser integration.

## console-native-label-1794270931226
- 2026-11-10T00:35:31.226Z; changed displayed engine label and system-init wording to independent ChatEngine.
- Commands: npm --prefix console test && npm --prefix console run build. PASS12 unit cases and production build.
- Scope: reducer/API compatibility and build; actual native-host browser integration is pending until both hosts are ready.

## rust-live-diagnostic-1794271316669
- 2026-11-10T00:41:56.669Z; isolated Rust-only native actual-provider text probe after initial live-parity failure.
- Observed: {"status":"completed"}; metadata [{"event":"provider.request","status":200,"route":"/api/chat"}]. No provideraddress/key/model/rawresponseprinted; temporarydata removed.

## native-browser-1794271533921
- 2026-11-10T00:45:33.921Z; CHATENGINE_LIVE_TEST=1 npm --prefix console run test:e2e. PASS7/7, zero skips.
- Six mockbrowsercases plus actual independent Node/Rust hosts with syntheticlocalmodel: repeatedkey-preservingsettings, streamedanswer, real distinctwrite_file effects/results, inspectableprocesses, backendreset, abort/recovery, IME/mobile/accessibility. Nativewriteoutputs asserted(islivefailuretimeline0); screenshotssyntheticcredentials only.
- Historical Qwen fixture assumptions updatedto native successJSON/Filewritten output; no relaxation of actualtool-effect or failure checks.
- OpenAI andOllama npm run test:parity alsoPASS withcurrentindependent engines afterunknownsession/keyvalidationorder fix. Autoentries implementation.md retain firstfailure.

## final-native-startup-1794271679866
- 2026-11-10T00:47:59.866Z; synthetic fixture stopped/removed. Started native Node3001/Rust3002 with package-local.env anddata, existingReact5173available.
- PASS: both native localsettings match original.env provider/key/model/URL in memory, maskedGET,0600settings,7tools+2builtinskills each, healthready, console200; candidate-source secret scanPASS. No provideraddress/key/model values printed.
- Root npm test passedNode7+Rust25 before finalfragmentregression; Rustownerlatest26+strictClippy/build and copiedRust26 nowPASS. Allnewcodec changes reverified by copiedindependenttester (standalone.md). OpenAI/Ollama crossparityPASS, browser7PASS, final actual-provider Node/Rust text+actualwrite parityPASS (live.md).
- Earlier actualRust NDJSON/contenttype failure fixed and actualRust toolmissing run retained; fragment-handling regression was fixed but originalmissing-write cause not conclusively reproduced. Final actualRust probe and fullparity bothPASS; no retryfailures hidden.
- No model/runtime content is loaded from qwen-code or a sharedengine directory. Old engine/ and setupscript removed. Legacy root Qwen sessions preserved, native sessions storedperpackage. Servers left running for user.
