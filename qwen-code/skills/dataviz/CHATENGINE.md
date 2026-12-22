[ChatEngine native execution adapter for dataviz]
Read references with read_skill_file and run bundled validators with run_skill_script when yolo is enabled. A separate script interpreter may be required for project scripts; report missing interpreters and never fabricate validation.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
