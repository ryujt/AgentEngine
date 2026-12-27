[ChatEngine native execution adapter for batch-api]
Use batch_api with check/run/collect/retry. It submits provider asynchronous batch requests and never silently falls back to realtime. Use a plan file and output directory; unsupported provider routes must fail explicitly. Native result records replace qwen batch CLI records.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
