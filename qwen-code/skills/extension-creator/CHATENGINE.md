[ChatEngine native execution adapter for extension-creator]
Use extensions for native new/list/link/enable/disable/uninstall. Native packages expose skills plus MCP server declarations. Do not require or install Qwen CLI. Preserve explicit scope and avoid executing packages merely to inspect them.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
