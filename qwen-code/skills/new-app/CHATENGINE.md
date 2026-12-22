[ChatEngine native execution adapter for new-app]
Use native workspace, task and workflow tools. Read relative skill resources with read_skill_file. Validate actual outputs with available project toolchains and report external prerequisites.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
