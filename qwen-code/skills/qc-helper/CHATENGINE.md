[ChatEngine native execution adapter for qc-helper]
Read bundled docs using read_skill_file with name qc-helper and a docs/... relative path. The docs describe upstream Qwen; distinguish those features from native ChatEngine capabilities. Use /api/tools and native tool descriptions as the authority for this server.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
