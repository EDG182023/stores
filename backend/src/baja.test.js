import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ||= 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'sb_secret_test';
const { requestCode } = await import('./baja.js');

test('código de trámite legible y con prefijo por tipo', () => {
  assert.match(requestCode('baja'), /^BAJA-[2-9A-HJ-NP-Z]{6}$/);
  assert.match(requestCode('arrepentimiento'), /^ARR-[2-9A-HJ-NP-Z]{6}$/);
  assert.equal(requestCode('baja', Buffer.from([0, 1, 2, 3, 4, 5])), 'BAJA-234567');
});
