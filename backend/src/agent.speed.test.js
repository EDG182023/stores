// Pruebas de velocidad del asistente con fetch simulado (sin red ni base real):
// historial/tope en paralelo, herramientas de lectura en paralelo, búsqueda acotada,
// reasoning_effort y avisos de progreso.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_test';
process.env.GEMINI_API_KEY = 'g';
delete process.env.GROQ_API_KEY; delete process.env.OPENROUTER_API_KEY; delete process.env.AI_PROVIDER;
delete process.env.AI_REASONING_EFFORT;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const PRODUCTS = Array.from({ length: 120 }, (_, i) => ({ id: `p${i}`, name: `Remera ${i}`, stock: 5, min_stock: 1, sale_price: 100, unit_cost: 50, unit: 'u' }));

let llmBodies; let llmReplies; let inFlight; let maxInFlight; let rejectReasoning;
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.includes('generativelanguage')) {
    const body = JSON.parse(init.body);
    llmBodies.push(body);
    if (rejectReasoning && body.reasoning_effort) return json({ error: { message: 'reasoning_effort not supported' } }, 400);
    return json({ choices: [{ message: llmReplies.shift() }] });
  }
  // Supabase REST: medimos cuántas consultas corren a la vez
  inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
  await sleep(30);
  inFlight--;
  if (url.includes('/auth/v1/user')) return json({ id: 'u1', aud: 'authenticated' });
  if (url.includes('/rest/v1/business_members')) return json([{ business_id: 'b1', businesses: { id: 'b1', name: 'Test', currency: 'ARS' } }]);
  if (url.includes('/rpc/member_access')) return json({ role: 'dueno', perms: ['productos', 'vender', 'ver_costos'], modules: ['asistente'] });
  if (url.includes('/rpc/ai_consume')) return json({ allowed: true });
  if (url.includes('/assistant_messages')) return init.method === 'POST' ? json([], 201) : json([]);
  if (url.includes('/rest/v1/products')) return json(PRODUCTS);
  if (url.includes('/rest/v1/documents')) return json([]);
  return json([]);
};

const { runAgent } = await import('./agent.js');
const access = { role: 'dueno', perms: ['productos', 'vender', 'ver_costos', 'pedidos'], modules: ['asistente', 'pedidos'] };
const business = { id: 'b1', name: 'Test', currency: 'ARS' };
const reset = () => { llmBodies = []; inFlight = 0; maxInFlight = 0; rejectReasoning = false; };

test('corre en paralelo las herramientas de lectura, acota la búsqueda y avisa el progreso', async () => {
  reset();
  llmReplies = [
    { role: 'assistant', content: null, tool_calls: [
      { id: 'a', type: 'function', function: { name: 'buscar_productos', arguments: '{}' } },
      { id: 'b', type: 'function', function: { name: 'pedidos_abiertos', arguments: '{}' } },
    ] },
    { role: 'assistant', content: 'Tenés **120** productos.' },
  ];
  const statuses = [];
  const out = await runAgent({ business, access, userId: 'u1', message: 'qué tengo', onStatus: (s) => statuses.push(s) });
  assert.equal(out.reply, 'Tenés **120** productos.');
  assert.ok(maxInFlight >= 2, 'consultas en paralelo');
  assert.deepEqual(statuses, ['Pensando…', 'Buscando productos…', 'Preparando la respuesta…']);
  assert.equal(llmBodies[0].reasoning_effort, 'low');
  const toolMsg = llmBodies[1].messages.find((m) => m.role === 'tool' && m.tool_call_id === 'a');
  const res = JSON.parse(toolMsg.content);
  assert.equal(res.total, 120);
  assert.equal(res.productos.length, 30);
  assert.match(res.aviso, /30 de 120/);
  // La fecha va al final del prompt para que el comienzo se repita igual (caché)
  assert.match(llmBodies[0].messages[0].content, /Ahora: [^\n]+$/);
});

test('si el modelo no acepta reasoning_effort, reintenta sin él', async () => {
  reset();
  rejectReasoning = true;
  llmReplies = [{ role: 'assistant', content: 'Hola!' }];
  const out = await runAgent({ business, access, userId: 'u1', message: 'hola' });
  assert.equal(out.reply, 'Hola!');
  assert.equal(llmBodies.length, 2);
  assert.equal(llmBodies[1].reasoning_effort, undefined);
});

test('AI_REASONING_EFFORT=off no manda el parámetro', async () => {
  const { reasoningEffort } = await import('./llm.js');
  const saved = process.env.AI_REASONING_EFFORT;
  try {
    process.env.AI_REASONING_EFFORT = 'off';
    assert.equal(reasoningEffort({ reasoning: true }), undefined);
    process.env.AI_REASONING_EFFORT = 'medium';
    assert.equal(reasoningEffort({ reasoning: true }), 'medium');
    assert.equal(reasoningEffort({ reasoning: false }), undefined);
  } finally {
    if (saved === undefined) delete process.env.AI_REASONING_EFFORT; else process.env.AI_REASONING_EFFORT = saved;
  }
});

test('POST /api/chat con stream manda avances y el resultado en NDJSON', async () => {
  reset();
  llmReplies = [{ role: 'assistant', content: 'Listo, vendido.' }];
  const express = (await import('express')).default;
  const { api } = await import('./api.js');
  const app = express().use('/api', api);
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const realFetch = (await import('node:http')).request;
    const body = await new Promise((resolve, reject) => {
      const req = realFetch({ port, path: '/api/chat', method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t', 'x-business-id': 'b1' } }, (res) => {
        assert.match(res.headers['content-type'], /ndjson/);
        let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(d));
      });
      req.on('error', reject);
      req.end(JSON.stringify({ message: 'vendí 1', stream: true }));
    });
    const lines = body.trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines[0], { status: 'Pensando…' });
    assert.equal(lines.at(-1).done.reply, 'Listo, vendido.');
  } finally {
    server.close();
  }
});
