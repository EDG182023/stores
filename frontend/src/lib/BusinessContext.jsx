import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { supabase } from './supabase.js';
import { setCurrentBusinessId, wakeServer } from './api.js';
import { DEPOT_MODULES } from './format.js';

const Ctx = createContext(null);
const STORE_KEY = 'stockfacil-business';
// La API key no se lee directo (sólo el dueño, con get_api_key)
export const BUSINESS_FIELDS = 'id, owner_id, name, currency, created_at, rubro, plan, modules, settings, timezone';

export function BusinessProvider({ session, children }) {
  const [memberships, setMemberships] = useState([]);   // [{ role, business }]
  const [business, setBusinessState] = useState(null);
  const [access, setAccess] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);

  const loadAccess = useCallback(async (b) => {
    if (!b) { setAccess(null); return; }
    const { data, error: err } = await supabase.rpc('my_access', { p_business: b.id });
    if (err) { setError(err.message); setAccess(null); return; }
    setAccess(data);
  }, []);

  const select = useCallback(async (b) => {
    setBusinessState(b);
    setCurrentBusinessId(b?.id || null);
    if (b) localStorage.setItem(STORE_KEY, b.id);
    await loadAccess(b);
  }, [loadAccess]);

  const reload = useCallback(async (preferId) => {
    // Invitaciones pendientes para este email: se aceptan solas al entrar
    await supabase.rpc('accept_invites').then(() => {}, () => {});
    supabase.rpc('is_platform_admin').then(({ data }) => setIsPlatformAdmin(data === true), () => {});
    const { data, error: err } = await supabase.from('business_members')
      .select(`role, created_at, businesses(${BUSINESS_FIELDS})`)
      .eq('user_id', session.user.id).order('created_at');
    if (err) {
      setError(/business_members/.test(err.message)
        ? 'Falta actualizar la base de datos: corré migration_003 en Supabase.' : err.message);
      setLoading(false);
      return;
    }
    const list = (data || []).filter((m) => m.businesses).map((m) => ({ role: m.role, business: m.businesses }));
    setMemberships(list);
    const wanted = preferId || localStorage.getItem(STORE_KEY);
    const pick = list.find((m) => m.business.id === wanted) || list[0];
    await select(pick?.business || null);
    setLoading(false);
  }, [session.user.id, select]);

  useEffect(() => { reload(); }, [reload]);
  // Con la sesión abierta despertamos el backend: así el asistente responde rápido desde el primer mensaje
  useEffect(() => { wakeServer(); }, []);

  // Actualiza el negocio actual (después de editarlo) y su acceso
  const setBusiness = useCallback(async (b) => {
    setMemberships((ms) => ms.map((m) => (m.business.id === b.id ? { ...m, business: b } : m)));
    await select(b);
  }, [select]);

  const switchBusiness = useCallback(async (id) => {
    const m = memberships.find((x) => x.business.id === id);
    if (m) await select(m.business);
  }, [memberships, select]);

  const value = useMemo(() => {
    // Tienda desactivada por StockFácil: sólo lectura (la base igual rechaza las escrituras)
    const disabled = access?.active === false;
    const perms = (access?.perms || []).filter((p) => !disabled || p === 'ver_costos');
    const modules = access?.modules || business?.modules || [];
    // Base sin la migración 008: sin permisos de tareas ni configurar_deposito → se deducen de los viejos
    const legacy = !perms.some((p) => p.startsWith('tarea_'));
    const can = (p) => {
      if (perms.includes(p)) return true;
      if (legacy && p.startsWith('tarea_')) return perms.includes('deposito');
      if (legacy && p === 'configurar_deposito') return perms.includes('configurar');
      return false;
    };
    const hasModule = (m) => modules.includes(m);
    return {
      session, business, businesses: memberships, access, loading, error, reload, setBusiness, switchBusiness,
      role: access?.role,
      disabled,
      isPlatformAdmin,
      can,
      hasModule,
      hasDepot: DEPOT_MODULES.some(hasModule),
      isOperario: access?.role === 'deposito',
      isIndustrial: business?.plan === 'industrial',
    };
  }, [session, business, memberships, access, loading, error, reload, setBusiness, switchBusiness, isPlatformAdmin]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useBusiness = () => useContext(Ctx);
