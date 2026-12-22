[ChatEngine native execution adapter for auto-memory]
Use memory_read/memory_search/save_memory/delete_memory. This server injects its persistent MEMORY.md index. Native memory is scoped to this server and workspace; do not access an upstream Qwen home directory.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
