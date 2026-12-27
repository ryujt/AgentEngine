import http from 'node:http';

// Deterministic model boundary. Both independent agent engines, their tools,
// session stores and HTTP servers remain real in the integration suite.
export async function startProvider(workspace) {
  const observed = [];
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    if (!req.url.endsWith('/chat/completions')) { res.writeHead(404); res.end('{}'); return; }
    const input = JSON.parse(raw);
    observed.push(input);
    const messages = input.messages ?? [];
    const latest = [...messages].reverse().find(m => m.role === 'user');
    const text = typeof latest?.content === 'string' ? latest.content : JSON.stringify(latest?.content);
    if (text?.includes('SCENARIO_WAIT')) { req.on('close', () => {}); res.on('close', () => {}); return; }
    if (text?.includes('SCENARIO_ERROR')) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Synthetic provider authentication failure', type: 'invalid_api_key', code: 'invalid_api_key' } })); return; }
    let content = 'PARITY_OK', call;
    if (text?.includes('SCENARIO_TOOL')) {
      const last = messages.at(-1);
      const suffix = text.includes('SCENARIO_TOOL_RUST') ? '-rust' : text.includes('SCENARIO_TOOL_NODE') ? '-node' : '';
      if (last?.role !== 'tool') {
        const tool = input.tools?.find(t => t.function.name === 'write_file');
        if (!tool) { res.writeHead(500); res.end('{}'); return; }
        call = { index: 0, id: 'call_parity_write', type: 'function', function: { name: tool.function.name, arguments: JSON.stringify({ file_path: `${workspace}/parity-output${suffix}.txt`, content: 'parity-tool-output\n' }) } };
      } else content = 'Tool completed: parity-tool-output';
    } else if (text?.includes('SCENARIO_RECALL')) {
      const hasMemory = messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('SCENARIO_REMEMBER ORCHID_734'));
      content = hasMemory ? 'ORCHID_734' : 'MEMORY_MISSING';
    } else if (text?.includes('SCENARIO_REMEMBER')) content = 'Remembered ORCHID_734';
    const message = { role: 'assistant', content: call ? null : content, ...(call ? { tool_calls: [call] } : {}) };
    const base = { id: 'chatcmpl-parity', created: 1800000000, model: input.model, object: 'chat.completion' };
    if (!input.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ...base, choices: [{ index: 0, message, finish_reason: call ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } })); return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    send({ role: 'assistant', content: '' });
    if (call) send({ tool_calls: [call] });
    else { send({ content: content.slice(0, 8) }); send({ content: content.slice(8) }); }
    send({}, call ? 'tool_calls' : 'stop');
    res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, observed, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}

export function parseEvents(text) {
  return text.split(/\r?\n\r?\n/u).flatMap(frame => {
    const data = frame.split(/\r?\n/u).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    return data ? [JSON.parse(data)] : [];
  });
}

// Reuse the deterministic model oracle behind a native Ollama wire boundary.
export async function startNativeProvider(workspace) {
  const model = await startProvider(workspace);
  const server = http.createServer(async (req, res) => {
    if (req.url !== '/api/chat') { res.writeHead(405); res.end('{}'); return; }
    let raw = ''; req.setEncoding('utf8'); for await (const chunk of req) raw += chunk;
    const input = JSON.parse(raw);
    const controller = new AbortController(); res.on('close', () => controller.abort());
    try {
      const response = await fetch(`${model.url}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, stream: false }), signal: controller.signal });
      const value = await response.json();
      if (!response.ok) { res.writeHead(response.status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); return; }
      const reply = value.choices[0].message;
      const message = { role: 'assistant', content: reply.content ?? '', ...(reply.tool_calls ? { tool_calls: reply.tool_calls.map(call => ({ function: { name: call.function.name, arguments: JSON.parse(call.function.arguments) } })) } : {}) };
      const stats = { done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 8 };
      if (!input.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ message, ...stats })); return; }
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      if (message.tool_calls) res.write(`${JSON.stringify({ message, done: false })}\n`);
      else for (const content of [message.content.slice(0, 8), message.content.slice(8)]) res.write(`${JSON.stringify({ message: { role: 'assistant', content }, done: false })}\n`);
      res.end(`${JSON.stringify({ message: { role: 'assistant', content: '' }, ...stats })}\n`);
    } catch { if (!res.destroyed) res.destroy(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, observed: model.observed, close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await model.close(); } };
}
