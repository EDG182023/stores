import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ||= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'sb_secret_test';
const { withActor, actorHeaders, currentActor } = await import('./supabase.js');

const U = '11111111-2222-3333-4444-555555555555';

test('sin contexto no agrega encabezados', () => {
  assert.deepEqual(actorHeaders(), {});
});

test('el asistente pedido desde Telegram queda con persona, canal y vía', async () => {
  await withActor({ userId: U, source: 'telegram', via: 'telegram' }, async () => {
    await withActor({ source: 'asistente' }, async () => {
      await new Promise((r) => setTimeout(r, 1));
      assert.deepEqual(actorHeaders(), { 'x-sf-user': U, 'x-sf-source': 'asistente', 'x-sf-via': 'telegram' });
    });
    assert.equal(currentActor().source, 'telegram');
  });
});

test('un id que no es uuid no se manda', () => {
  assert.deepEqual(actorHeaders({ userId: '12345', source: 'web' }), { 'x-sf-source': 'web' });
});
