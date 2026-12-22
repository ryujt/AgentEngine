[ChatEngine native execution adapter for goal-draft]
Use get_goal and propose_goal for persistent goal drafts. ask_user_question collects clarification through the API/console. A proposal does not silently replace an active goal.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
