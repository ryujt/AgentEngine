[ChatEngine native execution adapter for simplify]
Use agent/task for bounded read-only reviews and workflow parallel() for independent passes. Make edits only through allowed native workspace tools.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
