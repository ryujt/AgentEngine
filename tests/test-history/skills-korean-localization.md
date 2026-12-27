# Korean localization of Rust bundled skill references

2026-11-10. Owner: `skills_localization`, using the inherited agent model. Root owns the runtime response-language policy, review-skill changes, manifest/provenance integration and final commit. This record covers only `rust/skills/qc-helper/docs/`.

## Scope and preservation rules

- The tracked baseline contains 35,074 Han characters in 32 qc-helper reference files, comprising 918 distinct affected lines. All are translated into Korean, while existing English technical terms remain usable.
- Existing `.zh-CN.md` names remain as resource identifiers so callers and relative links keep resolving. Their navigation labels now say Korean. No document is removed, shortened, or replaced by the English edition.
- The Qwen language-reference page explicitly states that it describes the upstream CLI; its arbitrary language settings do not override the standalone Rust server's Korean/English response policy.
- Technical examples comparing Chinese character variants use Korean explanations plus Unicode code values to preserve the exact distinctions without embedding Han glyphs. One translated heading uses a stable ASCII anchor, and its existing incoming relative link is updated together.

## LOCALIZATION-20261110-01 — bounded translation and rejected responses

- Public bundled documentation only was submitted to the existing local Rust HTTP API at `:13302`, using its unchanged default Ollama `gpt-oss:120b-cloud` configuration. Each request used its own conversation, no MCP servers or tools, one model turn, `reasoningEffort=none`, and a strict JSON schema requiring the original number of translated lines. No provider key, endpoint or global setting was changed or printed. User conversations were neither accessed nor deleted.
- The initial 18 requests used approximately 5,700 protected input characters and a 16,384 output-token ceiling. Four passed every automatic check immediately; seven returned complete JSON but were rejected for remaining Han, protected-literal changes or missing numeric details; seven ended with an incomplete provider response. No partial response was applied.
- The seven incomplete inputs were divided into 21 smaller requests, approximately 2,000 protected characters each, with a 32,768 output-token ceiling. Eleven passed every automatic check immediately; nine completed but required manual correction; one failed the output schema because it returned 10 lines for 11 inputs. That entire 11-line Store/publication section was translated manually from the original, without another provider call.
- Total: 39 actual requests; 31 schema-complete responses, seven incomplete responses, and one schema failure. Fifteen responses passed the initial strict verifier; all 24 rejections remained recorded while their source lines were reconciled through smaller inputs or manual translation. There was no identical-condition provider retry. The sum of individual request durations was 896.493 seconds; this is cumulative request time, not wall time or a cost estimate.
- All 39 owned native conversations were deleted through the native API, each returning HTTP200. No service restart occurred during translation. Private source/response records were created with mode0600 and their directory mode0700. They were then archived under Git-ignored `.chatengine/skill-localization-20261110/`, outside the standalone `rust/` folder; no newly created Chinese source cache remains inside the product directory.

## LOCALIZATION-20261110-02 — reconciliation, structural checks and application

- Every protected English code literal and URL was restored and checked. Manual reconciliation corrected residual empty-value labels, proper names, technical placeholder descriptions, omitted identifiers, a split workflow-status sentence, and numeric deployment-stage labels. Describing deployment stages as archives/files was corrected to stages. Missing trailing Markdown table delimiters were restored before application.
- A first reconciliation enumeration mistakenly included an auxiliary recovered-response JSON file; filtering for exact batch-result filenames corrected that local diagnostic error. A first structural pass also caught 14 missing trailing table delimiters, and blocked application until they were restored. Neither issue modified source files before validation passed.
- Final pre-application validation: all 918 distinct source lines have exactly one validated translation; 9,273 source lines remain 9,273 lines before two explicit navigation/policy additions. All original lines without Han are unchanged, every original numeric literal and non-Han backtick literal is retained, Markdown table column counts and headings remain intact, and existing link destinations remain unchanged except the intentionally repaired rotation anchor.
- `omni-fixed-policies-preset.json` is JSONC. Removing whole-line comments and parsing both versions produces identical JSON data, confirming that localization changes comments rather than execution settings.
- Application occurred only after all checks passed: 32 files, zero structural findings, zero remaining Han. The resource-label/heading repairs and Rust-policy notice are intentional additions, not evidence of removed content.
- Final checks: `git diff --check -- rust/skills/qc-helper/docs` passed; `rg -n '[\p{Han}]' rust/skills/qc-helper/docs` returned exit1 with no matches (the expected empty result). No Cargo test or service-level response-language claim is made by this documentation-only record; those validations belong to the runtime/integration owners.

## Limits and handoff

- Structural checks do not prove every sentence's semantic translation quality. Operational permission, credential and lifecycle constraints were retained, with independent review requested for the largest configuration/deployment references. Any review correction is recorded below before final handoff.
- Root recalculates shipped file/tree hashes while retaining upstream provenance. The original Node and Qwen source trees are not edited by this work.

## LOCALIZATION-20261110-03 — final semantic clarification

- A final source comparison clarified three authentication descriptions: startup guards reject unauthenticated/plaintext exposure rather than rejecting the security checks themselves; short signing keys, reused binding keys and a simultaneous trusted-actor header are each independent startup rejection conditions; the listener's extra key requirement applies when Session Store or tool publication is enabled, with the documented insecure-bind exception retained.
- Post-correction validation again passed for all 32 files: unchanged original non-Han lines, exact original line count after removing the four intentional notice/anchor additions, preserved technical backtick literals and numeric literals, identical Markdown table column counts, identical parsed JSONC preset data, and no Han. Scoped whitespace checks passed. No provider request was made after the 39 recorded calls.

## LOCALIZATION-20261110-04 — independent review corrections and source freeze

- Independent reviewer `language_audit` identified two required corrections. The recovery reference's escalation instruction now says to attach saved evidence and request higher-level support, instead of suggesting a binary upgrade. Two accidentally generated Japanese kana in the deployment reference were replaced with the intended Korean expression.
- Expanded Unicode-letter inspection of every changed document found no unintended foreign-script letters in translated lines. The sole non-Hangul/Latin letter in the 32 complete files is the original micro sign in an unchanged English settings line, retained as a technical unit. No pre-existing unrelated material was removed.
- After both corrections, final structural/numeric/literal/table/JSONC checks again passed for all 32 files, and scoped whitespace checks passed. No provider request followed the 39 recorded calls. Source is frozen for root's manifest recalculation and integration validation.
