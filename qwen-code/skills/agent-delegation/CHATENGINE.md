[ChatEngine native execution adapter for agent-delegation]
Use agent/task. Briefings, read-only permissions, registered working directories and bounded child depth are enforced by the native runtime.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
