# Native Rust review publication

Scope: only the `NativePlatform::review` region in `rust/src/platform.rs` and the appended `review_publication_approval_snapshot_and_remote_fences` test in `rust/src/platformtests.rs`. Existing runtime, autofix, original skills and other Rust functions were preserved. Root and skill inventory explicitly handed off this remaining original-contract gap: native high-effort review must be publishable after a concrete authenticated operator approval.

## rust-review-publication-baseline-1

- 2026-11-10; `cargo test --manifest-path rust/Cargo.toml review_captures_real_git_diff_and_uses_independent_readonly_verifier -- --exact platform::tests::review_captures_real_git_diff_and_uses_independent_readonly_verifier` PASS 1/1; test duration 0.21 s, compilation 2.82 s.
- Initial implementation compiled and preserved the existing actual Git diff/finder/independent-verifier report behavior.

## rust-review-publication-fixture-1

- 2026-11-10; `cargo test --manifest-path rust/Cargo.toml review_publication_approval_snapshot_and_remote_fences -- --nocapture` PASS 1/1; test duration 2.55 s, compilation 2.46 s.
- Test launches its own isolated test subprocess with fixture `gh` and a Git wrapper that intercepts fetch only; all commits, diffs, worktree registrations, local HEAD and origin changes use real Git. PATH is not changed in the parent test process. No external GitHub mutation, network fetch or paid agent call occurs.
- Low/medium/minimal publication refuses before finder dispatch. High-effort capture invokes the explicit finder/verifier callback exactly twice, saves a private mode-0600 publication body/report, and returns the exact body preview plus approval fingerprint before any comment.
- Approved reentry verifies matching request/session, immutable report/body digests, current origin identity, exact local reviewed HEAD and fresh remote PR number/URL/head/open state. It posts through the real product command path using explicit `--repo host/owner/repo` and `--body-file`; the fixture confirms exact approved bytes.
- Reentry does not invoke finder/verifier again. Consumed approval is idempotent and produces one comment. Wrong fingerprints, moved remote head, modified body, modified report, changed origin and mismatched repo all refuse without another finder/verifier or comment. An ambiguous comment-command failure persists an uncertain status and refuses automatic repost.
- Product claims the pending report before the external write, preventing concurrent approval consumers from issuing duplicate posts. Exact body preview is exposed to the engine's operator interaction; raw model results and credentials are not logged.
- No whole-crate formatting was run while other agents owned adjacent Rust functions. Root/Rust integration owner receives the frozen region for final global formatting, tests and builds.
- `git diff --check -- rust/src/platform.rs rust/src/platformtests.rs` PASS.
