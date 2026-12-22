import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('../scripts/sync-skills.mjs', import.meta.url));
const run = args => spawnSync(process.execPath, [script, ...args], {encoding: 'utf8'});

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'chatengine-skill-import-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const source = path.join(root, 'source'), first = path.join(root, 'first'), second = path.join(root, 'second');
  const skill = path.join(source, 'packages/core/src/skills/bundled/simplify');
  await mkdir(skill, {recursive: true}); await mkdir(first); await mkdir(second);
  await writeFile(path.join(source, 'LICENSE'), 'Fixture license\n');
  await writeFile(path.join(skill, 'SKILL.md'), '---\nname: simplify\ndescription: Fixture\n---\nUpstream fixture\n');
  assert.equal(spawnSync('git', ['init', '-q', source]).status, 0);
  assert.equal(spawnSync('git', ['-C', source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture']).status, 0);
  return {source, first, second};
}

test('a localized second target blocks every write to the first target', async t => {
  const f = await fixture(t), sentinel = path.join(f.first, 'simplify/SKILL.md');
  await mkdir(path.dirname(sentinel)); await writeFile(sentinel, 'Keep local edits\n');
  await writeFile(path.join(f.second, 'upstream-manifest.json'), JSON.stringify({localization: {language: 'ko-KR'}}));
  const result = run(['--source', f.source, '--target', f.first, '--target', f.second]);
  assert.equal(result.status, 1); assert.match(result.stderr, /Refusing to overwrite localized skill target/u);
  assert.equal(await readFile(sentinel, 'utf8'), 'Keep local edits\n');
  await assert.rejects(readFile(path.join(f.first, 'upstream-manifest.json')), {code: 'ENOENT'});
  const check = run(['--source', f.source, '--target', f.second, '--check']);
  assert.equal(check.status, 1); assert.match(check.stderr, /compares pristine upstream bytes/u);
});

test('invalid target metadata blocks earlier targets before mutation', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.second, 'upstream-manifest.json'), '{invalid');
  const result = run(['--source', f.source, '--target', f.first, '--target', f.second]);
  assert.equal(result.status, 1);
  await assert.rejects(readFile(path.join(f.first, 'upstream-manifest.json')), {code: 'ENOENT'});
});

test('pristine import and byte checks continue to work independently of Qwen checkout', async t => {
  const f = await fixture(t), args = ['--source', f.source, '--target', f.first];
  const imported = run(args); assert.equal(imported.status, 0, imported.stderr);
  const checked = run([...args, '--check']); assert.equal(checked.status, 0, checked.stderr);
  assert.match(await readFile(path.join(f.first, 'simplify/SKILL.md'), 'utf8'), /Upstream fixture/u);
});
