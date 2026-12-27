# Rust Docker independent review

## DOCKER-REVIEW-01 — configuration and runtime contracts

- Date: 2026-11-11 KST. Independent read-only reviewer; the integration owner writes Docker configuration and owns build/startup. This reviewer writes only this history.
- Scope: `rust/Dockerfile`, `rust/compose.yaml`, `rust/.dockerignore`, `rust/.env.docker.example`, plus the Rust startup/settings/auth/shutdown contracts. Existing containers, provider credentials and application data are not changed by this review.
- Previous evidence: `independent-integration.md` and `deep-validation.md` establish standalone Rust operation and preserved native/user runtime state. Their successful native tests are context, not evidence that the new image starts. No application logic changed in this Docker pass, so full provider/language regressions are not repeated here.
- Required outcomes: non-root image; loopback-only published port3002; required bearer authentication; provider configuration excluded from image layers; durable isolated data/workspace; automatic container restart; health and graceful termination compatible with application contracts.
- Command: `docker compose -f rust/compose.yaml config --quiet` from the repository root. PASS, exit0; resolved configuration and secret values were not printed.
- Initial static review PASS: process environment supplies `HOST=0.0.0.0`/port/token; provider `.env` was initially a read-only bind; `.env*`, host data/workspace and build outputs are excluded from the build context; writable data/workspace use named volumes initialized for uid10001; published address is `127.0.0.1`; restart policy is `always`; init is enabled; grace period30s exceeds the application's bounded HTTP/active-request/log flush shutdown stages; Docker stdout rotation is bounded.
- Contract limits: `/api/health` is unauthenticated service health, not a paid-provider readiness probe. Saved `settings.json` takes precedence over provider `.env`. Optional GitHub/MCP tools require their own CLIs/configuration in an extended image; the core runtime has no Node requirement.
- Initial startup concern: host provider `.env` is mode0600 owned by a different numeric UID than the image user10001. A bind could fail settings bootstrap on filesystem permission checks. The integration owner was notified before startup completed and replaced the bind with raw environment-file injection; original provider file permissions remain intact.
- Build/startup, actual authentication, restart persistence and host autostart checks are owned by the integration agent and are pending at this review point.

## DOCKER-REVIEW-02 — raw environment revision

- Owner changed Compose to read provider `.env`, followed by `.env.docker`, with `format: raw`; application path variables are fixed explicitly in `environment`. No provider file is bind-mounted into the non-root container.
- Repeated `docker compose -f rust/compose.yaml config --quiet`: PASS, exit0.
- A private in-memory check captured `docker compose ... config --format json` and compared all four existing provider assignments against the Rust parser's unquoted value semantics. PASS4/4; no key, endpoint, model or token value was printed. The current provider file has no quoted assignments or duplicate keys. This parity check describes the existing file, not arbitrary `.env` syntax: raw Compose values preserve quote/comment characters, so documentation must require unquoted values without inline comments.
- Found packaging issue: the new `.env.docker.example` matched the repository's existing `.env.*` ignore rule. Notified the owner to add an exception for the example while retaining the real token file exclusion. This reviewer did not modify `.gitignore`.
- No remaining static configuration issue was identified in this revision. Actual runtime evidence is still owned by the integration agent.

## DOCKER-REVIEW-03 — independent running-container checks

- Reviewed the recreated container after the integration owner's successful image build/startup. `docker compose ... ps` reports running/healthy.
- A projected in-memory `docker inspect` check PASS: user `chatengine`; restart policy `always`; init enabled; stop timeout30s; the sole port binding is `127.0.0.1:3002`; both data/workspace mounts are writable named volumes; no host provider-file bind; all capabilities dropped; no-new-privileges enabled; Docker logs rotate at10MiB ×3. Full inspect environment was never printed.
- `docker exec chatengine-rust id`: PASS, uid10001/gid10001. This read-only process does not change application data.
- HTTP checks through host port3002 PASS: `/api/health` returns200 with the exact native Rust health object; `/api/settings` with missing/wrong bearer returns401/`UNAUTHORIZED`; the generated bearer returns200, with empty public `apiKey` and `apiKeySet=true`. The token was read directly from the ignored local environment file and used only in memory. No provider request was made.
- Packaging recheck: `.env.docker` remains ignored; `.env.docker.example` is now visible as a versionable file after the owner's ignore exception.
- Independent verdict: no remaining blocking finding in the selected configuration/authentication review. The integration owner separately verifies actual model completion, restart persistence and macOS login startup; these are not claimed by this review.
