[ChatEngine native execution adapter for workflow-authoring]
Use workflow with native sandbox globals phase, log, agent, parallel, pipeline, workflow, args and budget. Save JavaScript under .qwen/workflows or .chatengine/workflows; no direct imports, filesystem, network, environment, clock or random APIs in scripts. Native workflow journals and resume checkpoints replace Qwen journals.
The original skill below remains the task/safety reference. Native adapters replace Qwen-specific command plumbing. Never call an external qwen executable.

Use native aliases: shell → run_shell_command, edit → edit_file, glob/grep_search/read_many_files, and task/agent. Original platform implementation references are replaced by native tools; retain the original consent and evidence rules.
