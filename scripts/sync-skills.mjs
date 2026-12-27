#!/usr/bin/env node
// Reproduce the licensed skill assets without importing the Qwen runtime.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundlePath = 'packages/core/src/skills/bundled';
const manifestName = 'upstream-manifest.json';
const testFile = /\.(?:test|spec)\.(?:d\.)?[cm]?[jt]sx?(?:\.map)?$/u;
const sourceFile = /\.(?:[cm]?tsx?|map)$/u;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const slash = value => value.split(path.sep).join('/');
const within = (root, file) => file === root || file.startsWith(`${root}${path.sep}`);
const scalar = value => value.trim().replace(/^(['"])(.*)\1$/u, '$2');
const helpers = {
  'autofix-pr': ['prepare', 'schedule', 'snapshot', 'ci-log', 'sync', 'push', 'reply', 'rerun', 'fix-end', 'status', 'cleanup', 'unattended', 'attended'],
  'batch-api': ['check', 'run', 'collect', 'retry'],
  'extension-creator': ['new', 'list', 'link', 'settings set', 'uninstall'],
  review: ['ab-drive', 'agent-prompt', 'base-tree', 'build-test', 'cache-commit', 'capture-local', 'capture-tui', 'check-coverage', 'cleanup', 'comment-body', 'comment-status', 'compose-review', 'cost-ledger', 'dedup-candidates', 'drive', 'emit-workflow', 'extract-step', 'fetch-diff', 'fetch-pr', 'findings', 'fix-delta', 'issue-context', 'load-rules', 'match-remote', 'meta', 'mock-provider', 'parse-args', 'plan-diff', 'pr-context', 'presubmit', 'publish-assets', 'recover-findings', 'repo-context', 'resolve-anchors', 'revert-hunk', 'run', 'save-artifact', 'scratch-tree', 'script-lint', 'submit', 'test-delta', 'test-efficacy', 'test-plan', 'watch-repo'],
};
const requirements = {
  'agent-delegation': { tools: ['agent'], runtime: ['subagent dispatch, fork history, agent definitions and execution policy'] },
  'auto-memory': { tools: ['read_file', 'write_file', 'edit'], runtime: ['resident memory policy with scoped directories, metadata template, private indexes and generated team index', 'cross-session memory discovery, maintenance and retrieval'] },
  'autofix-pr': { tools: ['autofix_pr', 'agent', 'cron_create', 'cron_list', 'cron_delete', 'read_file', 'write_file', 'ask_user_question', 'run_shell_command'], runtime: ['native autofix helper state machine and trusted-author/refusal/write gates', 'owned worktrees, watch ownership and budgets, background completion notifications, durable scheduling'] },
  batch: { tools: ['task', 'glob', 'grep_search', 'read_file', 'edit', 'write_file', 'run_shell_command', 'ask_user_question'], runtime: ['concurrent foreground subagents with per-file outcomes and cancellation'] },
  'batch-api': { tools: ['glob', 'grep_search', 'read_file', 'write_file', 'run_shell_command'], runtime: ['native asynchronous DashScope batch executor, readiness check, snapshot preview/digest spending gate, background collect and conflict-safe delivery'] },
  coordinate: { tools: ['team_create', 'agent', 'task_create', 'task_update', 'task_list', 'send_message', 'request_shutdown', 'enter_worktree', 'team_delete'], optionalTools: ['team_plan_approval'], runtime: ['shared team tasks and peer messages, runtime-enforced read-only workers, one worktree-pinned writer and shutdown'] },
  dataviz: { tools: ['read_file', 'run_shell_command'], runtime: ['palette validation executable (upstream asset uses Node.js; native Rust equivalent must be provided to avoid a Node dependency)'] },
  'extension-creator': { tools: ['run_shell_command', 'write_file', 'edit', 'read_file', 'glob', 'grep_search', 'ask_user_question'], runtime: ['native extension scaffold/templates, registry, linking consent, configuration hydration and resource loaders'] },
  'goal-draft': { tools: ['get_goal', 'read_file', 'glob', 'grep_search', 'ask_user_question'], optionalTools: ['propose_goal'], runtime: ['active goal state; proposal dialog or explicitly unapplied text handoff; verifier evidence semantics described by the reference'] },
  loop: { tools: ['cron_create', 'cron_list', 'cron_delete', 'loop_wakeup', 'skill'], runtime: ['scheduled turn delivery, durable/session task ownership, self-paced wakeups, autonomous and loop.md sentinel resolution, notifications and cancellation'] },
  'new-app': { tools: ['read_file', 'write_file', 'edit', 'run_shell_command', 'ask_user_question'], runtime: ['workspace file and shell tools; user response and approval continuation'] },
  'qc-helper': { tools: ['read_file', 'edit_file', 'grep_search', 'glob', 'read_many_files'], runtime: ['readable skill-relative docs; this is Qwen product guidance and must not be presented as ChatEngine settings guidance'] },
  review: { tools: ['task', 'workflow', 'run_shell_command', 'grep_search', 'read_file', 'write_file', 'edit', 'glob', 'record_artifact', 'report_findings'], runtime: ['native deterministic review helper pipeline, review-agent definition, workflow/subagent orchestration and report schemas', 'session-private verbatim invocation/authorization record, coverage/certification and guarded public writes'] },
  simplify: { tools: ['agent', 'run_shell_command', 'grep_search', 'read_file', 'write_file', 'edit', 'glob'], runtime: ['three concurrent read-only foreground reviewers with inline results'] },
  stuck: { tools: ['run_shell_command', 'read_file'], runtime: ['Qwen-specific process matching, runtime sidecars and debug layout; native server diagnosis needs an explicit adapter'], externalPrograms: ['ps', 'pgrep', 'lsof or ss', 'sample (macOS, optional)', 'Node.js (upstream sidecar reader)'] },
  'workflow-authoring': { tools: ['workflow', 'agent', 'structured_output'], runtime: ['deterministic sandbox script API, concurrency/budget limits, worktree policy, schema validation, persistent journals and resume'] },
  'workflow-creator': { tools: ['read_file', 'write_file', 'edit', 'workflow', 'skill'], runtime: ['saved JavaScript workflow discovery and slash dispatch, sandbox API and workflow-authoring reference'] },
  'zvec-grep-install': { tools: ['run_shell_command', 'read_file', 'ask_user_question'], runtime: ['explicit installation consent, npm/zg availability, Qwen-target settings and managed guidance integration'], externalPrograms: ['npm', 'zg'] },
};
const workflowApi = {
  globals: ['phase(title)', 'log(message)', 'agent(prompt, options?)', 'parallel(thunks)', 'pipeline(items, ...stages)', 'workflow(nameOrRef, args?, { stepId }?)', 'args', 'budget.total', 'budget.spent()', 'budget.remaining()'],
  agentOptions: ['stepId', 'label', 'phase', 'schema', 'model', 'effort', 'agentType', 'isolation', 'workingDir', 'stallMs', 'disallowedTools', 'tools'],
  contract: ['async function body with top-level await and explicit return', 'optional pure-literal export const meta removed before execution', 'no imports, filesystem, shell, environment or network in script', 'Date and Math.random forbidden for deterministic resume', 'schema result through structured_output; per-agent failure returns null; call validation rejects', 'resume caches unchanged ordered prefix of prompts/options and args'],
};

function options(argv) {
  let source = path.join(project, 'qwen-code');
  const targets = [];
  let check = false, dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--source' || arg === '--target') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`${arg} requires a path.`);
      const value = path.resolve(argv[++i]);
      if (arg === '--source') source = value; else targets.push(value);
    } else if (arg === '--check') check = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--help') {
      console.log('node scripts/sync-skills.mjs [--source qwen-code] [--target server/skills ...] [--check | --dry-run]\nDefaults: node/skills and rust/skills. --check verifies copied bytes without writing.');
      process.exit(0);
    } else throw new Error(`Unknown option: ${arg}`);
  }
  if (check && dryRun) throw new Error('Choose --check or --dry-run.');
  return { source, targets: targets.length ? targets : ['node', 'rust'].map(name => path.join(project, name, 'skills')), check, dryRun };
}

async function collect(directory, source, prefix = '', excluded = []) {
  const files = [];
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(directory, entry.name);
    if (testFile.test(entry.name) || sourceFile.test(entry.name) || entry.name === 'DESIGN.md' || ['.git', 'node_modules', '__fixtures__', '__snapshots__'].includes(entry.name)) {
      excluded.push(slash(path.relative(source, file))); continue;
    }
    const resolved = await realpath(file);
    if (!within(source, resolved)) throw new Error(`Source asset escapes checkout: ${file}`);
    const info = await lstat(resolved);
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (info.isDirectory()) files.push(...await collect(resolved, source, relative, excluded));
    else if (info.isFile()) {
      const bytes = await readFile(resolved);
      files.push({ path: relative, source: slash(path.relative(source, resolved)), bytes: bytes.length, sha256: sha256(bytes), data: bytes });
    } else throw new Error(`Source asset is not a regular file: ${file}`);
  }
  return files;
}

async function prepare(source) {
  source = await realpath(source);
  const commit = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = Boolean(execFileSync('git', ['-C', source, 'status', '--porcelain', '--', bundlePath, 'docs/users', 'LICENSE', 'NOTICE'], { encoding: 'utf8' }).trim());
  const allFiles = [], skills = [], excluded = [];
  for (const directory of (await readdir(path.join(source, bundlePath), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!directory.isDirectory()) continue;
    if (!requirements[directory.name]) throw new Error(`New upstream skill needs a compatibility review: ${directory.name}`);
    const files = await collect(path.join(source, bundlePath, directory.name), source, '', excluded);
    if (directory.name === 'qc-helper') files.push(...await collect(path.join(source, 'docs/users'), source, 'docs', excluded));
    files.sort((a, b) => a.path.localeCompare(b.path));
    const content = files.find(file => file.path === 'SKILL.md')?.data.toString('utf8');
    if (!content) throw new Error(`Missing SKILL.md: ${directory.name}`);
    const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(content)?.[1] ?? '';
    const name = scalar(/^name:\s*(.*)$/mu.exec(front)?.[1] ?? '');
    if (name !== directory.name) throw new Error(`Skill name/directory mismatch: ${directory.name}`);
    const allowedTools = (/^allowedTools:\r?\n((?:[ \t]+-.*(?:\r?\n|$))*)/mu.exec(front)?.[1] ?? '').split(/\r?\n/u).map(line => scalar(line.replace(/^\s*-\s*/u, ''))).filter(Boolean);
    skills.push({ name, description: scalar(/^description:\s*(.*)$/mu.exec(front)?.[1] ?? ''), source: `${bundlePath}/${name}`, sourceCommit: commit, skillSha256: sha256(Buffer.from(content)), treeSha256: sha256(files.map(file => `${file.path}\0${file.sha256}\n`).join('')), fileCount: files.length, totalBytes: files.reduce((total, file) => total + file.bytes, 0), frontmatter: { allowedTools, disableModelInvocation: /^disable-model-invocation:\s*true\s*$/mu.test(front), userInvocable: !/^user-invocable:\s*false\s*$/mu.test(front), argumentHint: scalar(/^argument-hint:\s*(.*)$/mu.exec(front)?.[1] ?? '') }, compatibility: { status: 'native-adapter', ...requirements[name], cliHelpers: helpers[name] ?? [] }, files: files.map(({ data, ...file }) => file) });
    allFiles.push(...files.map(file => ({ ...file, path: `${name}/${file.path}` })));
  }
  const license = await readFile(path.join(source, 'LICENSE'));
  allFiles.push({ path: 'UPSTREAM-LICENSE', data: license });
  const notice = `# Upstream skill attribution\n\nOriginal Qwen Code skill instructions and reference assets, copyright their original authors (including Qwen Team and Google LLC where identified), are reproduced without modification from https://github.com/QwenLM/qwen-code at commit ${commit}. Their license is Apache-2.0; see UPSTREAM-LICENSE and each file's original notices.\n\nSKILL.md bodies and copied assets retain their original bytes. The generated manifest and ChatEngine native adapters are separate integration metadata and code. No Qwen TypeScript runtime, test source, private configuration, credentials or dependency tree is copied. qc-helper/docs is a materialized snapshot of docs/users, matching upstream packaging; relative links from those documents to other upstream developer/design documents remain references to the upstream repository.\n`;
  allFiles.push({ path: 'UPSTREAM-NOTICE.md', data: Buffer.from(notice) });
  try { allFiles.push({ path: 'UPSTREAM-ORIGINAL-NOTICE', data: await readFile(path.join(source, 'NOTICE')) }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const manifest = { version: 1, source: { repository: 'https://github.com/QwenLM/qwen-code', commit, dirty, bundledPath: bundlePath }, license: 'Apache-2.0', licenseSha256: sha256(license), statusMeaning: 'native-adapter records required behavior implemented through independent native services. Local behavioral evidence is documented separately; copied assets alone do not certify execution or hosted-service availability.', excludedSourceFiles: excluded.sort(), workflowApi, skills };
  allFiles.push({ path: manifestName, data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) });
  return { allFiles, manifest };
}

async function synchronize(target, prepared, check) {
  try { if ((await lstat(target)).isSymbolicLink()) throw new Error(`Target must not be a symlink: ${target}`); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!check) await mkdir(target, { recursive: true });
  const base = await realpath(target);
  const problems = [];
  for (const file of prepared.allFiles) {
    const destination = path.join(base, file.path);
    if (!within(base, destination)) throw new Error('Unsafe destination.');
    if (!check) await mkdir(path.dirname(destination), { recursive: true });
    const parent = await realpath(path.dirname(destination)).catch(() => '');
    if (!within(base, parent)) { problems.push(`${file.path}: missing or escaping parent`); continue; }
    try { if ((await lstat(destination)).isSymbolicLink()) throw new Error(`Destination must not be a symlink: ${destination}`); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (check) {
      const data = await readFile(destination).catch(() => null);
      if (!data || !data.equals(file.data)) problems.push(`${file.path}: missing or modified`);
    } else await writeFile(destination, file.data);
  }
  if (problems.length) throw new Error(`${target}:\n${problems.join('\n')}`);
  console.log(`${check ? 'Verified' : 'Synced'} ${prepared.manifest.skills.length} original skills, ${prepared.allFiles.length} files: ${target}`);
}

async function preflightTarget(target, check) {
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`Target must be a regular directory: ${target}`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let manifest;
  try {
    const file = path.join(target, manifestName), info = await lstat(file);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error(`Manifest must be a regular file: ${target}`);
    manifest = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (manifest?.localization) {
    throw new Error(check
      ? `Localized skill target: ${target}. --check compares pristine upstream bytes; run the native packaged-asset tests to verify localized hashes.`
      : `Refusing to overwrite localized skill target: ${target}. Import upstream into an empty staging directory and review translations before replacement.`);
  }
}

try {
  const config = options(process.argv.slice(2));
  // Check every destination before the first write, including the default
  // node + rust pair. An intentional localization must never be reset silently.
  if (!config.dryRun) for (const target of config.targets) await preflightTarget(target, config.check);
  const prepared = await prepare(config.source);
  if (config.dryRun) console.log(JSON.stringify({ source: prepared.manifest.source, skills: prepared.manifest.skills.map(({ name, fileCount, totalBytes }) => ({ name, fileCount, totalBytes })), targets: config.targets, files: prepared.allFiles.length }, null, 2));
  else for (const target of config.targets) await synchronize(target, prepared, config.check);
} catch (error) { console.error(error.message); process.exitCode = 1; }
