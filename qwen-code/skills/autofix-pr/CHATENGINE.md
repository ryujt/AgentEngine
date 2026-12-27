[ChatEngine native execution adapter for autofix-pr]
Use autofix_pr for prepare/status/run/stop/resume, isolated worktrees and review/fix/test rounds. GitHub writes require an operator approval interaction. Never invoke qwen autofix-pr or discard user work. Cron jobs call this native executor.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
