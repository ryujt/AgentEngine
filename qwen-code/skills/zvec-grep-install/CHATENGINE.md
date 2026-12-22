[ChatEngine native execution adapter for zvec-grep-install]
Use run_shell_command only when allowed. Install external zvec tooling only when the user requested it. Use grep_search as a fallback for search when installation is unavailable; do not claim zvec is installed unless verified.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
