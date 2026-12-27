[ChatEngine native execution adapter for loop]
Use cron_create, cron_list, cron_delete and loop_wakeup. Jobs execute through this server and retain their own run records. Never invoke a qwen binary or print a sentinel as user-facing output.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
