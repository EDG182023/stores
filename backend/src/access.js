// Acceso de un usuario a un negocio: rol, permisos y módulos.
// La fuente de verdad es la base (función member_access de migration_003); acá sólo se consulta.
import { supabase } from './supabase.js';
import { readOnlyIfDisabled } from './readonly.js';

export { readOnlyIfDisabled, DISABLED_TEXT } from './readonly.js';

export const ROLE_LABEL = { dueno: 'Dueño', encargado: 'Encargado', vendedor: 'Vendedor', deposito: 'Operario' };

/** { role, perms[], modules[], plan, rubro, settings, timezone } o null si no es miembro */
export async function getAccess(businessId, userId) {
  if (!businessId || !userId) return null;
  const { data, error } = await supabase.rpc('member_access', { p_business: businessId, p_user: userId });
  if (error) throw new Error(`No se pudo leer el acceso (¿corriste migration_003?): ${error.message}`);
  return readOnlyIfDisabled(data);
}

export const can = (access, perm) => Boolean(access?.perms?.includes(perm));
export const hasModule = (access, mod) => Boolean(access?.modules?.includes(mod));

/** Negocios del usuario; devuelve el pedido (si es miembro) o el primero */
export async function resolveBusiness(userId, wantedId) {
  const { data, error } = await supabase.from('business_members')
    .select('business_id, created_at, businesses(id, name, currency)')
    .eq('user_id', userId).order('created_at');
  if (error) throw new Error(error.message);
  const list = (data || []).map((m) => m.businesses).filter(Boolean);
  return list.find((b) => b.id === wantedId) || list[0] || null;
}

