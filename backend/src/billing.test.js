import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.SUPABASE_URL ||= 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'sb_secret_test';
const { validSignature } = await import('./billing.js');

const sign = (secret, manifest) => crypto.createHmac('sha256', secret).update(manifest).digest('hex');

test('firma de Mercado Pago válida', () => {
  const v1 = sign('s3cr3t', 'id:123abc;request-id:req-1;ts:1700000000;');
  assert.equal(validSignature({ secret: 's3cr3t', signature: `ts=1700000000,v1=${v1}`, requestId: 'req-1', dataId: '123ABC' }), true);
});

test('firma inválida o ausente', () => {
  assert.equal(validSignature({ secret: 's3cr3t', signature: 'ts=1,v1=deadbeef', requestId: 'r', dataId: '1' }), false);
  assert.equal(validSignature({ secret: 's3cr3t', signature: undefined, requestId: 'r', dataId: '1' }), false);
});

test('sin secreto configurado no se valida', () => {
  assert.equal(validSignature({ secret: '', signature: undefined }), true);
});
