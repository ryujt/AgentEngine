[ChatEngine native execution adapter for batch]
Use agent/task and workflow parallel() for independent workstreams, and registered worktrees for writers. Use glob/grep_search/read_many_files aliases and native tool results.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
