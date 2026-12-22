# Upstream skill attribution

Original Qwen Code skill instructions and reference assets, copyright their original authors (including Qwen Team and Google LLC where identified), are derived from https://github.com/QwenLM/qwen-code at commit 79a60bc1e2a2114e953de7e0f5d8f559d82144bf. Their license remains Apache-2.0; see UPSTREAM-LICENSE and each file's original notices.

ChatEngine changes: Han text in this Rust package is translated into Korean, and conflicting review-language instructions are replaced with Korean/English response rules. These localized files do not retain their original bytes. In upstream-manifest.json, sha256/bytes and skill/tree totals describe the currently packaged files; upstreamSha256/upstreamBytes and upstream skill/tree totals preserve the original provenance for changed assets. Unchanged assets retain their original hashes. The original source commit and license are preserved.

The generated manifest and ChatEngine native adapters are separate integration metadata and code. No Qwen TypeScript runtime, test source, private configuration, credentials or dependency tree is copied. qc-helper/docs is a materialized, locally translated snapshot of docs/users; relative links to other upstream developer/design documents remain references to the upstream repository. The legacy .zh-CN filenames remain stable resource identifiers and do not select the Rust response language.

Use an empty staging directory for future upstream imports and review translations before replacing this package. The repository synchronization tool refuses to overwrite targets marked as localized; it does not translate new upstream content automatically.
