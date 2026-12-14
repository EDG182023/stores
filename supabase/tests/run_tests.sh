#!/bin/bash
# Pruebas de la base en un Postgres LOCAL (nunca en producción).
# Uso: sudo ./supabase/tests/run_tests.sh   (necesita el usuario postgres local)
# Crea la base "stockunit", simula lo mínimo de Supabase, corre schema + 002 + datos viejos
# + 003 en una sola transacción (como el SQL Editor), la vuelve a correr (idempotencia) y prueba todo.
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
S="$(dirname "$DIR")"
DB=${DB:-stockunit}
TMP=$(mktemp -d); cp "$S"/*.sql "$DIR"/*.sql "$TMP"/; chmod -R a+rX "$TMP"
su postgres -c "dropdb --if-exists $DB; createdb $DB"
run() { su postgres -c "psql -q -X -v ON_ERROR_STOP=1 $2 -d $DB -f $TMP/$1" 2>&1 | grep -v NOTICE || true; }
run supabase_stub.sql
run schema.sql
run migration_002_asistente_fotos.sql
run legacy_seed.sql
run migration_003_rubros_roles_industrial.sql -1
run migration_004_admin_plataforma.sql -1
run migration_003_rubros_roles_industrial.sql -1
run migration_004_admin_plataforma.sql -1
t() { su postgres -c "psql -q -X -t -v ON_ERROR_STOP=1 -d $DB -f $TMP/$1" 2>&1 \
    | grep -E "ok  |ERROR|FALLÓ|PASARON|CONTEXT" | sed "s/^psql:[^ ]* NOTICE:  //"; }
t test_003.sql
t test_004.sql
# La 005 cambia la regla del plan: lo define la suscripción (en la prueba gratis, todo).
# Por eso se aplica después de probar la 003 y la 004.
run migration_005_suscripciones.sql -1
run migration_005_suscripciones.sql -1
t test_005.sql
run migration_006_pedidos_cabecera.sql -1
run migration_006_pedidos_cabecera.sql -1
t test_006.sql
# La 007 (posiciones, picking y recepción) no depende de la 006
run migration_007_posiciones_picking_recepcion.sql -1
run migration_007_posiciones_picking_recepcion.sql -1
t test_007.sql
# La 008 (roles por trabajo y picking con responsable) va después de la 007
run migration_008_roles_deposito.sql -1
run migration_008_roles_deposito.sql -1
t test_008.sql
# La 009 (pedidos de baja y arrepentimiento) sólo necesita la 004
run migration_009_bajas.sql -1
run migration_009_bajas.sql -1
t test_009.sql
# La 010 (auditoría detallada) sólo necesita la 003
run migration_010_auditoria_detallada.sql -1
run migration_010_auditoria_detallada.sql -1
t test_010.sql
# La 011 (el stock se mueve por su flujo) va después de la 008; no depende de la 010
run migration_011_flujo_wms.sql -1
run migration_011_flujo_wms.sql -1
t test_011.sql
# La 012 (Remarcador con IA) sólo necesita la 003
run migration_012_remarcador.sql -1
run migration_012_remarcador.sql -1
t test_012.sql
rm -rf "$TMP"
