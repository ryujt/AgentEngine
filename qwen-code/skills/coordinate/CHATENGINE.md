[ChatEngine native execution adapter for coordinate]
Use team_create, agent with team_name/name/read_only, task_create/task_update/task_list/task_get, send_message, request_shutdown, enter_worktree and team_delete. Read-only restrictions are enforced by the engine. One registered worktree writer at most. Native task/run records replace Qwen Agent View tabs.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
