[ChatEngine native execution adapter for review]
Use review for local/file/PR capture and read-only reviewer/verifier runs, record_artifact/report_findings for evidence, and workflow for explicit fan-out. Native review evidence replaces Qwen transcript/CLI-helper formats. Preserve untrusted-input, worktree and posting authorization rules. Do not invoke qwen review helpers. Public posting requires a human approval response through ask_user_question, not a model-authored flag.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
