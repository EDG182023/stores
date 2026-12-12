// Tienda desactivada (migration_004): sin dependencias, para poder probarlo sin base.
// Permisos que sólo leen: con la tienda desactivada (migration_004) quedan sólo estos,
// así el bot y el asistente no ofrecen acciones que la base va a rechazar.
const READ_PERMS = ['ver_costos'];
export function readOnlyIfDisabled(access) {
  if (!access || access.active !== false) return access;
  return { ...access, perms: (access.perms || []).filter((p) => READ_PERMS.includes(p)), readonly: true };
}
export const DISABLED_TEXT = (access) =>
  `⛔ La tienda está desactivada${access?.disabled_reason ? ` (${access.disabled_reason})` : ''}. Podés consultar, pero no cargar ni vender. Contactá a StockFácil para reactivarla.`;
