# Upstream

`codex-rs/` is vendored from OpenAI Codex (Apache-2.0, see `LICENSE` and `NOTICE`).

- Source: https://github.com/openai/codex
- Commit: `66f3af35d5e18e41631233ac3ba71e31c6907561` ("End `codex exec review` when Git target resolution fails (#66137)")
- Imported with: `git -C <codex> archive HEAD codex-rs LICENSE NOTICE | tar -x -C codex/`

Local changes to the vendored tree:

1. `codex-rs/Cargo.toml` and `codex-rs/Cargo.lock` register the local `chatengine-server` workspace member and its dependencies.
2. `codex-rs/chatengine-server/`: new crate (this server).
3. `codex-rs/core/src/responses_metadata.rs` and `codex-rs/app-server/src/lib.rs`: lint-only edits that silence
   an unused parameter and a release-only `unused_mut` warning. Drop them if upstream fixes these.

## Updating

```sh
cd codex
mv codex-rs/chatengine-server /tmp/chatengine-server
rm -rf codex-rs
git -C <codex> archive <new-commit> codex-rs LICENSE NOTICE | tar -x -C .
mv /tmp/chatengine-server codex-rs/
# re-add "chatengine-server" to codex-rs/Cargo.toml [workspace] members
(cd codex-rs && cargo test -p chatengine-server)
```

Then update the commit above. Protocol changes surface as compile errors in
`chatengine-server/src/runtime.rs` (startup) or as JSON shape changes in `convert.rs`.
