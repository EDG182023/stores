#!/bin/bash
# Corre: stub de Supabase + schema + 002 + datos viejos + 003 (en UNA transacción, como el SQL Editor) + pruebas
set -e
S=/home/user/stores/supabase
su postgres -c "dropdb --if-exists stocktest; createdb stocktest"
run() { su postgres -c "psql -q -X -v ON_ERROR_STOP=1 $2 -d stocktest -f $1" 2>&1 | grep -v NOTICE || true; }
run /home/user/pgtest/supabase_stub.sql
run $S/schema.sql
run $S/migration_002_asistente_fotos.sql
run $S/tests/legacy_seed.sql
run $S/migration_003_rubros_roles_industrial.sql -1
# idempotencia: correrla de nuevo no debe romper
[ "$RERUN" = 1 ] && run $S/migration_003_rubros_roles_industrial.sql -1
su postgres -c "psql -q -X -v ON_ERROR_STOP=1 -d stocktest -f $S/tests/test_003.sql" 2>&1 | grep -v "^NOTICE\|^$" 
