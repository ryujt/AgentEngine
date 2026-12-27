// Usage: node tests/rust-context-comparison.mjs BASELINE_BINARY [CANDIDATE_BINARY]
// Each run uses temp storage and a scripted loopback OpenAI-compatible provider.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseEvents } from './local-provider.mjs';

const [baseline, candidate] = process.argv.slice(2).map(file => path.resolve(file));
assert(baseline, 'Pass the baseline binary and optionally the upgraded binary.');
const temp = await mkdtemp(path.join(os.tmpdir(), 'rust-context-ab-'));
const persona = 'Application fixture. Follow only the current request.';
const markers = ['OTHER_SESSION_MEMORY_4957', 'OTHER_TEAM_BROADCAST_8331'];
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+A/nkAAAAASUVORK5CYII=';
const requests = [];
const sizes = input => Buffer.byteLength(JSON.stringify(input));
const actions = {
  SEED_MEMORY: ['save_memory', {name: 'ab-record', scope: 'user', content: markers[0]}],
  SEED_BROADCAST: ['send_message', {recipient: 'all', content: markers[1]}],
  PARENT_TURN: ['agent', {prompt: 'CHILD_TURN', read_only: true, tools: ['read_file']}],
  READ_AUTHORIZED: ['search_memory', {query: 'ab-record'}],
};
const provider = http.createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions');
    const body = JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString());
    requests.push(body);
    const last = body.messages.at(-1);
    const action = last.role === 'user' && typeof last.content === 'string' && actions[last.content];
    const delta = action ? {tool_calls: [{index: 0, id: 'ab-call', type: 'function',
      function: {name: action[0], arguments: JSON.stringify(action[1])}}]} : {content: 'Fixture completed.'};
    const chunks = [
      {choices: [{index: 0, delta, finish_reason: null}]},
      {choices: [{index: 0, delta: {}, finish_reason: action ? 'tool_calls' : 'stop'}]},
      {choices: [], usage: {prompt_tokens: 12, completion_tokens: 3, total_tokens: 15}},
    ];
    res.writeHead(200, {'Content-Type': 'text/event-stream'});
    for (const chunk of chunks) res.write('data: ' + JSON.stringify(chunk) + '\n\n');
    res.end('data: [DONE]\n\n');
  } catch (error) {
    res.writeHead(500);
    res.end(error.message);
  }
});

async function withEngine(binary, name, test) {
  const directory = path.join(temp, name);
  const workspace = path.join(directory, 'workspace');
  await mkdir(workspace, {recursive: true});
  const child = spawn(binary, [], {cwd: workspace, env: {
    PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', CHATENGINE_ROOT: directory,
    CHATENGINE_DATA_DIR: path.join(directory, 'data'), CHATENGINE_WORKSPACE: workspace,
    CHATENGINE_ENV_FILE: path.join(directory, 'absent.env'),
  }, stdio: ['ignore', 'pipe', 'inherit']});
  const stopped = once(child, 'exit');
  const lines = createInterface({input: child.stdout});
  try {
    const ready = await Promise.race([
      once(lines, 'line', {signal: AbortSignal.timeout(5000)}).then(([line]) => line),
      stopped.then(() => { throw new Error('Engine stopped before startup'); }),
    ]);
    const url = ready.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
    assert(url, ready);
    const send = async (route, body, method = 'POST') => fetch(url + route, {
      method, headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    const settings = await send('/api/settings', {provider: 'openai', model: 'ab-fixture',
      apiUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', apiKey: 'fixture-only',
      approvalMode: 'yolo', maxTurns: 6, timeoutMs: 8000}, 'PATCH');
    assert.equal(settings.status, 200);
    return await test(async (prompt, options, sessionId) => {
      const before = requests.length;
      const response = await send('/api/chat', {prompt, options, sessionId});
      const body = await response.text();
      const events = response.ok ? parseEvents(body) : [];
      return {http: response.status, code: response.ok
        ? events.find(event => event.type === 'error')?.data.code
        : JSON.parse(body).error.code,
      events, done: events.at(-1)?.data, calls: requests.slice(before)};
    });
  } finally {
    lines.close();
    child.kill('SIGTERM');
    await stopped;
  }
}

function completed(turn, count) {
  assert.equal(turn.http, 200);
  assert.equal(turn.done?.status, 'completed', JSON.stringify(turn.events.slice(-2)));
  assert.equal(turn.calls.length, count, JSON.stringify(turn.events.filter(e => e.data?.message?.content?.some?.(b => b.is_error))));
  assert(!turn.events.some(e => e.data?.message?.content?.some?.(b => b.is_error)));
}

function rejected(turn, httpStatus, error) {
  assert.equal(turn.http, httpStatus);
  assert.equal(turn.code, error);
  assert.equal(turn.calls.length, 0);
}

function checkContext(calls, ambient) {
  for (const call of calls) {
    const system = call.messages[0];
    assert.equal(system.role, 'system');
    assert(system.content.includes(persona));
    for (const marker of markers) {
      assert.equal(system.content.includes(marker), ambient, 'Unexpected ambient marker on provider boundary');
      if (!ambient) assert(!JSON.stringify(call.messages).includes(marker));
    }
  }
}

const negotiated = {systemPrompt: persona, allowedTools: ['agent', 'read_file']};
async function run(binary, version, upgraded) {
  return withEngine(binary, version, async chat => {
    for (const name of ['SEED_MEMORY', 'SEED_BROADCAST']) {
      completed(await chat(name, {allowedTools: [actions[name][0]]}), 2);
    }
    const rows = [];
    let id;
    for (const mode of ['omitted', false, true]) {
      const options = {...negotiated, ...(mode === 'omitted' ? {} : {isolatePlatformContext: mode})};
      const turn = await chat('PARENT_TURN', options);
      if (!upgraded && mode !== 'omitted') {
        rejected(turn, 400, 'INVALID_OPTIONS');
        rows.push({mode, http: turn.http, rounds: 0});
        continue;
      }
      completed(turn, 3);
      assert(turn.calls.some(call => call.messages.at(-1).content === 'CHILD_TURN'));
      checkContext(turn.calls, mode !== true);
      const resumed = await chat('CONTINUE_WITH_IMAGE', {...options, images: [{mimeType: 'image/png', data: png}]}, turn.done.sessionId);
      completed(resumed, 1);
      checkContext(resumed.calls, mode !== true);
      const history = resumed.calls[0].messages;
      assert(history.some(message => message.content === 'PARENT_TURN'));
      assert(history.at(-1).content.some(part => part.image_url?.url === 'data:image/png;base64,' + png));
      const switched = await chat('SWITCH_POLICY', {...options, isolatePlatformContext: mode !== true}, turn.done.sessionId);
      if (upgraded) rejected(switched, 409, 'SESSION_PROFILE_MISMATCH');
      else rejected(switched, 400, 'INVALID_OPTIONS');
      if (mode === 'omitted') id = turn.done.sessionId;
      rows.push({mode, http: turn.http, rounds: turn.calls.length,
        messageBytes: turn.calls.map(body => sizes(body.messages)),
        toolSchemaBytes: turn.calls.map(body => body.tools ? sizes(body.tools) : 0),
        markerRounds: turn.calls.filter(body => body.messages[0].content.includes(markers[0])).length});
    }
    rejected(await chat('INVALID_MODE', {...negotiated, isolatePlatformContext: 'true'}), 400, 'INVALID_OPTIONS');
    // Omitted profile exercises both binaries. Isolated profile repeats the same tool contract.
    for (const mode of upgraded ? ['omitted', true] : ['omitted']) {
      const options = {systemPrompt: persona, allowedTools: ['search_memory'],
        requiredToolCalls: {names: ['search_memory'], minimum: 1, retryLimit: 0},
        ...(mode === true ? {isolatePlatformContext: true} : {})};
      const read = await chat('READ_AUTHORIZED', options);
      completed(read, 2);
      assert(read.calls[1].messages.at(-1).content.includes(markers[0]));
      assert.equal(read.calls[1].messages[0].content.includes(markers[0]), mode !== true);
      const skip = await chat('FINAL_WITHOUT_TOOL', options);
      assert.equal(skip.done.status, 'failed');
      assert.equal(skip.calls.length, 1);
      assert.equal(skip.code, 'REQUIRED_TOOL_NOT_USED');
      // A failed first turn still has a public session ID. Switching to or from
      // isolation on retry must fail before dispatch, including for an empty snapshot.
      const failedId = skip.done.sessionId;
      assert.match(failedId, /^[0-9a-f-]{36}$/u);
      const flipped = await chat('READ_AUTHORIZED', {...options, isolatePlatformContext: mode !== true}, failedId);
      if (upgraded) rejected(flipped, 409, 'SESSION_PROFILE_MISMATCH');
      else rejected(flipped, 400, 'INVALID_OPTIONS');
      const retried = await chat('READ_AUTHORIZED', options, failedId);
      completed(retried, 2);
      assert(retried.calls[1].messages.at(-1).content.includes(markers[0]));
      assert.equal(retried.calls[1].messages[0].content.includes(markers[0]), mode !== true);
      const unavailable = await chat('TOOL_UNAVAILABLE', {...options, allowedTools: []});
      rejected(unavailable, 200, 'REQUIRED_TOOL_UNAVAILABLE');
    }
    console.log(JSON.stringify({version, rows}));
    return {rows, legacySession: id};
  });
}

try {
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const {rows: previous, legacySession} = await run(baseline, 'baseline', false);
  if (candidate) {
    const {rows: current} = await run(candidate, 'candidate', true);
    const total = entries => entries.reduce((sum, n) => sum + n, 0);
    const isolated = current.find(row => row.mode === true);
    const legacy = previous.find(row => row.mode === 'omitted');
    for (const row of current) {
      assert.equal(row.rounds, legacy.rounds);
      assert.deepEqual(row.toolSchemaBytes, legacy.toolSchemaBytes);
    }
    assert(total(isolated.messageBytes) < total(current[0].messageBytes));
    console.log(JSON.stringify({comparison: 'parent-child-parent', legacyBytes: total(legacy.messageBytes),
      upgradedDefaultBytes: total(current[0].messageBytes), isolatedBytes: total(isolated.messageBytes),
      schemaBytes: total(isolated.toolSchemaBytes), rounds: isolated.rounds}));
    await withEngine(candidate, 'baseline', async chat => {
      const resumed = await chat('RESUME_AFTER_UPGRADE', {...negotiated, isolatePlatformContext: false}, legacySession);
      completed(resumed, 1);
      checkContext(resumed.calls, true);
      assert(resumed.calls[0].messages.some(message => message.content === 'PARENT_TURN'));
      rejected(await chat('SWITCH_AFTER_UPGRADE', {...negotiated, isolatePlatformContext: true}, legacySession),
        409, 'SESSION_PROFILE_MISMATCH');
      console.log(JSON.stringify({migration: 'legacy history retained', explicitFalse: 200, changedProfile: 409}));
    });
  }
} finally {
  provider.closeAllConnections();
  await new Promise(resolve => provider.close(resolve));
  await rm(temp, {recursive: true, force: true});
}
