import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readOnlyIfDisabled, DISABLED_TEXT } from './readonly.js';

const owner = { role: 'dueno', perms: ['ver_costos', 'vender', 'productos', 'reponer', 'configurar'], modules: ['stock'] };

test('tienda activa: el acceso no cambia', () => {
  assert.deepEqual(readOnlyIfDisabled({ ...owner, active: true }), { ...owner, active: true });
  assert.equal(readOnlyIfDisabled(null), null);
});

test('tienda desactivada: sólo permisos de lectura y aviso', () => {
  const a = readOnlyIfDisabled({ ...owner, active: false, disabled_reason: 'Falta de pago' });
  assert.deepEqual(a.perms, ['ver_costos']);
  assert.equal(a.readonly, true);
  assert.match(DISABLED_TEXT(a), /desactivada \(Falta de pago\)/);
});
