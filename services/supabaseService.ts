import { createClient } from '@supabase/supabase-js';
import { slugify } from '../utils/slugify';
import { normalizeBusinessNameKey, businessNameCandidatePattern } from '../utils/businessName';
import { detectImageKind, IMAGE_KIND_MIME, IMAGE_KIND_EXT } from '../utils/imageSignature';
import type { ReviewSubject, Notification, LogoTone } from '../types';
import { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_STORAGE_KEY } from '../constants';

// Initialize Supabase client - Updated 2025-12-16 with performance optimizations
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || SUPABASE_ANON_KEY;

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    ...(SUPABASE_STORAGE_KEY ? { storageKey: SUPABASE_STORAGE_KEY } : {}),
  },
  global: {
    headers: {
      'x-client-info': 'opynio-web',
    },
  },
  db: {
    schema: 'public',
  },
  realtime: {
    params: {
      eventsPerSecond: 2,
    },
  },
});

// ==================== SIMPLE IN-MEMORY CACHE ====================
interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

const cache = new Map<string, CacheEntry<any>>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes default
const SHORT_CACHE_TTL = 60 * 1000; // 1 minute for frequently changing data

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL) {
    cache.delete(key);
    return null;
  }
  return entry.data;
}

function setCache<T>(key: string, data: T, ttl: number = CACHE_TTL): void {
  cache.set(key, { data, timestamp: Date.now() });
  // Clean old entries periodically
  if (cache.size > 100) {
    const now = Date.now();
    for (const [k, v] of cache.entries()) {
      if (now - v.timestamp > ttl) cache.delete(k);
    }
  }
}

export function clearCache(pattern?: string): void {
  if (!pattern) {
    cache.clear();
  } else {
    for (const key of cache.keys()) {
      if (key.includes(pattern)) cache.delete(key);
    }
  }
}

// ==================== AUTH FUNCTIONS ====================

export const signIn = async (email: string, password: string) => {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
};

export const signInWithGoogle = async () => {
  // IMPORTANTE: la ruta tiene que coincidir con el path en español ("post-acceso").
  // En el dominio raíz, LanguagePathValidator SOLO acepta paths en español; si
  // pasamos "/post-login" (literal en inglés/it/br) el validator dispara
  // window.location.replace('/404') antes de que PostLoginRedirect pueda correr.
  const redirectTo = `${window.location.origin}/post-acceso`;
  console.log('[signInWithGoogle] starting OAuth', { redirectTo });
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo },
  });
  if (error) {
    console.error('[signInWithGoogle] OAuth init error', error);
    throw error;
  }
  return data;
};

export const signOut = async () => {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
};

export const signUp = async (email: string, password: string, fullName: string) => {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        full_name: fullName,
      },
    },
  });
  if (error) throw error;
  return data;
};

// redirectPath: la ruta de restablecer en el idioma/pais del usuario. Antes
// era siempre /reset-password (ruta inglesa): cambiaba la web a ingles y al
// terminar mandaba a /en/login.
export const resetPassword = async (email: string, redirectPath = '/reset-password') => {
  const { data, error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}${redirectPath}`,
  });
  if (error) throw error;
  return data;
};

export const updatePassword = async (newPassword: string) => {
  const { data, error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw error;
  return data;
};

export const signUpUser = async (email: string, password: string, fullName: string, username: string) => {
  console.log('[signUpUser] auth.signUp', { email, fullName, username });
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        full_name: fullName,
        username: username,
        role: 'user',
      },
    },
  });
  if (error) {
    console.error('[signUpUser] auth.signUp error', error);
    throw error;
  }
  console.log('[signUpUser] auth.signUp ok', { userId: data.user?.id, hasSession: !!data.session });
  return data;
};

export const signUpBusiness = async (
  email: string,
  password: string,
  businessName: string,
  username: string,
  country?: string,
  contactName?: string,
) => {
  // role/business_name/country viajan en raw_user_meta_data sólo para que
  // PostLoginRedirect detecte la intención de signup-empresa cuando el usuario
  // confirma el email en otro dispositivo (donde localStorage no llega).
  // El profile siempre se crea como 'authenticated'; la promoción a
  // 'business_owner' ocurre explícitamente en CompleteBusinessRegistrationPage.
  const metadata = {
    full_name: contactName?.trim() || businessName,
    username,
    intended_role: 'business_owner',
    business_name: businessName,
    ...(country ? { country } : {}),
  };
  // emailRedirectTo asegura que tras confirmar el email (potencialmente
  // en otro dispositivo donde no llega localStorage) Supabase devuelva al
  // usuario a /post-acceso?type=business → PostLoginRedirect detecta el
  // ?type=business y lo enruta al wizard sin depender de la metadata.
  const emailRedirectTo = typeof window !== 'undefined'
    ? `${window.location.origin}/post-acceso?type=business`
    : undefined;
  console.log('[signUpBusiness] auth.signUp', { email, metadata, emailRedirectTo });
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: metadata, emailRedirectTo },
  });
  if (error) {
    console.error('[signUpBusiness] auth.signUp error', error);
    throw error;
  }
  console.log('[signUpBusiness] auth.signUp ok', { userId: data.user?.id, hasSession: !!data.session });
  return data;
};

export const signInWithGoogleForBusiness = async () => {
  // Misma razón que en signInWithGoogle: usar el path en español ("post-acceso")
  // o LanguagePathValidator nos vota a /404 antes de que PostLoginRedirect arranque.
  // El query ?type=business viaja con el redirect y le dice a PostLoginRedirect
  // que debe enrutarse a CompleteBusinessRegistrationPage. Esto es resistente
  // a que localStorage se pierda durante el OAuth (Edge a veces lo limpia, y
  // Google OAuth no permite custom user_metadata como en email signup).
  const redirectTo = `${window.location.origin}/post-acceso?type=business`;
  console.log('[signInWithGoogleForBusiness] starting OAuth', { redirectTo });
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      queryParams: {
        access_type: 'offline',
        prompt: 'consent',
      },
    },
  });
  if (error) {
    console.error('[signInWithGoogleForBusiness] OAuth init error', error);
    throw error;
  }
  return data;
};

export const sendPasswordResetEmail = async (email: string, redirectPath?: string) => {
  return resetPassword(email, redirectPath);
};

export const updateUserPassword = async (newPassword: string) => {
  return updatePassword(newPassword);
};

export const isUsernameTaken = async (username: string) => {
  const { data, error } = await supabase
    .from('profiles')
    .select('username')
    .eq('username', username)
    .maybeSingle();
  if (error) throw error;
  return data !== null;
};

// ==================== USER PROFILE FUNCTIONS ====================

export const getUserProfile = async (userIdOrUser: string | { id: string }) => {
  // Handle both string userId and User object
  const userId = typeof userIdOrUser === 'string' ? userIdOrUser : userIdOrUser.id;

  // Check cache first (short TTL for user data)
  const cacheKey = `profile_${userId}`;
  const cached = getCached<any>(cacheKey);
  if (cached !== null) return cached;

  // Use maybeSingle() instead of single() to return null instead of error when profile doesn't exist
  // This allows AuthContext to create a new profile for new users
  // Use select('*') to avoid errors from non-existent columns (email, bio don't exist in profiles table)
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();

  if (error) throw error;

  // Only cache if we found data
  if (data) {
    setCache(cacheKey, data, SHORT_CACHE_TTL);
  }
  return data;
};

/**
 * Sube la foto de perfil a avatars/<userId>/... y devuelve su URL publica.
 * La migracion 20260923180000 limita el bucket a JPG/PNG/WebP de 2 MB y cada
 * usuario solo puede escribir en su carpeta.
 */
export const uploadAvatar = async (userId: string, file: File): Promise<string> => {
  const extension = (file.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
  const path = `${userId}/avatar-${Date.now()}.${extension}`;
  const { error } = await supabase.storage
    .from('avatars')
    .upload(path, file, { cacheControl: '31536000', upsert: false, contentType: file.type });
  if (error) throw error;
  return supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl;
};

/**
 * Borra del bucket una foto de perfil a partir de su URL publica. Solo si esta
 * en avatars/<userId>/ (la politica de storage tampoco deja otra cosa): una
 * URL externa (Google, Gravatar) o de otra carpeta se ignora.
 *
 * Se usa al cambiar de foto: la anterior se subio con cacheControl de un año y
 * seguia publica para siempre. Nunca lanza: el perfil ya esta guardado y un
 * fichero huerfano no debe convertirse en un error para el usuario.
 */
export const deleteOwnAvatarByUrl = async (userId: string, url: string | null | undefined): Promise<void> => {
  if (!url) return;
  const marca = '/storage/v1/object/public/avatars/';
  const i = url.indexOf(marca);
  if (i < 0) return;
  let ruta: string;
  try {
    ruta = decodeURIComponent(url.slice(i + marca.length).split('?')[0]);
  } catch {
    return;
  }
  if (!ruta.startsWith(`${userId}/`) || ruta.includes('..')) return;
  const { error } = await supabase.storage.from('avatars').remove([ruta]);
  if (error) console.warn('No se pudo borrar la foto de perfil anterior:', error);
};

export const updateUserProfile = async (userId: string, updates: any) => {
  const { data, error } = await supabase
    .from('profiles')
    .update(updates)
    .eq('id', userId)
    .select()
    .single();
  if (error) throw error;
  // Clear cache after update
  clearCache(`profile_${userId}`);
  return data;
};

/**
 * Cambio de rol desde el panel de admin (Usuarios).
 * - Solo crea empresa si el rol PASA a business_owner y el usuario aun no tiene
 *   ninguna. Antes el modal venia con el rol actual preseleccionado y cada
 *   Guardar sobre un business_owner creaba otra empresa con su nombre.
 * - Un admin no puede quitarse a si mismo el rol de admin (se quedaria fuera
 *   del panel sin que nadie lo avise). La pagina ya lo impide; esto es la red.
 * - Si el rol no cambia, no escribe nada.
 * - Dos escrituras no atomicas (rol y empresa): primero el rol (lo que puede
 *   fallar por permisos) y despues la empresa. Si la empresa falla se restaura
 *   el rol anterior, asi el estado vuelve al original y el admin puede repetir.
 *   (Al reves, un fallo del rol dejaba una empresa huerfana a nombre de alguien
 *   sin el rol. Y con el rol ya cambiado un reintento no creaba la empresa: el
 *   atajo "si el rol no cambia" salia antes.)
 */
export const updateUserRole = async (userId: string, role: string, businessName?: string) => {
  const { data: current, error: currentError } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .single();
  if (currentError) throw currentError;

  if (current.role === 'admin' && role !== 'admin') {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user?.id === userId) {
      throw new Error('No puedes quitarte a ti mismo el rol de administrador. Pídeselo a otro administrador.');
    }
  }

  if (current.role === role) return current;

  const nombre = businessName?.trim();
  let crearEmpresa = false;
  if (role === 'business_owner' && nombre) {
    const { count, error: countError } = await supabase
      .from('businesses')
      .select('id', { count: 'exact', head: true })
      .eq('owner_id', userId);
    if (countError) throw countError;
    crearEmpresa = !count;
  }

  // 1. El rol.
  const { data, error } = await supabase
    .from('profiles')
    .update({ role })
    .eq('id', userId)
    .select()
    .single();

  if (error) throw error;

  // 2. La empresa, si hace falta.
  if (crearEmpresa) {
    try {
      const slug = await generateUniqueSlug(nombre!);
      const { error: businessError } = await supabase
        .from('businesses')
        .insert([{
          name: nombre,
          slug: slug || null,
          category: 'Sectores Emergentes y Otros', // categoria valida por defecto ("General" no existe)
          country: 'ES', // Default country - can be updated later
          owner_id: userId,
        }])
        .select()
        .single();
      if (businessError) throw businessError;
    } catch (fallo: any) {
      // Volver al rol de antes: ni empresa ni cambio de rol a medias.
      const { error: restoreError } = await supabase
        .from('profiles')
        .update({ role: current.role })
        .eq('id', userId);
      const motivo = fallo?.message || 'error desconocido';
      throw new Error(
        restoreError
          ? `No se pudo crear la empresa (${motivo}) y tampoco restaurar el rol anterior: el usuario ha quedado como "${role}" sin empresa. Corrígelo a mano.`
          : `No se pudo crear la empresa (${motivo}). No se ha cambiado el rol del usuario.`
      );
    }
  }

  return data;
};

// Old function signature - kept for backward compatibility
export const upgradeUserToBusinessOwnerLegacy = async (userId: string, businessId: string, plan: string) => {
  const { data, error } = await supabase
    .from('profiles')
    .update({
      role: 'business_owner',
      plan,
    })
    .eq('id', userId)
    .select()
    .single();
  if (error) throw error;
  return data;
};

// Calls the SECURITY DEFINER RPC that creates the business and promotes the user to
// business_owner atomically. Plan changes are server-controlled (only Stripe webhook
// can set paid plans), and the role-change trigger guard accepts the call because the
// RPC runs as postgres. Direct UPDATE on profiles.role from the client is blocked.
export const upgradeUserToBusinessOwner = async (params: {
  businessName: string;
  category: string;
  plan: string;
  country: string;
  description?: string;
  logo_url?: string;
  google_maps_url?: string;
  latitude?: number;
  longitude?: number;
}): Promise<string> => {
  const { data, error } = await supabase.rpc('upgrade_user_to_business_owner', {
    p_business_name: params.businessName,
    p_category: params.category,
    p_plan: params.plan, // server-side ignored; kept for signature compatibility
    p_country: params.country,
    p_description: params.description ?? null,
    p_logo_url: params.logo_url ?? null,
    p_google_maps_url: params.google_maps_url ?? null,
    p_latitude: params.latitude ?? null,
    p_longitude: params.longitude ?? null,
  });
  if (error) throw error;
  return data as string;
};

// ==================== BUSINESS FUNCTIONS ====================

export const getBusinessByName = async (name: string) => {
  try {
    // Check cache first
    const cacheKey = `business_name_${name.toLowerCase().trim()}`;
    const cached = getCached<any>(cacheKey);
    if (cached !== null) return cached;

    // Normalize the name
    const normalizedName = name
      .replace(/[\u2502\u00A6\u2758]/g, '|')
      .normalize('NFC')
      .trim();

    // Try exact match first (most common case)
    const { data: exactMatch, error: exactError } = await supabase
      .from('businesses')
      .select('*')
      .eq('name', normalizedName)
      .maybeSingle();

    if (exactMatch) {
      setCache(cacheKey, exactMatch);
      return exactMatch;
    }

    // Try case-insensitive match
    const { data: ilikeResults, error: ilikeError } = await supabase
      .from('businesses')
      .select('*')
      .ilike('name', normalizedName)
      .limit(1);

    if (ilikeResults && ilikeResults.length > 0) {
      setCache(cacheKey, ilikeResults[0]);
      return ilikeResults[0];
    }

    // Nombres guardados con espacios al principio o al final (ISEIM, ISEIH...):
    // el enlace va recortado y no casa con eq/ilike. Se acepta solo si, recortado
    // y sin distinguir mayusculas, es EXACTAMENTE el mismo nombre (no es una
    // coincidencia parcial).
    const patron = normalizedName.replace(/[%_\\]/g, '\\$&');
    const { data: conEspacios } = await supabase
      .from('businesses')
      .select('*')
      .ilike('name', `%${patron}%`)
      .limit(5);
    const mismoNombre = (conEspacios || []).find(
      (b: any) => (b.name || '').normalize('NFC').trim().toLowerCase() === normalizedName.toLowerCase()
    );
    if (mismoNombre) {
      setCache(cacheKey, mismoNombre);
      return mismoNombre;
    }

    // Aqui habia una busqueda por coincidencia parcial (ilike '%x%'). Hacia que
    // cualquier URL inexistente abriera otra empresa (/es/empresa/test ->
    // "Adm Test Negocio Asignado": soft-404 indexable), que el registro dijera
    // "ya existe" con cualquier nombre corto y que una URL truncada reclamara la
    // empresa equivocada. Solo queda la coincidencia exacta y, abajo, el caso
    // legado de nombres con separador.

    // Try partial match with first part of name (for names with separators)
    const firstPart = normalizedName.split(/[|,]/)[0].trim();
    if (firstPart && firstPart.length > 3 && firstPart !== normalizedName) {
      const escapedFirstPart = firstPart.replace(/[%_\\]/g, '\\$&');
      const { data: firstPartResults } = await supabase
        .from('businesses')
        .select('*')
        .ilike('name', `${escapedFirstPart}%`)
        .limit(3);

      if (firstPartResults && firstPartResults.length > 0) {
        setCache(cacheKey, firstPartResults[0]);
        return firstPartResults[0];
      }
    }

    setCache(cacheKey, null);
    return null;
  } catch (error) {
    console.error('Error in getBusinessByName:', error);
    return null;
  }
};

/**
 * ¿Hay ya una empresa con este nombre? Misma comparacion que el aviso de la
 * pantalla: sin mayusculas, sin tildes y con los espacios colapsados («Academía
 * Local» y «academia  local» son «Academia Local»). En produccion `name` es
 * UNIQUE pero sensible a todo eso, asi que el servidor deja pasar variantes que
 * al usuario le parecen la misma empresa. `excludeId` = la propia empresa (al
 * renombrarla). Sin cache: es una comprobacion previa a enviar.
 *
 * Si la consulta falla devuelve false: no bloquea el alta por un fallo de red
 * (el servidor tiene la ultima palabra y su error tambien se traduce).
 */
export const businessNameExists = async (name: string, excludeId?: string | null): Promise<boolean> => {
  const key = normalizeBusinessNameKey(name);
  if (!key) return false;
  try {
    let query = supabase
      .from('businesses')
      .select('id, name')
      .ilike('name', businessNameCandidatePattern(name))
      .limit(200);
    if (excludeId) query = query.neq('id', excludeId);
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).some((b: any) => normalizeBusinessNameKey(b.name) === key);
  } catch (error) {
    console.warn('businessNameExists: no se pudo comprobar el nombre:', error);
    return false;
  }
};

/**
 * Empresa del panel, buscada SOLO entre las del usuario (por nombre exacto sin
 * distinguir mayusculas, o por slug). El panel va por nombre en la URL y con
 * dos empresas del mismo nombre la busqueda global devolvia la de otro dueno:
 * el segundo dueno veia "Negocio no encontrado" en su propio panel.
 */
export const getOwnedBusinessByIdentifier = async (userId: string, identifier: string) => {
  const name = identifier.replace(/_/g, ' ').trim();
  const { data, error } = await supabase
    .from('businesses')
    .select('*')
    .eq('owner_id', userId);
  if (error) {
    console.error('Error en getOwnedBusinessByIdentifier:', error);
    return null;
  }
  const lowerName = name.toLowerCase();
  const lowerId = identifier.toLowerCase();
  // Primero el slug (la URL actual del panel); el nombre solo para los enlaces
  // viejos con tildes y mayusculas, que el panel redirige al slug.
  const encontrada = (data || []).find(b => (b.slug || '').toLowerCase() === lowerId)
    || (data || []).find(b => slugify(b.name || '') === lowerId)
    || (data || []).find(b => (b.name || '').trim().toLowerCase() === lowerName);
  if (encontrada || !data?.length) return encontrada || null;

  // Slug anterior de una de sus empresas (el admin lo cambio con redireccion):
  // el marcador del dueno sigue funcionando y el panel lo lleva al slug nuevo.
  const { data: redir } = await supabase
    .from('url_redirects')
    .select('business_id')
    .eq('old_slug', lowerId)
    .in('business_id', data.map(b => b.id))
    .limit(1)
    .maybeSingle();
  return redir ? data.find(b => b.id === redir.business_id) || null : null;
};

export const getBusinessById = async (id: string) => {
  // Check cache first
  const cacheKey = `business_id_${id}`;
  const cached = getCached<any>(cacheKey);
  if (cached !== null) return cached;

  // Use select('*') to avoid errors from non-existent columns
  const { data, error } = await supabase
    .from('businesses')
    .select('*')
    .eq('id', id)
    .single();
  if (error) throw error;

  setCache(cacheKey, data);
  return data;
};

export const getBusinessesForOwner = async (userId: string) => {
  const { data, error } = await supabase
    .from('businesses')
    .select('*')
    .eq('owner_id', userId);
  if (error) throw error;
  return data || [];
};

export const getBusinessListItemById = async (id: string) => {
  const { data, error } = await supabase
    .from('businesses')
    .select('id, name, category, country, logo_url, logo_tone')
    .eq('id', id)
    .single();
  if (error) throw error;
  return data;
};

// PostgREST corta cada respuesta en 1000 filas (max_rows) sin dar error: con
// 1.023 empresas, una lectura «completa» dejaba fuera las ultimas por orden
// alfabetico (Vitta Clara no salia en el buscador). Se pagina con range();
// `construir` debe devolver un builder NUEVO por pagina y con orden estable.
export const fetchAllPages = async <T = any>(construir: () => any, tamPagina = 1000): Promise<T[]> => {
  const filas: T[] = [];
  for (let desde = 0; ; desde += tamPagina) {
    const { data, error } = await construir().range(desde, desde + tamPagina - 1);
    if (error) throw error;
    if (!data?.length) break;
    filas.push(...data);
    if (data.length < tamPagina) break;
  }
  return filas;
};

// Autocompletado de empresas: la busqueda (sin acentos, por nombre y descripcion)
// la hace la RPC del directorio en el servidor, no sobre las primeras 200 filas.
export const searchBusinessList = async (searchTerm: string) => {
  return directoryPage({ searchTerm, sortOrder: 'relevance' }, 10, 0);
};

export const getBusinessIdAndNameList = async (searchTerm: string = '') => {
  return directoryPage({ searchTerm, sortOrder: searchTerm ? 'relevance' : 'alphabetical' }, 50, 0);
};

export const getBusinessesWithLocations = async (country?: string) => {
  return fetchAllPages(() => {
    let query = supabase
      .from('businesses')
      .select('id, name, slug, category, country, latitude, longitude, sedes, logo_url, logo_tone')
      .not('latitude', 'is', null)
      .not('longitude', 'is', null);

    if (country) {
      query = query.eq('country', country);
    }

    return query.order('id');
  });
};

export const updateBusinessProfile = async (businessId: string, updates: any) => {
  const { data, error } = await supabase
    .from('businesses')
    .update(updates)
    .eq('id', businessId)
    .select()
    .single();
  if (error) throw error;
  // Clear business cache after update
  clearCache(`business_id_${businessId}`);
  clearCache('business_name_');
  return data;
};

export const userCreateBusiness = async (businessData: any) => {
  // Generar slug automáticamente si no viene en los datos y hay nombre
  if (!businessData.slug && businessData.name) {
    businessData.slug = await generateUniqueSlug(businessData.name);
  }

  const { data, error } = await supabase
    .from('businesses')
    .insert([businessData])
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const getAllPublicBusinessesForDirectory = async () => {
  try {
    // Use the optimized RPC function to get businesses with review stats
    const { data: businesses, error } = await supabase
      .rpc('get_businesses_with_review_stats');

    if (error) {
      console.error('Error calling RPC function:', error);
      throw error;
    }

    if (!businesses || businesses.length === 0) {
      console.log('No businesses found');
      return [];
    }

    // Convert numeric types to numbers and add average_rating for compatibility
    const enrichedBusinesses = businesses.map(b => ({
      ...b,
      avg_rating: Number(b.avg_rating) || 0,
      average_rating: Number(b.avg_rating) || 0,
      review_count: Number(b.review_count) || 0
    }));

    console.log(`✅ Loaded ${enrichedBusinesses.length} businesses`);
    console.log(`✅ With reviews: ${enrichedBusinesses.filter(b => b.review_count > 0).length}`);
    // console.log(`✅ Businesses marked for monthly scrape: ${enrichedBusinesses.filter(b => b.is_selected_for_monthly_scrape).length}`);

    // Log first 5 businesses to check ordering
    console.log('📋 First 5 businesses:', enrichedBusinesses.slice(0, 5).map(b => ({
      name: b.name,
      // is_monthly: b.is_selected_for_monthly_scrape, // DEPRECATED
      reviews: b.review_count
    })));

    return enrichedBusinesses;
  } catch (error) {
    console.error('Error in getAllPublicBusinessesForDirectory:', error);
    throw error;
  }
};

// Ids de empresas de OTRO pais con alguna sede en `country`. Las del propio
// pais ya entran por la columna `country`; estas suelen ser pocas y se pasan
// por id (el contains de jsonb no se puede meter dentro de un or()).
const idsConSedeEnPais = async (country: string): Promise<string[]> => {
  const { data, error } = await supabase
    .from('businesses')
    .select('id')
    .neq('country', country)
    .contains('sedes', JSON.stringify([{ country_code: country }]));
  if (error) {
    console.error('Error buscando sedes en', country, error);
    return [];
  }
  return (data || []).map((b: any) => b.id);
};

type DirectoryFilters = {
  searchTerm?: string;
  category?: string;
  countries?: string[];
  // Pais del directorio (el de la cabecera/URL). Sin el, «Todos los paises».
  // Con el, serviceType se interpreta respecto a ese pais (ver la cabecera de
  // la migracion 20260924260000_directory_relevance_order.sql).
  country?: string;
  minRating?: number;
  maxRating?: number;
  serviceType?: 'all' | 'local' | 'international';
  sortOrder?: 'relevance' | 'alphabetical' | 'rating' | 'reviews';
  // Solo ordenan (orden «relevance»), no filtran nada:
  // - homeCountry: pais de busqueda del usuario. Con «Todos los paises» sus
  //   empresas van primero (con un pais, ese pais ya es el primer grupo).
  // - languageCountries: paises que hablan el idioma de la interfaz
  //   (utils/languageAffinity). Van detras de las del pais del usuario y
  //   delante del resto.
  homeCountry?: string;
  languageCountries?: string[];
};

/**
 * Una pagina del directorio, filtrada y ordenada en Postgres por
 * public.directory_businesses (migracion 20260924260000). Devuelve cada
 * empresa con review_count / avg_rating (reseñas aprobadas ya publicadas, como
 * review_stats_batch) y total_count, el total de la consulta sin paginar.
 *
 * Orden «relevance» (el de por defecto), resumen de lo que documenta la
 * migracion:
 *   1. grupo de afinidad: pais del usuario (o con sede en el) -> paises de su
 *      idioma -> resto. Una empresa alemana sale al final para un usuario en
 *      español;
 *   2. dentro del grupo, las que tienen reseñas antes que las que no;
 *   3. puntuacion 0-100 = 50·calidad (media bayesiana: (3,5·10 + Σ estrellas)
 *      / (10 + n), para que 1 reseña de 5* no gane a 200 de 4,6*) + 25·volumen
 *      (ln(1+n)/ln(501), satura en 500) + 10·actividad (exp(-dias desde la
 *      ultima reseña / 90)) + 5 reclamada + 5 plan de pago vigente + 2,5 logo
 *      + 2,5 descripcion de 80+ caracteres;
 *   4. desempate por id: orden total, la paginacion no repite ni salta.
 * Con busqueda, antes que todo eso: empieza por el termino > lo contiene en
 * el nombre > solo en la descripcion (como antes).
 *
 * p_limit tiene tope 100 en el servidor.
 */
const directoryPage = async (filters: DirectoryFilters | undefined, limit: number, offset: number): Promise<any[]> => {
  const minRating = filters?.minRating;
  const maxRating = filters?.maxRating;
  // Como antes: el rango de valoracion solo filtra si no es el completo (1-5).
  const hasRatingFilter = (minRating !== undefined && minRating > 1) ||
                          (maxRating !== undefined && maxRating < 5);
  const { data, error } = await supabase.rpc('directory_businesses', {
    p_country: filters?.country || null,
    p_service_type: filters?.serviceType || 'all',
    p_category: filters?.category || null,
    p_countries: filters?.countries?.length ? filters.countries : null,
    p_search: filters?.searchTerm?.trim() || null,
    p_min_rating: hasRatingFilter ? (minRating ?? 0) : null,
    p_max_rating: hasRatingFilter ? (maxRating ?? 5) : null,
    p_sort: filters?.sortOrder || 'relevance',
    p_home_country: filters?.homeCountry || null,
    p_language_countries: filters?.languageCountries?.length ? filters.languageCountries : null,
    p_limit: limit,
    p_offset: offset,
  });
  if (error) throw error;
  return data || [];
};

// Paginated version for directory: el servidor filtra, ordena y pagina.
export const getBusinessesForDirectoryPaginated = async (
  page: number = 1,
  pageSize: number = 10,
  filters?: DirectoryFilters
): Promise<{ businesses: any[]; totalCount: number; hasMore: boolean }> => {
  try {
    const offset = (page - 1) * pageSize;
    const rows = await directoryPage(filters, pageSize, offset);

    const businesses = rows.map(({ total_count: _total, ...b }: any) => {
      const avgRating = Number(b.avg_rating) || 0;
      return {
        ...b,
        avg_rating: avgRating,
        average_rating: avgRating,
        review_count: Number(b.review_count) || 0,
      };
    });

    // Sin filas no llega total_count: o no hay resultados (pagina 1) o la
    // pagina ya no existe porque el total ha bajado; en ese caso se pide.
    const totalCount = rows.length
      ? Number(rows[0].total_count) || 0
      : (offset > 0 ? await getTotalBusinessCount(filters) : 0);
    const hasMore = offset + businesses.length < totalCount;

    return { businesses, totalCount, hasMore };
  } catch (error) {
    console.error('Error in getBusinessesForDirectoryPaginated:', error);
    throw error;
  }
};

// Total del directorio con los mismos filtros (la misma consulta que el
// listado: el contador siempre coincide con lo que se puede paginar).
export const getTotalBusinessCount = async (
  filters?: Omit<DirectoryFilters, 'sortOrder' | 'homeCountry' | 'languageCountries'>
): Promise<number> => {
  try {
    const rows = await directoryPage(filters, 1, 0);
    return rows.length ? Number(rows[0].total_count) || 0 : 0;
  } catch (error) {
    console.error('Error in getTotalBusinessCount:', error);
    return 0;
  }
};

// New function: Get businesses paginated with their reviews (for ExplorePage)
/**
 * Traduce el filtro de fecha de Explorar a un rango { from, to } en ISO.
 *
 * La UI manda '30d' | '6m' | '12m' | 'custom', pero cada funcion del servicio
 * esperaba un vocabulario distinto ('month'/'year' en una, 'last_month'/
 * 'last_year' en otras). Ninguno coincidia con la UI: la fecha de corte se
 * quedaba en "ahora" y cualquier opcion de fecha devolvia 0 resenas.
 * Se aceptan todos los alias para no romper a quien use los antiguos.
 */
export const resolveReviewDateRange = (
  dateFilter?: { type: string; startDate?: string; endDate?: string }
): { from?: string; to?: string } => {
  if (!dateFilter || dateFilter.type === 'all') return {};
  const now = new Date();
  const monthsAgo = (n: number) => {
    const d = new Date(now);
    d.setMonth(d.getMonth() - n);
    return d.toISOString();
  };
  switch (dateFilter.type) {
    case 'today':
      return { from: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString() };
    case 'week':
      return { from: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString() };
    case '30d':
      // «Últimos 30 días» son 30 días, no un mes natural (31 en agosto).
      return { from: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString() };
    case 'month':
    case 'last_month':
      return { from: monthsAgo(1) };
    case 'last_3_months':
      return { from: monthsAgo(3) };
    case '6m':
      return { from: monthsAgo(6) };
    case '12m':
    case 'year':
    case 'last_year':
      return { from: monthsAgo(12) };
    case 'custom':
      return {
        from: dateFilter.startDate ? new Date(dateFilter.startDate).toISOString() : undefined,
        to: dateFilter.endDate ? `${dateFilter.endDate}T23:59:59` : undefined,
      };
    default:
      return {};
  }
};

export const getBusinessesWithReviewsPaginated = async (
  filters: {
    category?: string;
    country?: string;
    searchTerm?: string;
    businessIds?: string[]; // For location-based filtering
    // Review filters
    minRating?: number;
    // Explorar manda el rango del deslizador; antes solo se leia minRating y
    // el filtro de valoracion del mapa no hacia nada.
    rating?: { min?: number; max?: number };
    dateFilter?: { type: string; startDate?: string; endDate?: string };
    verifiedFilter?: 'all' | 'verified' | 'unverified';
    formatFilter?: string[]; // 'text', 'images', 'audio', 'with_response'
    sortOrder?: string;
  } = {},
  page: number = 1,
  pageSize: number = 10,
  excludeIds: string[] = []
) => {
  try {
    // Helper function for accent-insensitive search
    const removeAccents = (text: string): string => {
      return text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
    };

    // Build business query - only select columns that exist in the table
    // review_count, avg_rating, and offers_international_services don't exist as columns
    const buildBusinessQuery = () => {
      let q = supabase
        .from('businesses')
        .select('id, name, slug, country, logo_url, logo_tone, category, sedes, description');

      // NOTE: searchTerm filter will be applied client-side for accent-insensitive search
      // We don't apply .ilike() here

      // Apply category filter
      if (filters.category) {
        q = q.ilike('category', `${filters.category}%`);
      }

      // Apply businessIds filter (for location-based)
      if (filters.businessIds && filters.businessIds.length > 0) {
        q = q.in('id', filters.businessIds);
      }

      // Exclude already loaded businesses
      if (excludeIds.length > 0) {
        q = q.not('id', 'in', `(${excludeIds.join(',')})`);
      }

      return q.order('id');
    };

    // Get all matching businesses first (paginado: la API corta en 1000 filas)
    let allBusinesses: any[] | null = null;
    let businessError: any = null;
    try {
      allBusinesses = await fetchAllPages(buildBusinessQuery);
    } catch (e) {
      businessError = e;
    }

    if (businessError) {
      console.error('Error fetching businesses:', businessError);
      throw businessError;
    }

    if (!allBusinesses || allBusinesses.length === 0) {
      return { businesses: [], hasMore: false };
    }

    // Apply client-side accent-insensitive search filter
    let filteredBusinesses = allBusinesses;
    if (filters.searchTerm) {
      const normalizedSearch = removeAccents(filters.searchTerm);
      filteredBusinesses = allBusinesses.filter(b => {
        const normalizedName = removeAccents(b.name || '');
        const normalizedCategory = removeAccents(b.category || '');
        const normalizedDescription = removeAccents(b.description || '');
        return normalizedName.includes(normalizedSearch) ||
               normalizedCategory.includes(normalizedSearch) ||
               normalizedDescription.includes(normalizedSearch);
      });
    }

    // Filter by country (including sedes) if specified
    if (filters.country) {
      filteredBusinesses = filteredBusinesses.filter(business => {
        // Check if main country matches
        if (business.country === filters.country) {
          return true;
        }
        // Check if any sede has this country_code
        const sedes = business.sedes as any[] || [];
        return sedes.some(sede => sede.country_code === filters.country);
      });
    }

    // Sort by name for consistent ordering (no shuffle - pagination needs consistent order)
    filteredBusinesses.sort((a, b) => a.name.localeCompare(b.name));

    // Simple pagination: just take pageSize items
    // excludeIds is already used above to filter out loaded businesses
    const paginatedBusinesses = filteredBusinesses.slice(0, pageSize);
    const hasMore = filteredBusinesses.length > pageSize;

    if (paginatedBusinesses.length === 0) {
      return { businesses: [], hasMore: false };
    }

    // Reviews shown per card (3) plus the business's real totals.
    //
    // This used to pull EVERY approved review of every business on the page in
    // one go and count them in JS. PostgREST truncates that at 1000 rows, and
    // the quota is shared: a business with thousands of reviews (ISEIE has
    // 2246) swallowed it and the rest of the page came back with counts and
    // averages that were simply wrong. Now each card asks only for the three
    // reviews it renders, and the totals are aggregated in Postgres.
    const businessIds = paginatedBusinesses.map(b => b.id);

    const applyReviewFilters = (q: any) => {
      const minimo = filters.rating?.min ?? filters.minRating;
      if (minimo && minimo > 1) q = q.gte('rating', minimo);
      if (filters.rating?.max && filters.rating.max < 5) q = q.lte('rating', filters.rating.max);

      const { from: dateFrom, to: dateTo } = resolveReviewDateRange(filters.dateFilter);
      if (dateFrom) q = q.gte('created_at', dateFrom);
      if (dateTo) q = q.lte('created_at', dateTo);

      if (filters.sortOrder === 'oldest') {
        q = q.order('created_at', { ascending: true });
      } else if (filters.sortOrder === 'most_helpful') {
        q = q.order('helpful_votes', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false });
      } else if (filters.sortOrder === 'highest') {
        q = q.order('rating', { ascending: false });
      } else if (filters.sortOrder === 'lowest') {
        q = q.order('rating', { ascending: true });
      } else {
        q = q.order('created_at', { ascending: false });
      }

      return q;
    };

    const reviewsByBusiness = new Map<string, any[]>();
    await Promise.all(paginatedBusinesses.map(async (b) => {
      const { data, error } = await applyReviewFilters(
        supabase
          .from('reviews')
          .select('*')
          .eq('business_id', b.id)
          .eq('status', 'approved')
          .lte('created_at', new Date().toISOString())
      ).limit(3);

      if (error) {
        console.error('Error fetching reviews for business', b.id, error);
        return;
      }
      reviewsByBusiness.set(b.id, await attachProfiles(data || [], 'id, name, username, avatar_url'));
    }));

    // Same totals the business page shows, aggregated in Postgres.
    // Se trocea y se reintenta por biseccion igual que en loadStats: si esta
    // llamada falla entera, la pagina entera muestra 0 reseñas y 0.0 de nota,
    // que es peor mentira que tardar un poco mas.
    const statsByBusiness = new Map<string, { count: number; avg: number }>();

    const cargarStats = async (ids: string[]): Promise<void> => {
      if (ids.length === 0) return;
      const { data: statsRows, error: statsError } = await supabase
        .rpc('review_stats_batch', { p_business_ids: ids, p_include_scheduled: false });

      if (statsError) {
        if (ids.length > 10) {
          const mitad = Math.ceil(ids.length / 2);
          await cargarStats(ids.slice(0, mitad));
          await cargarStats(ids.slice(mitad));
          return;
        }
        console.error('Error fetching review stats:', statsError);
        return;
      }

      (statsRows || []).forEach((row: any) => {
        statsByBusiness.set(row.business_id, {
          count: Number(row.total_reviews) || 0,
          avg: Number(row.average_rating) || 0
        });
      });
    };

    // 100 ids por llamada, el mismo tamaño que ya estaba medido en loadStats.
    const STATS_CHUNK = 100;
    for (let i = 0; i < businessIds.length; i += STATS_CHUNK) {
      await cargarStats(businessIds.slice(i, i + STATS_CHUNK));
    }

    const businessesWithReviews = paginatedBusinesses.map(business => {
      const st = statsByBusiness.get(business.id);

      return {
        business: {
          ...business,
          review_count: st?.count || 0,
          avg_rating: st?.avg || 0
        },
        reviews: reviewsByBusiness.get(business.id) || []
      };
    });

    return { businesses: businessesWithReviews, hasMore };
  } catch (error) {
    console.error('Error in getBusinessesWithReviewsPaginated:', error);
    throw error;
  }
};

// Lightweight function: Get businesses with stats only (no full reviews) - for HomePage slider
export const getBusinessesWithStatsOnly = async (
  country?: string,
  limit: number = 10
) => {
  try {
    // Step 1: Get LIMITED businesses (max 50 to avoid query issues)
    // We'll shuffle them first on the server side with random order
    let businessQuery = supabase
      .from('businesses')
      .select('id, name, slug, country, logo_url, logo_tone, category, sedes')
      .limit(50); // Limit to prevent too many IDs in .in() clause

    if (country) {
      businessQuery = businessQuery.eq('country', country);
    }

    const { data: businesses, error: businessError } = await businessQuery;

    if (businessError) {
      console.error('Error fetching businesses:', businessError);
      throw businessError;
    }

    if (!businesses || businesses.length === 0) {
      return [];
    }

    // Step 2: Shuffle businesses FIRST, then take only what we need for review query
    const shuffleArray = <T>(arr: T[]): T[] => {
      const shuffled = [...arr];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      return shuffled;
    };

    const shuffledBusinesses = shuffleArray(businesses);
    // Take more than limit to have backup options if some don't have reviews
    const businessesToQuery = shuffledBusinesses.slice(0, Math.min(30, shuffledBusinesses.length));

    // Step 3: Get review stats ONLY for limited businesses
    const businessIds = businessesToQuery.map(b => b.id);
    // Agregado en Postgres. Pedir las filas de 30 empresas con .in() repartia
    // el tope de 1.000 de PostgREST entre todas ellas, asi que falseaba a la
    // vez el conteo y la media de varias empresas del listado.
    const { data: reviews, error: reviewsError } = await supabase
      .rpc('review_stats_batch', { p_business_ids: businessIds, p_include_scheduled: false });

    if (reviewsError) {
      console.error('Error fetching review stats:', reviewsError);
      // Return businesses without stats
      return businessesToQuery.slice(0, limit).map(b => ({
        ...b,
        review_count: 0,
        avg_rating: 0
      }));
    }

    // Step 4: Index stats per business
    const statsByBusiness = new Map<string, { count: number; avg: number }>(
      (reviews || []).map((r: any) => [
        r.business_id,
        { count: Number(r.total_reviews ?? 0), avg: Number(r.average_rating ?? 0) },
      ])
    );

    // Step 5: Enrich businesses with calculated stats
    const enrichedBusinesses = businessesToQuery.map(business => {
      const stats = statsByBusiness.get(business.id);

      return {
        ...business,
        review_count: stats?.count ?? 0,
        avg_rating: Math.round((stats?.avg ?? 0) * 10) / 10
      };
    });

    // Step 6: Prioritize businesses WITH reviews, then fill with others
    const withReviews = enrichedBusinesses.filter(b => b.review_count > 0);
    const withoutReviews = enrichedBusinesses.filter(b => b.review_count === 0);

    // Already shuffled, just combine with priority
    const result = [...withReviews, ...withoutReviews].slice(0, limit);

    console.log('📊 BusinessesWithStats:', {
      total: result.length,
      withReviews: withReviews.length,
      sample: result.slice(0, 3).map(b => ({ name: b.name, rating: b.avg_rating, count: b.review_count }))
    });

    return result;
  } catch (error) {
    console.error('Error in getBusinessesWithStatsOnly:', error);
    return [];
  }
};

// Get featured businesses (is_featured=true) with calculated stats from reviews
export const getFeaturedBusinessesWithStats = async (
  country?: string,
  limit: number = 10
) => {
  try {
    // Step 1: Get featured businesses (limited to avoid timeout)
    let businessQuery = supabase
      .from('businesses')
      .select('id, name, slug, country, logo_url, logo_tone, category, sedes, is_featured, featured_order')
      .eq('is_featured', true)
      .limit(30); // Limit to avoid timeout

    if (country) {
      businessQuery = businessQuery.eq('country', country);
    }

    const { data: featuredBusinesses, error: featuredError } = await businessQuery;

    if (featuredError) {
      console.error('Error fetching featured businesses:', featuredError);
    }

    // Shuffle featured businesses
    // Primero en el orden que fijo el admin en /admin/destacados; los que no
    // tienen orden van detras, barajados como antes.
    const conOrden = (featuredBusinesses || []).filter((b: any) => b.featured_order != null)
      .sort((a: any, b: any) => a.featured_order - b.featured_order);
    const sinOrden = (featuredBusinesses || []).filter((b: any) => b.featured_order == null)
      .sort(() => Math.random() - 0.5);
    const shuffledFeatured = [...conOrden, ...sinOrden];

    // If we have enough featured businesses, return them
    if (shuffledFeatured.length >= limit) {
      return await enrichBusinessesWithStats(shuffledFeatured.slice(0, limit));
    }

    // Step 2: If not enough featured, fill with random businesses
    const featuredIds = shuffledFeatured.map(b => b.id);
    const remaining = limit - shuffledFeatured.length;

    let randomQuery = supabase
      .from('businesses')
      .select('id, name, slug, country, logo_url, logo_tone, category, sedes, is_featured');

    if (country) {
      randomQuery = randomQuery.eq('country', country);
    }

    // Exclude already fetched featured businesses and limit to avoid timeout
    if (featuredIds.length > 0) {
      randomQuery = randomQuery.not('id', 'in', `(${featuredIds.join(',')})`);
    }
    randomQuery = randomQuery.limit(50); // Limit to avoid timeout

    const { data: randomBusinesses, error: randomError } = await randomQuery;

    if (randomError) {
      console.error('Error fetching random businesses:', randomError);
      // Return what we have
      if (shuffledFeatured.length > 0) {
        return await enrichBusinessesWithStats(shuffledFeatured);
      }
      return [];
    }

    // Shuffle random businesses and take what we need
    const shuffledRandom = (randomBusinesses || []).sort(() => Math.random() - 0.5).slice(0, remaining);

    // Combine featured + random
    const combined = [...shuffledFeatured, ...shuffledRandom];

    if (combined.length === 0) {
      return [];
    }

    return await enrichBusinessesWithStats(combined);
  } catch (error) {
    console.error('Error in getFeaturedBusinessesWithStats:', error);
    return [];
  }
};

// Helper function to enrich businesses with stats from reviews
// Uses individual queries per business to match BusinessPage logic exactly
const enrichBusinessesWithStats = async (businesses: any[]) => {
  if (!businesses || businesses.length === 0) return [];

  // Get stats for each business individually (matches BusinessPage logic)
  const enrichedBusinesses = await Promise.all(
    businesses.map(async (business) => {
      try {
        // Use the EXACT same function as BusinessPage
        const distribution = await getReviewRatingDistribution(business.id);

        // Calculate total and average exactly like BusinessPage does
        const totalReviews = Object.values(distribution).reduce((sum: number, count) => sum + (count as number), 0);
        let avgRating = 0;

        if (totalReviews > 0) {
          const ratingSum = Object.entries(distribution).reduce((acc, [rating, count]) => {
            return acc + (parseInt(rating, 10) * (count as number));
          }, 0);
          avgRating = ratingSum / totalReviews;
        }

        return {
          ...business,
          review_count: totalReviews,
          avg_rating: Math.round(avgRating * 10) / 10
        };
      } catch (error) {
        console.error(`Error fetching stats for ${business.name}:`, error);
        return {
          ...business,
          review_count: 0,
          avg_rating: 0
        };
      }
    })
  );

  return enrichedBusinesses;
};

// Routes through the SECURITY DEFINER RPC so the role/plan triggers don't reject the
// call. The userId arg is kept for backward-compatibility with existing callers, but
// the RPC ignores it and uses auth.uid() server-side.
export const finishBusinessSignup = async (_userId: string, businessData: any) => {
  const { data: businessId, error } = await supabase.rpc('upgrade_user_to_business_owner', {
    p_business_name: businessData.name,
    p_category: businessData.category || 'Sectores Emergentes y Otros',
    p_plan: 'free', // ignored server-side; paid plans flow through Stripe webhook
    p_country: businessData.country,
    p_description: businessData.description ?? null,
    p_logo_url: businessData.logo_url ?? null,
    p_google_maps_url: businessData.google_maps_url ?? null,
    p_latitude: businessData.latitude ?? null,
    p_longitude: businessData.longitude ?? null,
  });
  if (error) throw error;
  // La función del alta no recibe teléfono ni web. Si esto falla, la empresa ya está creada: se completan en el perfil.
  const extra = Object.fromEntries(Object.entries({ contact_phone: businessData.contact_phone, website_url: businessData.website_url }).filter(([, v]) => v));
  if (businessId && Object.keys(extra).length > 0) {
    try {
      await updateBusinessProfile(businessId as string, extra);
    } catch (err) {
      console.error('[finishBusinessSignup] no se guardaron el teléfono y la web:', err);
    }
  }
  return { id: businessId };
};

export const checkGoogleMapsUrlIsTaken = async (googleMapsUrl: string) => {
  const { data, error } = await supabase
    .from('businesses')
    .select('id')
    .eq('google_maps_url', googleMapsUrl)
    .maybeSingle();
  if (error) throw error;
  return data !== null;
};

export const checkGoogleMapsUrlExists = async (googleMapsUrl: string) => {
  return checkGoogleMapsUrlIsTaken(googleMapsUrl);
};

// ==================== REVIEW FUNCTIONS ====================

// Bucket de fotos y audios de resena. Las politicas de storage exigen que el
// primer tramo de la ruta sea el id del usuario que sube.
const BUCKET_MEDIA_RESENA = 'review_media';

/**
 * Resenas que el usuario escribio de verdad (las de «Mis resenas», las que
 * puede editar o borrar). Filtro de PostgREST para añadir con
 * `.or(FILTRO_FUENTE_PROPIA).is('original_author_name', null)`.
 *
 * El user_id solo no basta: las importadas (Google, Trustindex, scraping, y
 * las cargadas en nombre de otra persona) guardan el user_id del admin que las
 * importo -en produccion, 41.863 de Google-. Sin esto el admin veia en su
 * perfil hasta 1000 resenas de Google con Editar/Eliminar.
 *
 * 'manual' son resenas escritas en la web antes de que el guard forzara
 * source='opynio' (migracion 20260923120000); siguen siendo del autor. Mismo
 * criterio que optimizedQueries y review_source_counts. En la tarjeta,
 * ReviewCard aplica la misma regla (isAuthoredBy).
 */
const FILTRO_FUENTE_PROPIA = 'source.is.null,source.in.(opynio,manual)';

const extensionDe = (fichero: File | Blob, porDefecto: string) => {
  const nombre = (fichero as File).name || '';
  const ext = nombre.includes('.') ? nombre.split('.').pop() : '';
  return (ext || porDefecto).toLowerCase().replace(/[^a-z0-9]/g, '');
};

// Devuelve tambien la ruta en el bucket: createReview la necesita para borrar
// lo subido si la resena no llega a crearse.
const subirMediaDeResena = async (userId: string, fichero: File | Blob, porDefecto: string) => {
  const ruta = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extensionDe(fichero, porDefecto)}`;
  const { error } = await supabase.storage
    .from(BUCKET_MEDIA_RESENA)
    .upload(ruta, fichero, { cacheControl: '31536000', upsert: false });
  if (error) throw error;
  return { ruta, url: supabase.storage.from(BUCKET_MEDIA_RESENA).getPublicUrl(ruta).data.publicUrl };
};

/**
 * Crea una resena y, si vienen, sube sus fotos y su audio.
 *
 * El segundo argumento se pasaba desde el formulario desde siempre, pero esta
 * funcion solo aceptaba el primero: los ficheros se descartaban en silencio y
 * la resena quedaba etiquetada como «imágenes» sin ninguna imagen. En la base
 * de produccion habia 39 resenas asi y ni una sola con imagen real.
 *
 * Orden y limpieza (los ficheros son publicos y se cachean un año):
 *  1. ANTES de subir nada se comprueba si el usuario ya reseño esta empresa
 *     (userHasReviewedBusiness): si es asi, ALREADY_REVIEWED sin tocar el
 *     bucket. Si la comprobacion falla, se sigue: el indice unico lo para en
 *     el INSERT.
 *  2. AUDIO: si falla, la resena NO se crea (AUDIO_UPLOAD_FAILED). Una resena
 *     de audio no tiene texto: publicarla sin el audio dejaba una resena vacia
 *     (titulo y estrellas) sin que el autor se enterase. Va antes que las fotos
 *     para no subir fotos que luego no se usan.
 *  3. FOTOS: cada una por su lado (Promise.allSettled). Se conservan las que
 *     suben: son independientes, y perderlas todas porque falle una castigaba
 *     al autor por un fallo parcial. Si no sube ninguna, la resena se publica
 *     sin la etiqueta «imágenes» (no debe prometer lo que no tiene). El numero
 *     de fotos que no subieron vuelve en `failedImageUploads` para que el
 *     formulario pueda avisar.
 *  4. Si el INSERT falla (ALREADY_REVIEWED, OWN_BUSINESS_REVIEW, RLS, red...)
 *     se borra del bucket todo lo subido en esta llamada. Con un error sin
 *     codigo (la respuesta se perdio por la red) se comprueba antes que la
 *     resena no llegara a crearse, para no dejarla sin sus fotos.
 */
export const createReview = async (
  reviewData: any,
  media?: { audioBlob?: Blob; imageFiles?: File[] }
) => {
  const insert: any = { ...reviewData };
  const userId = insert.user_id;
  const sinEtiqueta = (etiqueta: string) => {
    if (Array.isArray(insert.tags)) {
      insert.tags = insert.tags.filter((t: string) => t !== etiqueta);
    }
  };

  if (userId && insert.business_id) {
    let yaResenada = false;
    try {
      yaResenada = await userHasReviewedBusiness(userId, insert.business_id);
    } catch (e) {
      console.warn('No se pudo comprobar si ya había reseñado la empresa:', e);
    }
    if (yaResenada) throw new Error('ALREADY_REVIEWED');
  }

  // Rutas subidas en esta llamada, para borrarlas si la resena no se crea.
  const subidas: string[] = [];
  const borrarSubidas = async () => {
    if (subidas.length === 0) return;
    const { error: storageError } = await supabase.storage.from(BUCKET_MEDIA_RESENA).remove(subidas);
    if (storageError) console.warn('No se pudo borrar la media de una reseña no creada:', storageError);
  };

  if (media?.audioBlob) {
    try {
      if (!userId) throw new Error('sin usuario');
      const { ruta, url } = await subirMediaDeResena(userId, media.audioBlob, 'webm');
      subidas.push(ruta);
      insert.audio_url = url;
    } catch (e) {
      console.error('No se pudo subir el audio de la reseña:', e);
      throw new Error('AUDIO_UPLOAD_FAILED');
    }
  }

  let fotosFallidas = 0;
  if (media?.imageFiles?.length) {
    const urls: string[] = [];
    if (!userId) {
      fotosFallidas = media.imageFiles.length;
    } else {
      const resultados = await Promise.allSettled(
        media.imageFiles.map(f => subirMediaDeResena(userId, f, 'jpg'))
      );
      resultados.forEach((r, i) => {
        if (r.status === 'fulfilled') {
          subidas.push(r.value.ruta);
          urls.push(r.value.url);
        } else {
          fotosFallidas++;
          console.error(`No se pudo subir la foto ${i + 1} de la reseña:`, r.reason);
        }
      });
    }
    if (urls.length > 0) {
      insert.image_urls = urls;
    } else {
      delete insert.image_urls;
      sinEtiqueta('imágenes');
    }
  }

  // ¿Seguro que la resena NO se ha creado? Con codigo (SQLSTATE o PGRSTxxx) el
  // servidor rechazo el INSERT. Sin codigo, pudo crearse y perderse la respuesta.
  const insertRechazado = async (err: any): Promise<boolean> => {
    if (err && typeof err.code === 'string' && err.code) return true;
    if (!userId || !insert.business_id) return false;
    try {
      return !(await userHasReviewedBusiness(userId, insert.business_id));
    } catch {
      return false;
    }
  };

  let data: any = null;
  let error: any = null;
  try {
    ({ data, error } = await supabase
      .from('reviews')
      .insert([insert])
      .select()
      .single());
  } catch (e) {
    if (await insertRechazado(e)) await borrarSubidas();
    throw e;
  }
  if (error) {
    if (await insertRechazado(error)) await borrarSubidas();
    if (error.code === '23505' && /uniq_review_per_user_business/.test(error.message || '')) {
      throw new Error('ALREADY_REVIEWED');
    }
    // Trigger trg_reviews_block_owner_self_review (migracion 20260924130000).
    if (error.code === 'OPY01' || /OWN_BUSINESS_REVIEW/.test(error.message || '')) {
      throw new Error('OWN_BUSINESS_REVIEW');
    }
    throw error;
  }
  return fotosFallidas > 0 ? { ...data, failedImageUploads: fotosFallidas } : data;
};

// El autor no edita ni borra su resena (decision 28/09/2026, migracion
// 20260929100000): solo solicita su eliminacion con un motivo, via una
// solicitud de soporte de tipo 'review_deletion' que revisa el admin.

export const userHasReviewedBusiness = async (userId: string, businessId: string): Promise<boolean> => {
  const { data, error } = await supabase
    .from('reviews')
    .select('id')
    .eq('user_id', userId)
    .eq('business_id', businessId)
    .limit(1);
  if (error) throw error;
  return (data?.length ?? 0) > 0;
};

// Get detailed business counts for banner display
export const getBusinessCountByFilters = async (
  filters: {
    searchTerm?: string;
    category?: string;
    country?: string;
  } = {}
): Promise<{
  totalGlobal: number;       // All businesses (no filters)
  totalInCountry: number;    // Businesses in country (regardless of category)
  totalInCategory: number;   // Businesses in category (regardless of country)
  matchingAll: number;       // Businesses matching all filters
}> => {
  try {
    // Get all businesses with category, country and sedes
    let allBusinesses: any[] | null = null;
    let allError: any = null;
    try {
      allBusinesses = await fetchAllPages(() => supabase
        .from('businesses')
        .select('id, country, sedes, category')
        .order('id'));
    } catch (e) {
      allError = e;
    }

    if (allError) {
      console.error('Error fetching all businesses:', allError);
      throw allError;
    }

    if (!allBusinesses || allBusinesses.length === 0) {
      return { totalGlobal: 0, totalInCountry: 0, totalInCategory: 0, matchingAll: 0 };
    }

    const totalGlobal = allBusinesses.length;

    // Helper to check if business is in country
    const isInCountry = (business: any, countryCode: string) => {
      if (business.country === countryCode) return true;
      const sedes = business.sedes as any[] || [];
      return sedes.some(sede => sede?.country_code === countryCode);
    };

    // Helper to check if business is in category
    const isInCategory = (business: any, category: string) => {
      return business.category && business.category.toLowerCase().startsWith(category.toLowerCase());
    };

    // Count by country only
    let totalInCountry = totalGlobal;
    if (filters.country) {
      totalInCountry = allBusinesses.filter(b => isInCountry(b, filters.country!)).length;
    }

    // Count by category only
    let totalInCategory = totalGlobal;
    if (filters.category) {
      totalInCategory = allBusinesses.filter(b => isInCategory(b, filters.category!)).length;
    }

    // Count matching all filters
    let matchingAll = allBusinesses;

    if (filters.searchTerm) {
      const term = filters.searchTerm.toLowerCase();
      matchingAll = matchingAll.filter(b => b.name?.toLowerCase().includes(term));
    }

    if (filters.category) {
      matchingAll = matchingAll.filter(b => isInCategory(b, filters.category!));
    }

    if (filters.country) {
      matchingAll = matchingAll.filter(b => isInCountry(b, filters.country!));
    }

    return {
      totalGlobal,
      totalInCountry,
      totalInCategory,
      matchingAll: matchingAll.length
    };
  } catch (error) {
    console.error('Error in getBusinessCountByFilters:', error);
    return { totalGlobal: 0, totalInCountry: 0, totalInCategory: 0, matchingAll: 0 };
  }
};

// Get total count of approved reviews with optional filters
// Uses count: 'exact' for efficient counting without fetching all data
export const getTotalReviewCount = async (
  filters: {
    searchTerm?: string;
    category?: string;
    country?: string;
  } = {}
): Promise<number> => {
  try {
    // If no filters, just count all approved reviews (fast query)
    if (!filters.searchTerm && !filters.category && !filters.country) {
      const { count, error } = await supabase
        .from('reviews')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'approved')
        .lte('created_at', new Date().toISOString());

      if (error) {
        console.error('Error counting reviews:', error);
        return 0;
      }
      return count || 0;
    }

    // If filters are provided, first get matching business IDs
    let businessQuery = supabase
      .from('businesses')
      .select('id, country, sedes, category');

    if (filters.searchTerm) {
      const escapedTerm = filters.searchTerm.replace(/[%_\\]/g, '\\$&');
      businessQuery = businessQuery.ilike('name', `%${escapedTerm}%`);
    }

    if (filters.category) {
      businessQuery = businessQuery.ilike('category', `${filters.category}%`);
    }

    const { data: businesses, error: bizError } = await businessQuery;

    if (bizError || !businesses || businesses.length === 0) {
      return 0;
    }

    // Filter by country (including sedes)
    let filteredBusinesses = businesses;
    if (filters.country) {
      filteredBusinesses = businesses.filter(b => {
        if (b.country === filters.country) return true;
        const sedes = b.sedes as any[] || [];
        return sedes.some(sede => sede?.country_code === filters.country);
      });
    }

    if (filteredBusinesses.length === 0) {
      return 0;
    }

    // Count reviews for these businesses
    const businessIds = filteredBusinesses.map(b => b.id);

    // For large lists, we need to count in batches
    if (businessIds.length > 100) {
      let totalCount = 0;
      const BATCH_SIZE = 100;

      for (let i = 0; i < businessIds.length; i += BATCH_SIZE) {
        const batchIds = businessIds.slice(i, i + BATCH_SIZE);
        const { count, error } = await supabase
          .from('reviews')
          .select('*', { count: 'exact', head: true })
          .eq('status', 'approved')
          .lte('created_at', new Date().toISOString())
          .in('business_id', batchIds);

        if (!error && count) {
          totalCount += count;
        }
      }
      return totalCount;
    }

    // For smaller lists, single query
    const { count, error } = await supabase
      .from('reviews')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'approved')
      .lte('created_at', new Date().toISOString())
      .in('business_id', businessIds);

    if (error) {
      console.error('Error counting filtered reviews:', error);
      return 0;
    }

    return count || 0;
  } catch (error) {
    console.error('Error in getTotalReviewCount:', error);
    return 0;
  }
};

// Helper function to get one review per business with round-robin pagination
// Creates an infinite feed where businesses repeat with different reviews
// Returns { reviews, totalCount, hasMore } for proper pagination display
const getOneReviewPerBusiness = async (
  filters: {
    searchTerm?: string;
    reviewTextSearch?: string;
    category?: string;
    rating?: { min?: number; max?: number };
    sortBy?: 'newest' | 'oldest' | 'most_helpful' | 'least_helpful';
    country?: string;
    dateFilter?: { type: string; startDate?: string; endDate?: string };
    verifiedFilter?: 'all' | 'verified' | 'unverified';
    formatFilters?: string[];
    excludeBusinessIds?: string[];
    skipCountryFilter?: boolean;
  },
  page: number,
  pageSize: number
): Promise<{ reviews: any[]; totalCount: number; hasMore: boolean; businessCount?: number }> => {
  try {
    // Step 1: Get businesses with filters (limit to avoid too many queries)
    let businessQuery = supabase
      .from('businesses')
      .select('id, name, slug, country, logo_url, logo_tone, category, sedes')
      .limit(100); // Limit businesses to avoid timeout

    if (filters.searchTerm) {
      const escapedTerm = filters.searchTerm.replace(/[%_\\]/g, '\\$&');
      businessQuery = businessQuery.ilike('name', `%${escapedTerm}%`);
    }

    if (filters.category) {
      businessQuery = businessQuery.ilike('category', `${filters.category}%`);
    }

    const { data: allBusinesses, error: businessError } = await businessQuery;

    if (businessError) {
      console.error('Error fetching businesses:', businessError);
      throw businessError;
    }

    if (!allBusinesses || allBusinesses.length === 0) {
      return { reviews: [], totalCount: 0, hasMore: false };
    }

    // Step 2: Filter by country if needed
    let filteredBusinesses = allBusinesses;
    if (filters.country && !filters.skipCountryFilter) {
      const countryFiltered = allBusinesses.filter(business => {
        if (business.country === filters.country) return true;
        const sedes = business.sedes as any[] || [];
        return sedes.some(sede => sede.country_code === filters.country);
      });
      if (countryFiltered.length > 0) {
        filteredBusinesses = countryFiltered;
      }
    }

    // Exclude already loaded businesses if specified
    if (filters.excludeBusinessIds && filters.excludeBusinessIds.length > 0) {
      filteredBusinesses = filteredBusinesses.filter(b => !filters.excludeBusinessIds!.includes(b.id));
    }

    const businessIds = filteredBusinesses.map(b => b.id);
    if (businessIds.length === 0) return { reviews: [], totalCount: 0, hasMore: false };

    // Step 3: Fetch reviews in batches to avoid timeout
    // Process businesses in chunks of 20 to avoid large IN clauses
    const BATCH_SIZE = 20;
    const allReviews: any[] = [];

    for (let i = 0; i < businessIds.length; i += BATCH_SIZE) {
      const batchIds = businessIds.slice(i, i + BATCH_SIZE);

      let reviewQuery = supabase
        .from('reviews')
        .select('id, business_id, rating, created_at, review_text, user_id, helpful_votes, not_helpful_votes, title, image_urls, audio_url, source, original_author_name')
        .eq('status', 'approved')
        .lte('created_at', new Date().toISOString())
        .in('business_id', batchIds);

      // Apply rating filter only if specified
      if (filters.rating?.min) {
        reviewQuery = reviewQuery.gte('rating', filters.rating.min);
      }

      // Order reviews
      const ascending = filters.sortBy === 'oldest';
      reviewQuery = reviewQuery.order('created_at', { ascending });

      const { data: batchReviews, error: reviewError } = await reviewQuery;

      if (reviewError) {
        console.error('Error fetching reviews batch:', reviewError);
        // Continue with other batches instead of failing completely
        continue;
      }

      if (batchReviews && batchReviews.length > 0) {
        allReviews.push(...batchReviews);
      }
    }

    if (allReviews.length === 0) {
      return { reviews: [], totalCount: 0, hasMore: false };
    }

    // TOTAL COUNT = all reviews fetched (this is the real number)
    const totalCount = allReviews.length;

    // Step 4: Group reviews by business
    const reviewsByBusiness = new Map<string, any[]>();
    allReviews.forEach(review => {
      const list = reviewsByBusiness.get(review.business_id) || [];
      list.push(review);
      reviewsByBusiness.set(review.business_id, list);
    });

    // Get businesses that have reviews
    const businessIdsWithReviews = [...reviewsByBusiness.keys()];
    if (businessIdsWithReviews.length === 0) return { reviews: [], totalCount: 0, hasMore: false };

    // Step 5: Build flat list in round-robin order
    // [b1r1, b2r1, b3r1, b1r2, b2r2, b3r2, ...]
    let maxReviews = 0;
    reviewsByBusiness.forEach(reviews => {
      maxReviews = Math.max(maxReviews, reviews.length);
    });

    const flatReviews: any[] = [];
    for (let i = 0; i < maxReviews; i++) {
      for (const bizId of businessIdsWithReviews) {
        const reviews = reviewsByBusiness.get(bizId) || [];
        if (i < reviews.length) {
          flatReviews.push(reviews[i]);
        }
      }
    }

    // Step 6: Paginate
    const startIndex = (page - 1) * pageSize;
    const paginatedReviews = flatReviews.slice(startIndex, startIndex + pageSize);
    const hasMore = startIndex + pageSize < flatReviews.length;

    // Step 7: Create business map and enrich reviews
    const businessMap = new Map(filteredBusinesses.map(b => [b.id, {
      id: b.id,
      name: b.name,
      slug: b.slug,
      country: b.country,
      logo_url: b.logo_url,
      logo_tone: b.logo_tone,
      category: b.category
    }]));

    const enrichedReviews = paginatedReviews.map(review => ({
      ...review,
      businesses: businessMap.get(review.business_id) || null
    }));

    console.log(`getOneReviewPerBusiness: page ${page}, returned ${enrichedReviews.length}, total: ${totalCount}, hasMore: ${hasMore}`);
    return { reviews: enrichedReviews, totalCount, hasMore };

  } catch (error) {
    console.error('Error in getOneReviewPerBusiness:', error);
    throw error;
  }
};

// Helper function to get varied reviews from multiple businesses
// Loads reviews from multiple businesses and interleaves them BEFORE pagination
// This ensures each page has reviews from different businesses dispersed
// Returns { reviews, totalCount, hasMore } for proper pagination display
const getVariedReviews = async (
  filters: {
    searchTerm?: string;
    reviewTextSearch?: string;
    category?: string;
    rating?: { min?: number; max?: number };
    sortBy?: 'newest' | 'oldest' | 'most_helpful' | 'least_helpful';
    country?: string;
    // \u00abVer rese\u00f1as de otros paises\u00bb en Explorar: todas menos las de este pais
    // (ni por la columna country ni por sede).
    excludeCountry?: string;
    dateFilter?: { type: string; startDate?: string; endDate?: string };
    verifiedFilter?: 'all' | 'verified' | 'unverified';
    formatFilters?: string[];
  },
  page: number,
  pageSize: number
): Promise<{ reviews: any[]; totalCount: number; hasMore: boolean; businessCount?: number }> => {
  try {
    // Helper function for accent-insensitive search
    const removeAccents = (text: string): string => {
      return text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
    };

    // Step 1: Get ALL businesses (no limit when filtering by category to ensure we get all)
    // The limit was causing issues when there are many businesses in a category
    let businessQuery = supabase
      .from('businesses')
      .select('id, name, slug, country, logo_url, logo_tone, category, sedes, description');

    // El pais se filtra en la consulta, ANTES del limite de 100: antes se
    // cogian 100 empresas cualesquiera y luego se filtraba por pais, asi que un
    // pais podia quedarse sin resultados aunque tuviera empresas.
    if (filters.country) {
      const conSede = await idsConSedeEnPais(filters.country);
      businessQuery = conSede.length
        ? businessQuery.or(`country.eq.${filters.country},id.in.(${conSede.join(',')})`)
        : businessQuery.eq('country', filters.country);
    }
    if (filters.excludeCountry) {
      businessQuery = businessQuery.neq('country', filters.excludeCountry);
    }

    // Vista general: antes se cogian 100 empresas cualesquiera del pais (en
    // España 615 fichas, solo ~60 con reseñas), asi que el feed salia casi
    // vacio. Ahora, las empresas del pais que tienen reseñas aprobadas.
    if (!filters.category && !filters.searchTerm) {
      const { data: conResenas, error: dirError } = await supabase.rpc('directory_businesses', {
        p_countries: filters.country ? [filters.country] : null,
        p_limit: 1000,
        p_offset: 0,
      });
      if (dirError) {
        console.error('Error fetching businesses with reviews:', dirError);
        throw dirError;
      }
      // directory_businesses con p_countries mira solo la columna country: se
      // suman las de otro pais con sede aqui (el filtro de pais ya va arriba).
      const conSede = filters.country ? await idsConSedeEnPais(filters.country) : [];
      const ids = [...new Set([
        ...(conResenas || []).filter((b: any) => Number(b.review_count) > 0).map((b: any) => b.id as string),
        ...conSede,
      ])];
      if (ids.length === 0) {
        return { reviews: [], totalCount: 0, hasMore: false, businessCount: 0 };
      }
      businessQuery = businessQuery.in('id', ids);
    }

    // NOTE: searchTerm filter will be applied client-side for accent-insensitive search
    // We don't apply .ilike() here

    if (filters.category) {
      // Use ilike with % to match category prefix (e.g., "Restaurantes y Ocio" matches "Restaurantes y Ocio: Catering")
      businessQuery = businessQuery.ilike('category', `${filters.category}%`);
    }

    const { data: allBusinesses, error: businessError } = await businessQuery;

    console.log(`🔍 getVariedReviews: Found ${allBusinesses?.length || 0} businesses for category: ${filters.category || 'all'}, country: ${filters.country || 'all'}`);

    if (businessError) {
      console.error('Error fetching businesses:', businessError);
      throw businessError;
    }

    if (!allBusinesses || allBusinesses.length === 0) {
      return { reviews: [], totalCount: 0, hasMore: false, businessCount: 0 };
    }

    // Step 1.5: Apply client-side accent-insensitive search filter
    let searchFilteredBusinesses = allBusinesses;
    if (filters.searchTerm) {
      const normalizedSearch = removeAccents(filters.searchTerm);
      searchFilteredBusinesses = allBusinesses.filter(business => {
        const normalizedName = removeAccents(business.name || '');
        const normalizedCategory = removeAccents(business.category || '');
        const normalizedDescription = removeAccents(business.description || '');
        return normalizedName.includes(normalizedSearch) ||
               normalizedCategory.includes(normalizedSearch) ||
               normalizedDescription.includes(normalizedSearch);
      });

      console.log(`🔍 Search filter "${filters.searchTerm}": ${searchFilteredBusinesses.length} of ${allBusinesses.length} businesses match`);

      if (searchFilteredBusinesses.length === 0) {
        return { reviews: [], totalCount: 0, hasMore: false, businessCount: 0 };
      }
    }

    // Step 2: Filter by country if needed (client-side because sedes is JSONB)
    // IMPORTANT: If country filter is set and no businesses match, return empty - NOT fallback to all
    let filteredBusinesses = searchFilteredBusinesses;
    if (filters.country) {
      filteredBusinesses = searchFilteredBusinesses.filter(business => {
        // Check main country field
        if (business.country === filters.country) return true;
        // Check sedes array for country_code
        const sedes = business.sedes as any[] || [];
        return sedes.some(sede => sede.country_code === filters.country);
      });

      console.log(`🌍 Country filter "${filters.country}": ${filteredBusinesses.length} of ${searchFilteredBusinesses.length} businesses match`);
    }
    if (filters.excludeCountry) {
      const fuera = filters.excludeCountry;
      filteredBusinesses = filteredBusinesses.filter(business => {
        if (business.country === fuera) return false;
        const sedes = business.sedes as any[] || [];
        return !sedes.some(sede => sede?.country_code === fuera);
      });
    }
    // If no businesses in this country, return empty results (don't fallback to all)
    if ((filters.country || filters.excludeCountry) && filteredBusinesses.length === 0) {
      return { reviews: [], totalCount: 0, hasMore: false, businessCount: 0 };
    }

    // Log unique categories found for debugging
    const uniqueCategories = [...new Set(filteredBusinesses.map(b => b.category))];
    console.log(`🏢 After country filter: ${filteredBusinesses.length} businesses. Categories found:`, uniqueCategories.slice(0, 5));

    const businessIds = filteredBusinesses.map(b => b.id);
    if (businessIds.length === 0) return { reviews: [], totalCount: 0, hasMore: false, businessCount: 0 };

    // Step 3: Get total count of all approved reviews
    let countQuery = supabase
      .from('reviews')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'approved')
      .lte('created_at', new Date().toISOString())
      .in('business_id', businessIds.slice(0, 100));

    // Apply same filters for count (min and max for range)
    if (filters.rating?.min) {
      countQuery = countQuery.gte('rating', filters.rating.min);
    }
    if (filters.rating?.max) {
      countQuery = countQuery.lte('rating', filters.rating.max);
    }
    const dateRange = resolveReviewDateRange(filters.dateFilter);
    if (dateRange.from) countQuery = countQuery.gte('created_at', dateRange.from);
    if (dateRange.to) countQuery = countQuery.lte('created_at', dateRange.to);

    const { count: totalCount, error: countError } = await countQuery;

    if (countError) {
      console.error('Error getting total count:', countError);
    }

    // Step 4: NEW APPROACH - Fetch limited reviews PER BUSINESS for true variety
    // Instead of fetching bulk reviews (which one business dominates),
    // we fetch a few reviews from EACH business to ensure fair distribution
    const REVIEWS_PER_BUSINESS = 3; // Get up to 3 reviews per business
    const totalNeeded = page * pageSize;


    // Apply sorting config
    const sortField = filters.sortBy === 'most_helpful' || filters.sortBy === 'least_helpful'
      ? 'helpful_votes'
      : 'created_at';
    const ascending = filters.sortBy === 'oldest' || filters.sortBy === 'least_helpful';

    // Fetch reviews from each business individually (limited per business)
    console.log(`📥 Fetching up to ${REVIEWS_PER_BUSINESS} reviews from each of ${businessIds.length} businesses...`);

    // La MISMA fecha de corte para todos los lotes (antes se calculaba en cada
    // consulta, pero se lanzaban todas a la vez).
    const ahora = new Date().toISOString();
    const fetchBusinessReviews = async (bizId: string) => {
      try {
        let query = supabase
          .from('reviews')
          .select('*')
          .eq('status', 'approved')
          .lte('created_at', ahora)
          .eq('business_id', bizId)
          .order(sortField, { ascending })
          .limit(REVIEWS_PER_BUSINESS);

        // Apply rating filter (min and max for range)
        if (filters.rating?.min) {
          query = query.gte('rating', filters.rating.min);
        }
        if (filters.rating?.max) {
          query = query.lte('rating', filters.rating.max);
        }

        if (dateRange.from) query = query.gte('created_at', dateRange.from);
        if (dateRange.to) query = query.lte('created_at', dateRange.to);

        const { data, error } = await query;
        if (error) {
          console.error(`Error fetching reviews for business ${bizId}:`, error);
          return [];
        }
        return data || [];
      } catch (err) {
        console.error(`Exception fetching reviews for business ${bizId}:`, err);
        return [];
      }
    };

    // Lotes de verdad: las consultas de cada lote se CREAN al llegar a el.
    // Antes se hacia businessIds.map(async ...) de golpe (cientos de peticiones
    // a la vez con una categoria grande) y el bucle solo agrupaba la espera.
    // El orden de los resultados es el mismo que antes (el de businessIds).
    const BATCH_SIZE = 20;
    const allReviews: any[] = [];

    for (let i = 0; i < businessIds.length; i += BATCH_SIZE) {
      const batchResults = await Promise.all(
        businessIds.slice(i, i + BATCH_SIZE).map(fetchBusinessReviews)
      );
      batchResults.forEach(reviews => allReviews.push(...reviews));
    }

    console.log(`📥 Total reviews fetched from all businesses: ${allReviews.length}`);

    if (allReviews.length === 0) {
      return { reviews: [], totalCount: totalCount || 0, hasMore: false, businessCount: filteredBusinesses.length };
    }

    // Use allReviews instead of the old reviews variable
    const reviews = allReviews;

    // Step 5: INTERLEAVE FIRST - Group reviews by business, then round-robin
    // Reviews are already limited per business from the fetch step
    const reviewsByBusiness = new Map<string, any[]>();
    reviews.forEach(review => {
      const bizId = review.business_id;
      if (!reviewsByBusiness.has(bizId)) {
        reviewsByBusiness.set(bizId, []);
      }
      reviewsByBusiness.get(bizId)!.push(review);
    });

    console.log(`🔄 Interleaving: ${reviewsByBusiness.size} businesses with reviews`);

    // Round-robin interleaving: take one from each business in turn
    const interleavedReviews: any[] = [];
    const businessArrays = Array.from(reviewsByBusiness.values());
    const maxLength = Math.max(...businessArrays.map(arr => arr.length), 0);

    for (let i = 0; i < maxLength; i++) {
      for (const bizReviews of businessArrays) {
        if (i < bizReviews.length) {
          interleavedReviews.push(bizReviews[i]);
        }
      }
    }

    // Orden pedido sobre la lista ya limitada (maximo 3 por empresa): antes se
    // dejaba intercalada por empresa y «Más recientes» no salia por fecha. El
    // tope por empresa ya evita que una sola (ISEIE) llene la pagina.
    const valor = (r: any) => sortField === 'helpful_votes' ? (r.helpful_votes ?? 0) : new Date(r.created_at).getTime();
    interleavedReviews.sort((a, b) => (ascending ? valor(a) - valor(b) : valor(b) - valor(a))
      || (new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));

    // Step 6: NOW PAGINATE from the interleaved list
    const startIndex = (page - 1) * pageSize;
    const paginatedReviews = interleavedReviews.slice(startIndex, startIndex + pageSize);

    // Step 7: Create business map for enrichment
    const businessMap = new Map(filteredBusinesses.map(b => [b.id, {
      id: b.id,
      name: b.name,
      slug: b.slug,
      logo_url: b.logo_url,
      logo_tone: b.logo_tone,
      country: b.country,
      category: b.category
    }]));

    const enrichedReviews = paginatedReviews.map(review => ({
      ...review,
      businesses: businessMap.get(review.business_id) || null
    }));

    // Calculate hasMore based on interleaved reviews (limited per business)
    // Since we limit to REVIEWS_PER_BUSINESS per company, hasMore is based on that
    const hasMore = startIndex + pageSize < interleavedReviews.length;

    // Count unique businesses in the results
    const businessCount = filteredBusinesses.length;

    // Effective total is limited by REVIEWS_PER_BUSINESS * businessCount
    const effectiveTotal = interleavedReviews.length;

    console.log(`📋 getVariedReviews: page ${page}, businesses: ${businessCount}, interleaved: ${effectiveTotal}, returned: ${enrichedReviews.length}, hasMore: ${hasMore}`);

    // Log sample of business names for debugging
    const sampleBusinesses = enrichedReviews.slice(0, 5).map(r => r.businesses?.name || 'Unknown');
    console.log(`📋 Sample businesses on page ${page}:`, sampleBusinesses);

    return { reviews: enrichedReviews, totalCount: effectiveTotal, hasMore, businessCount };

  } catch (error) {
    console.error('Error in getVariedReviews:', error);
    throw error;
  }
};

const getPublicReviewsSinAutor = async (
  filters: {
    searchTerm?: string; // Search by business name
    reviewTextSearch?: string; // NEW: Search within review text
    category?: string;
    rating?: { min?: number; max?: number };
    sortBy?: 'newest' | 'oldest' | 'most_helpful' | 'least_helpful';
    businessId?: string;
    businessIds?: string[];
    country?: string;
    dateFilter?: { type: string; startDate?: string; endDate?: string };
    verifiedFilter?: 'all' | 'verified' | 'unverified';
    formatFilters?: string[];
    excludeBusinessIds?: string[]; // Excluir empresas ya cargadas
    skipCountryFilter?: boolean; // Para cargar de otros países
    excludeCountry?: string; // Feed variado sin las empresas de este país (ver getVariedReviews)
    onePerBusiness?: boolean; // Only return one review per business (for feed variety)
    variedFeed?: boolean; // Load varied reviews from multiple businesses (interleaved)
  } = {},
  page: number = 1,
  pageSize: number = 10
) => {
  try {
    // SPECIAL CASE: onePerBusiness - Get businesses first, then fetch 1 review per business
    if (filters.onePerBusiness) {
      return await getOneReviewPerBusiness(filters, page, pageSize);
    }

    // SPECIAL CASE: variedFeed - Get varied reviews from multiple businesses interleaved
    // Use this for the general explore feed when no specific business is selected
    if (filters.variedFeed && !filters.businessId) {
      return await getVariedReviews(filters, page, pageSize);
    }

    // Filtros de empresa (pais, categoria) en la MISMA consulta de reseñas, con
    // un join a businesses. Antes se sacaba primero la lista de empresas (que
    // PostgREST corta en 1000 filas) y a la consulta solo pasaban las 100
    // primeras: en un pais con cientos de fichas sin reseñas casi todo quedaba
    // fuera y los filtros de Explorar parecian no hacer nada.
    const porEmpresa = !filters.businessId && !!(filters.category || filters.country || filters.excludeCountry);
    let filteredBusinessIds: string[] | undefined = filters.businessIds;

    // Busqueda por nombre: la hace el servidor (sin acentos, sin tope de 1000).
    if (filters.searchTerm && !filters.businessId) {
      const { data: encontradas, error: searchError } = await supabase.rpc('directory_businesses', {
        p_search: filters.searchTerm.trim(),
        p_category: filters.category || null,
        p_limit: 300,
        p_offset: 0,
      });
      if (searchError) {
        console.error('Error searching businesses:', searchError);
        throw searchError;
      }
      // Como antes, el termino tambien vale por categoria («formacion» ->
      // «Educación y Formación»). En el patron cada letra que puede llevar
      // tilde es un comodin; se confirma luego sin acentos.
      const plano = (x: string) => x.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      const termino = plano(filters.searchTerm.trim());
      const patron = `%${termino.replace(/[%_\\]/g, '').replace(/[aeiounc]/g, '_')}%`;
      const porCategoria: string[] = [];
      for (let desde = 0; desde < 3000; desde += 1000) {
        const { data: cats, error: catError } = await supabase
          .from('businesses').select('id, category').ilike('category', patron).range(desde, desde + 999);
        if (catError) { console.error('Error searching categories:', catError); break; }
        porCategoria.push(...(cats || []).filter((b: any) => plano(b.category || '').includes(termino)).map((b: any) => b.id as string));
        if (!cats || cats.length < 1000) break;
      }
      const ids = [...new Set([...(encontradas || []).map((b: any) => b.id as string), ...porCategoria])];
      filteredBusinessIds = filteredBusinessIds?.length ? filteredBusinessIds.filter(id => ids.includes(id)) : ids;
      if (filteredBusinessIds.length === 0) {
        return { reviews: [], totalCount: 0, hasMore: false };
      }
    }

    // count: 'exact' para que Explorar y /buscar den el total real.
    let query = supabase
      .from('reviews')
      // (el tipo se fija a '*': el join solo filtra, sus columnas no se usan)
      .select((porEmpresa ? '*, businesses!inner(id)' : '*') as '*', { count: 'exact' })
      .eq('status', 'approved')
      .lte('created_at', new Date().toISOString());

    if (filters.businessId) {
      query = query.eq('business_id', filters.businessId);
    } else if (filteredBusinessIds && filteredBusinessIds.length > 0) {
      query = query.in('business_id', filteredBusinessIds.slice(0, 300));
    }

    if (porEmpresa) {
      if (filters.category) {
        // En la BD la categoria es «Padre: Subcategoria»: se filtra por el prefijo.
        query = query.ilike('businesses.category', `${filters.category}%`);
      }
      const excluir = filters.excludeCountry || (filters.skipCountryFilter ? filters.country : undefined);
      if (filters.country && !filters.skipCountryFilter) {
        // Del pais: por la columna country o por una sede alli.
        const conSede = await idsConSedeEnPais(filters.country);
        query = conSede.length
          ? query.or(`country.eq.${filters.country},id.in.(${conSede.join(',')})`, { referencedTable: 'businesses' })
          : query.eq('businesses.country', filters.country);
      }
      if (excluir) {
        query = query.neq('businesses.country', excluir);
        const conSede = await idsConSedeEnPais(excluir);
        if (conSede.length) query = query.not('business_id', 'in', `(${conSede.join(',')})`);
      }
    }

    if (filters.excludeBusinessIds && filters.excludeBusinessIds.length > 0) {
      query = query.not('business_id', 'in', `(${filters.excludeBusinessIds.join(',')})`);
    }

    // Rating filter
    if (filters.rating?.min) {
      query = query.gte('rating', filters.rating.min);
    }
    if (filters.rating?.max) {
      query = query.lte('rating', filters.rating.max);
    }

    // Date filter
    {
      const { from: dateFrom, to: dateTo } = resolveReviewDateRange(filters.dateFilter);
      if (dateFrom) query = query.gte('created_at', dateFrom);
      if (dateTo) query = query.lte('created_at', dateTo);
    }

    // Note: verified and format filters disabled - columns don't exist in reviews table

    // Review text search - search within review content
    if (filters.reviewTextSearch && filters.reviewTextSearch.trim()) {
      const escapedSearch = filters.reviewTextSearch.replace(/[%_\\]/g, '\\$&');
      query = query.ilike('review_text', `%${escapedSearch}%`);
    }

    // Sorting - always apply to avoid errors
    // "Más útiles" / "Menos útiles" se ignoraban: siempre salia por fecha.
    const sortBy = filters.sortBy || 'newest';
    if (sortBy === 'most_helpful' || sortBy === 'least_helpful') {
      query = query
        .order('helpful_votes', { ascending: sortBy === 'least_helpful', nullsFirst: false })
        .order('created_at', { ascending: false });
    } else if (sortBy === 'oldest') {
      query = query.order('created_at', { ascending: true });
    } else {
      query = query.order('created_at', { ascending: false });
    }
    // Desempate estable para que las paginas no repitan ni pierdan resenas.
    query = query.order('id', { ascending: true });

    // Pagination
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    query = query.range(from, to);

    const { data: reviews, error, count: totalCount } = await query;
    if (error) {
      console.error('Supabase error in getPublicReviews:', error);
      console.error('Error code:', error.code);
      console.error('Error message:', error.message);
      console.error('Error details:', error.details);
      throw error;
    }

    if (!reviews || reviews.length === 0) {
      return { reviews: [], totalCount: totalCount ?? 0, hasMore: false };
    }

    // Get unique business IDs from reviews
    const businessIds = [...new Set(reviews.map((r: any) => r.business_id as string))];
    console.log('Fetching business data for IDs:', businessIds);

    // Fetch business data separately
    const { data: businesses, error: businessError } = await supabase
      .from('businesses')
      .select('id, name, slug, country, logo_url, logo_tone, category')
      .in('id', businessIds);

    if (businessError) {
      console.error('Error fetching businesses for reviews:', businessError);
      console.error('Business IDs that failed:', businessIds);
      // Don't return reviews without business data - throw error instead
      throw new Error(`Failed to fetch business data: ${businessError.message}`);
    }

    console.log('Successfully fetched businesses:', businesses?.length, 'out of', businessIds.length, 'requested');

    if (!businesses || businesses.length === 0) {
      console.warn('No businesses found for IDs:', businessIds);
      throw new Error('No business data found for reviews');
    }

    // Create a map of business data
    const businessMap = new Map(businesses?.map(b => [b.id, b]) || []);

    // Enrich reviews with business data
    let enrichedReviews = reviews.map(review => {
      const business = businessMap.get(review.business_id);
      if (!business) {
        console.warn('No business found for review', review.id, 'with business_id', review.business_id);
      }
      return {
        ...review,
        businesses: business || null
      };
    });

    // Con filtro de pais, las del pais elegido van primero. Antes se reordenaba
    // ademas por nota y fecha, lo que pisaba el orden pedido («Más útiles»,
    // «Más antiguas»...). Ahora el sort es estable y solo mira el pais, asi que
    // dentro de cada grupo se respeta el orden que devolvio la consulta. Con una
    // empresa concreta elegida no hay nada que agrupar.
    if (filters.country && !filters.businessId) {
      enrichedReviews = enrichedReviews
        .map((review, index) => ({ review, index }))
        .sort((a, b) => {
          const aMatches = a.review.businesses?.country === filters.country ? 0 : 1;
          const bMatches = b.review.businesses?.country === filters.country ? 0 : 1;
          return aMatches - bMatches || a.index - b.index;
        })
        .map(x => x.review);
    }

    const total = totalCount ?? enrichedReviews.length;
    return { reviews: enrichedReviews, totalCount: total, hasMore: from + enrichedReviews.length < total };
  } catch (error) {
    console.error('Caught error in getPublicReviews:', error);
    throw error;
  }
};

/**
 * Resenas de Explorar con su autor. Las tres rutas internas (una por empresa,
 * feed variado y listado normal) devolvian las resenas sin `profiles`, y la
 * tarjeta ponia "Anonimo" en todas. Se adjunta aqui una sola vez, sea cual sea
 * la forma del resultado (array o { reviews, ... }).
 */
export const getPublicReviews = async (
  ...args: Parameters<typeof getPublicReviewsSinAutor>
) => {
  const result: any = await getPublicReviewsSinAutor(...args);
  if (Array.isArray(result)) {
    return attachProfiles(result, 'id, name, username, avatar_url');
  }
  if (result && Array.isArray(result.reviews)) {
    return { ...result, reviews: await attachProfiles(result.reviews, 'id, name, username, avatar_url') };
  }
  return result;
};

export const voteOnReview = async (reviewId: string, userId: string, voteType: 'helpful' | 'not_helpful') => {
  // Upsert the vote (insert or update if user already voted)
  // The database trigger will automatically update the vote counts
  const { error: voteError } = await supabase
    .from('review_votes')
    .upsert(
      {
        review_id: reviewId,
        user_id: userId,
        is_helpful: voteType === 'helpful',
        updated_at: new Date().toISOString()
      },
      {
        onConflict: 'review_id,user_id'
      }
    );

  if (voteError) {
    // Trigger trg_review_votes_block_own_review (migracion 20260924160000).
    if (voteError.code === 'OPY02' || /OWN_REVIEW_VOTE/.test(voteError.message || '')) {
      throw new Error('OWN_REVIEW_VOTE');
    }
    throw voteError;
  }

  // Fetch the updated vote counts (the trigger has already updated them)
  const { data: reviewData, error: reviewError } = await supabase
    .from('reviews')
    .select('helpful_votes, not_helpful_votes')
    .eq('id', reviewId)
    .single();

  if (reviewError) throw reviewError;

  return {
    helpful_votes: reviewData.helpful_votes || 0,
    not_helpful_votes: reviewData.not_helpful_votes || 0
  };
};

export const getUserVoteOnReview = async (reviewId: string, userId: string) => {
  const { data, error } = await supabase
    .from('review_votes')
    .select('is_helpful')
    .eq('review_id', reviewId)
    .eq('user_id', userId)
    .maybeSingle();

  if (error) throw error;

  return data ? { hasVoted: true, isHelpful: data.is_helpful } : { hasVoted: false, isHelpful: null };
};

export const removeVoteOnReview = async (reviewId: string, userId: string) => {
  const { error } = await supabase
    .from('review_votes')
    .delete()
    .eq('review_id', reviewId)
    .eq('user_id', userId);

  if (error) throw error;

  // Fetch the updated vote counts
  const { data: reviewData, error: reviewError } = await supabase
    .from('reviews')
    .select('helpful_votes, not_helpful_votes')
    .eq('id', reviewId)
    .single();

  if (reviewError) throw reviewError;

  return {
    helpful_votes: reviewData.helpful_votes || 0,
    not_helpful_votes: reviewData.not_helpful_votes || 0
  };
};

export const getRejectedReviewsForUser = async (userId: string) => {
  try {
    // Solo las que escribio el: las importadas llevan el user_id del admin que
    // las importo (ver FILTRO_FUENTE_PROPIA).
    const { data: reviews, error } = await supabase
      .from('reviews')
      .select('*')
      .eq('user_id', userId)
      .eq('status', 'rejected')
      .or(FILTRO_FUENTE_PROPIA)
      .is('original_author_name', null)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Error fetching rejected reviews:', error);
      throw error;
    }

    if (!reviews || reviews.length === 0) {
      return [];
    }

    // Get unique business IDs
    const businessIds = [...new Set(reviews.map(r => r.business_id))];

    // Fetch business data separately
    const { data: businesses, error: businessError } = await supabase
      .from('businesses')
      .select('id, name, slug')
      .in('id', businessIds);

    if (businessError) {
      console.error('Error fetching businesses:', businessError);
      return reviews;
    }

    // Create a map of business data
    const businessMap = new Map(businesses?.map(b => [b.id, { name: b.name, slug: b.slug }]) || []);

    // Enrich reviews with business data
    const enrichedReviews = reviews.map(review => ({
      ...review,
      businesses: businessMap.get(review.business_id) || null
    }));

    // Sin `profiles` la tarjeta decia "resena de Anonimo" en el perfil del
    // propio autor.
    return attachProfiles(enrichedReviews, 'id, name, username, avatar_url');
  } catch (error) {
    console.error('Caught error in getRejectedReviewsForUser:', error);
    throw error;
  }
};

export const getReviewsForUser = async (userId: string) => {
  try {
    // Solo las que escribio el (ver FILTRO_FUENTE_PROPIA): el perfil del admin
    // salia lleno de resenas de Google importadas con su user_id, con
    // Editar/Eliminar, y contaban en «Reseñas escritas» y en la media.
    const { data: reviews, error } = await supabase
      .from('reviews')
      .select('*')
      .eq('user_id', userId)
      .or(FILTRO_FUENTE_PROPIA)
      .is('original_author_name', null)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Error fetching user reviews:', error);
      throw error;
    }

    if (!reviews || reviews.length === 0) {
      return [];
    }

    // Get unique business IDs
    const businessIds = [...new Set(reviews.map(r => r.business_id))];

    // Fetch business data separately
    const { data: businesses, error: businessError } = await supabase
      .from('businesses')
      .select('id, name, slug')
      .in('id', businessIds);

    if (businessError) {
      console.error('Error fetching businesses:', businessError);
      return reviews;
    }

    // Create a map of business data
    const businessMap = new Map(businesses?.map(b => [b.id, { name: b.name, slug: b.slug }]) || []);

    // Enrich reviews with business data
    const enrichedReviews = reviews.map(review => ({
      ...review,
      businesses: businessMap.get(review.business_id) || null
    }));

    // Sin `profiles` la tarjeta decia "resena de Anonimo" en el perfil del
    // propio autor.
    return attachProfiles(enrichedReviews, 'id, name, username, avatar_url');
  } catch (error) {
    console.error('Caught error in getReviewsForUser:', error);
    throw error;
  }
};

export const getReviewsForBusiness = async (
  businessId: string,
  page: number = 1,
  pageSize: number = 20
) => {
  try {
    // La firma anterior era (businessId) a secas e ignoraba la paginacion, pero
    // DashboardReviews ya la llamaba con (id, page, PAGE_SIZE). El efecto era
    // doble: se descargaban hasta 1.000 resenas completas en cada carga, y como
    // el componente decide `hasMore = data.length === PAGE_SIZE`, recibir 1.000
    // en vez de 20 apagaba el boton de "cargar mas". El dueno de ISEIE veia las
    // 1.000 mas recientes y no tenia forma de llegar a las 616 restantes.
    const from = (Math.max(1, page) - 1) * pageSize;

    const { data: reviews, error } = await supabase
      .from('reviews')
      .select('*')
      .eq('business_id', businessId)
      .eq('status', 'approved')
      .lte('created_at', new Date().toISOString())
      .order('created_at', { ascending: false })
      // Desempate: hay muchas resenas con el mismo created_at (importaciones en
      // lote) y sin un orden total el rango de cada pagina no es estable: una
      // resena se repetia en dos paginas y otra no salia nunca.
      .order('id', { ascending: false })
      .range(from, from + pageSize - 1);

    if (error) {
      console.error('Error fetching reviews for business:', error);
      throw error;
    }

    if (!reviews || reviews.length === 0) {
      return [];
    }

    const userIds = [...new Set(reviews.map(r => r.user_id).filter(id => id !== null))];
    const reviewIds = reviews.map(r => r.id);

    // Perfiles y respuestas en paralelo. Las respuestas no llegaban al panel, asi
    // que el dueno no veia las que ya habia escrito y no podia editarlas ni
    // borrarlas. Se piden aunque no haya autores de Opynio: las resenas de
    // Google (user_id null) tambien pueden tener respuesta.
    const [profilesResult, responsesResult] = await Promise.all([
      userIds.length > 0
        ? supabase.from('profiles').select('id, name, username, avatar_url').in('id', userIds)
        : Promise.resolve({ data: [], error: null }),
      supabase
        .from('review_responses')
        // Sin updated_at: en producción review_responses no tiene esa columna y pedirla daba 400 (el dueño no veía sus respuestas).
        .select('id, review_id, response_text, created_at')
        .in('review_id', reviewIds),
    ]);

    if (profilesResult.error) {
      console.error('Error fetching profiles:', profilesResult.error);
    }
    if (responsesResult.error) {
      console.error('Error fetching review responses:', responsesResult.error);
    }

    const profileMap = new Map((profilesResult.data || []).map((p: any) => [p.id, p]));
    const responsesByReview = new Map<string, any[]>();
    for (const response of responsesResult.data || []) {
      const list = responsesByReview.get(response.review_id) || [];
      list.push(response);
      responsesByReview.set(response.review_id, list);
    }

    return reviews.map(review => ({
      ...review,
      profiles: profileMap.get(review.user_id) || null,
      review_responses: responsesByReview.get(review.id) || [],
    }));
  } catch (error) {
    console.error('Caught error in getReviewsForBusiness:', error);
    throw error;
  }
};

export const getReviewRatingDistribution = async (businessId: string) => {
  // Aggregated in Postgres. Fetching the rows and counting them client-side hit
  // PostgREST's 1000-row cap, so any business above that got a truncated
  // distribution — and the callers derive total and average from it.
  const { data, error } = await supabase
    .rpc('review_stats_batch', { p_business_ids: [businessId], p_include_scheduled: false });
  if (error) throw error;

  const row = Array.isArray(data) ? data[0] : data;
  return {
    1: Number(row?.r1 ?? 0),
    2: Number(row?.r2 ?? 0),
    3: Number(row?.r3 ?? 0),
    4: Number(row?.r4 ?? 0),
    5: Number(row?.r5 ?? 0),
  };
};

export const getReviewSourceCounts = async (businessId: string) => {
  // Agregado en Postgres. Traerse las filas y contarlas aqui chocaba con el
  // limite de 1.000 de PostgREST: ISEIE mostraba los chips "Todas (1000)" y
  // "Opynio (1000)" justo debajo de un encabezado que ya decia 1616 resenas.
  const { data, error } = await supabase
    .rpc('review_source_counts', { p_business_id: businessId });
  if (error) throw error;

  const row = Array.isArray(data) ? data[0] : data;
  const opynio = Number(row?.opynio ?? 0);
  const google = Number(row?.google ?? 0);
  const trustindex = Number(row?.trustindex ?? 0);
  return {
    opynio,
    google,
    trustindex,
    // `total` cuenta todas las fuentes (tambien importadas). Si la RPC es la
    // version antigua y no lo trae, se cae a la suma de las tres.
    total: row?.total != null ? Number(row.total) : opynio + google + trustindex,
  };
};

// Lo mismo que getReviewRatingDistribution + getReviewSourceCounts, pero solo
// para las resenas de UN producto de la empresa (review_subject_links), en una
// sola llamada. Es un subconjunto: el total de la empresa sigue saliendo de las
// dos funciones de arriba, que cuentan TODAS sus resenas.
export const getProductReviewStats = async (businessId: string, productId: string) => {
  const { data, error } = await supabase
    .rpc('subject_review_stats', { p_business_id: businessId, p_subject_id: productId });
  if (error) throw error;

  const row = Array.isArray(data) ? data[0] : data;
  const n = (v: unknown) => Number(v ?? 0);
  return {
    distribution: { 1: n(row?.r1), 2: n(row?.r2), 3: n(row?.r3), 4: n(row?.r4), 5: n(row?.r5) } as Record<number, number>,
    sourceCounts: {
      opynio: n(row?.opynio),
      google: n(row?.google),
      trustindex: n(row?.trustindex),
      total: n(row?.total),
    },
  };
};

// En producción review_responses tiene user_id y business_id NOT NULL y la RLS exige user_id = quien responde y
// business_id de una empresa suya: sin ellos el insert daba 403. En el esquema local solo existen review_id y
// response_text (mandar business_id daba 400 PGRST204): si la columna no existe se reintenta sin ellas.
export const submitReviewResponse = async (reviewId: string, responseText: string) => {
  const { data: sesion } = await supabase.auth.getUser();
  const userId = sesion?.user?.id;
  const { data: resena } = await supabase.from('reviews').select('business_id').eq('id', reviewId).maybeSingle();
  const completa: Record<string, unknown> = { review_id: reviewId, response_text: responseText };
  if (userId) completa.user_id = userId;
  if (resena?.business_id) completa.business_id = resena.business_id;
  let { data, error } = await supabase.from('review_responses').insert([completa]).select().single();
  if (error && (error as { code?: string }).code === 'PGRST204') {
    ({ data, error } = await supabase.from('review_responses').insert([{ review_id: reviewId, response_text: responseText }]).select().single());
  }
  if (error) throw error;
  return data;
};

export const updateReviewResponse = async (responseId: string, responseText: string) => {
  const { data, error } = await supabase
    .from('review_responses')
    // Sin updated_at: la columna no existe en producción y editar daba 400.
    .update({ response_text: responseText })
    .eq('id', responseId)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deleteReviewResponse = async (responseId: string) => {
  const { error } = await supabase
    .from('review_responses')
    .delete()
    .eq('id', responseId);
  if (error) throw error;
};

// ai_credits_used vive en `profiles` (no en `businesses`). La RPC
// public.increment_ai_credits(p_user_id, p_credits_used) suma de forma atómica
// y aplica el reset mensual cuando corresponde.
export const incrementAiCredits = async (userId: string, amount: number) => {
  if (amount <= 0) throw new Error('amount must be positive');
  const { error } = await supabase.rpc('increment_ai_credits', {
    p_user_id: userId,
    p_credits_used: amount,
  });
  if (error) throw error;
};

// ==================== NOTIFICATION FUNCTIONS ====================

export const getNotifications = async (userId: string) => {
  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw error;
  return (data || []).map(normalizeNotification);
};

// En produccion la columna es `is_read`; en la BD local, `read`. La UI solo
// mira `read`: sin esto, en produccion todo contaba como no leido.
export const normalizeNotification = (n: any): Notification => ({
  ...n,
  read: Boolean(n.read ?? n.is_read),
});

export const markNotificationsAsRead = async (userId: string, notificationIds: string[]) => {
  const marcar = (columna: 'is_read' | 'read') => supabase
    .from('notifications')
    .update({ [columna]: true })
    .eq('user_id', userId)
    .in('id', notificationIds);
  let { error } = await marcar('is_read');
  // 42703 (Postgres) / PGRST204 (cache de esquema): la columna no existe aqui.
  if (error && (error.code === '42703' || error.code === 'PGRST204')) ({ error } = await marcar('read'));
  if (error) throw error;
};

export const savePushSubscription = async (userId: string, subscription: any) => {
  const { data, error } = await supabase
    .from('push_subscriptions')
    .upsert({ user_id: userId, subscription })
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const deletePushSubscription = async (userId: string) => {
  const { error } = await supabase
    .from('push_subscriptions')
    .delete()
    .eq('user_id', userId);
  if (error) throw error;
};

// ==================== ADMIN FUNCTIONS ====================

export const getAdminBusinessesPaginated = async (page: number, pageSize: number, filters: any = {}) => {
  let query = supabase
    .from('businesses')
    .select('*', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1);
  
  if (filters.search) {
    // Escape special characters for ILIKE pattern matching
    const escapedSearch = filters.search.replace(/[%_\\]/g, '\\$&');
    query = query.ilike('name', `%${escapedSearch}%`);
  }
  if (filters.country) {
    query = query.eq('country', filters.country);
  }
  
  const { data, error, count } = await query;
  if (error) throw error;
  return { data: data || [], count: count || 0 };
};

export const adminBulkUpdateBusinesses = async (updates: Array<{ id: string; payload: Partial<any> }>) => {
  // Un UPDATE por empresa con SOLO sus campos editados. Antes era un upsert del
  // lote entero: supabase-js une las columnas de todas las filas, y a cada fila
  // le ponia NULL en las que no traia. Editar la descripcion de A y el telefono
  // de B dejaba A sin telefono y B sin descripcion (reproducido en local). Con
  // un solo campo fallaba directamente por NOT NULL en name.
  const results = await Promise.all(updates.map(async ({ id, payload }) => {
    const { data, error } = await supabase
      .from('businesses')
      .update(payload)
      .eq('id', id)
      .select()
      .single();
    return { id, data, error };
  }));

  const failed = results.filter(r => r.error);
  if (failed.length > 0) {
    const detail = failed.map(f => `${f.id}: ${f.error!.message}`).join('; ');
    throw new Error(`${failed.length} de ${updates.length} empresas no se guardaron. ${detail}`);
  }
  return results.map(r => r.data);
};

// Busqueda y filtro de rol del panel de usuarios. Antes se ignoraban (la funcion
// no leia el tercer argumento) y el email salia "No disponible". La RPC
// admin_list_users (solo admin) busca por nombre, username o email y trae el
// email de auth.users.
export const getAdminUsersPaginated = async (
  page: number,
  pageSize: number,
  filters: { searchTerm?: string; role?: string } = {}
) => {
  // admin_list_users hace ILIKE '%' || busqueda || '%': % y _ son comodines. Se
  // escapan aqui (ILIKE usa \ como escape) para que busquen el caracter literal.
  const busqueda = filters.searchTerm?.trim().replace(/[%_\\]/g, '\\$&');
  const { data, error } = await supabase.rpc('admin_list_users', {
    p_search: busqueda || null,
    p_role: filters.role || null,
    p_limit: pageSize,
    p_offset: (page - 1) * pageSize,
  });
  if (error) throw error;
  const rows = (data || []) as any[];
  return { data: rows, count: rows.length ? Number(rows[0].total_count) : 0 };
};

export const adminGetFeaturedCompanies = async () => {
  const { data, error } = await supabase
    .from('businesses')
    .select('*')
    .eq('is_featured', true)
    .order('featured_order', { ascending: true, nullsFirst: false })
    .order('name');
  if (error) throw error;
  return data || [];
};

// Valoracion media y numero de resenas aprobadas de varias empresas en una sola
// llamada, con la misma RPC que usan la home y la ficha. businesses no tiene
// columnas avg_rating/review_count: leerlas de la fila daba 0.0 y 0 siempre.
export const getReviewStatsForBusinesses = async (businessIds: string[]) => {
  const stats = new Map<string, { avg_rating: number; review_count: number }>();
  if (businessIds.length === 0) return stats;
  const { data, error } = await supabase
    .rpc('review_stats_batch', { p_business_ids: businessIds, p_include_scheduled: false });
  if (error) throw error;
  for (const row of (data || []) as any[]) {
    stats.set(row.business_id, {
      avg_rating: Number(row.average_rating ?? 0),
      review_count: Number(row.total_reviews ?? 0),
    });
  }
  return stats;
};

// Buscador del modal «Añadir destacada»: por nombre, en el servidor y paginado
// (getBusinessIdAndNameList solo miraba las 200 primeras por orden alfabetico),
// y sin las que ya estan destacadas.
export const adminSearchBusinessesToFeature = async (term: string, page: number, pageSize: number) => {
  let query = supabase
    .from('businesses')
    .select('id, name, country, logo_url', { count: 'exact' })
    .not('is_featured', 'is', true)
    .order('name')
    .range((page - 1) * pageSize, page * pageSize - 1);
  const limpio = term.trim();
  if (limpio) {
    query = query.ilike('name', `%${limpio.replace(/[%_\\]/g, '\\$&')}%`);
  }
  const { data, error, count } = await query;
  if (error) throw error;
  return { data: (data || []) as Array<{ id: string; name: string; country: string | null; logo_url: string | null }>, count: count || 0 };
};

export const adminSetFeaturedCompanies = async (businessIds: string[]) => {
  // Una sola transaccion en el servidor (migracion 20260924230000): marca las
  // elegidas con su posicion y desmarca el resto de golpe, y dos guardados a la
  // vez van uno detras de otro. Con escrituras sueltas desde aqui, dos guardados
  // seguidos mezclaban sus featured_order.
  const { error: rpcError } = await supabase.rpc('admin_save_featured_businesses', { p_business_ids: businessIds });
  if (!rpcError) return;
  const rpcMissing = rpcError.code === 'PGRST202' || rpcError.code === '42883'
    || (/admin_save_featured_businesses/.test(rpcError.message || '') && /could not find|does not exist/i.test(rpcError.message || ''));
  if (!rpcMissing) {
    console.error('Error saving featured businesses:', rpcError);
    throw rpcError;
  }

  // Sin la RPC (migracion aun no aplicada): escrituras sueltas, como antes.
  // Primero se marcan las elegidas con su posicion y despues se desmarcan las
  // demas. Antes era al reves (quitar todas y volver a poner): si el segundo
  // paso fallaba, la home se quedaba sin ninguna destacada.
  if (businessIds.length > 0) {
    const results = await Promise.all(businessIds.map((id, index) => supabase
      .from('businesses')
      .update({ is_featured: true, featured_order: index + 1 })
      .eq('id', id)
      .select('id')));
    const failed = results.find(r => r.error);
    if (failed?.error) {
      console.error('Error featuring businesses:', failed.error);
      throw failed.error;
    }
    // Sin permiso, PostgREST no da error: simplemente no actualiza ninguna fila.
    if (results.some(r => !r.data || r.data.length === 0)) {
      throw new Error('No se pudo marcar alguna empresa como destacada (sin permiso o ya no existe).');
    }
  }

  let unfeature = supabase
    .from('businesses')
    .update({ is_featured: false, featured_order: null })
    .eq('is_featured', true);
  if (businessIds.length > 0) {
    unfeature = unfeature.not('id', 'in', `(${businessIds.join(',')})`);
  }
  const { error: unfeatureError } = await unfeature;
  if (unfeatureError) {
    console.error('Error unfeaturing businesses:', unfeatureError);
    throw unfeatureError;
  }
};

// Adjunta `profiles` a cada fila con una consulta aparte en vez de un embed de
// PostgREST. El embed `profiles(...)` solo funciona si la FK de user_id apunta a
// profiles; en el esquema documentado reviews, bug_reports y review_appeals
// apuntan a auth.users, y el embed devolvia 400 PGRST200: Moderacion, Bugs y
// Apelaciones no cargaban nunca. Asi funciona con cualquiera de las dos FKs.
export const attachProfiles = async <T extends { user_id?: string | null }>(
  rows: T[],
  columns = 'id, name, username, avatar_url'
): Promise<Array<T & { profiles: any }>> => {
  const userIds = [...new Set(rows.map(r => r.user_id).filter(Boolean))] as string[];
  if (userIds.length === 0) return rows.map(r => ({ ...r, profiles: null }));
  const { data, error } = await supabase.from('profiles').select(columns).in('id', userIds);
  if (error) console.error('Error fetching profiles:', error);
  const byId = new Map((data || []).map((p: any) => [p.id, p]));
  return rows.map(r => ({ ...r, profiles: (r.user_id && byId.get(r.user_id)) || null }));
};

export const getAdminReviewAppeals = async (options?: { status?: string }) => {
  // La pagina pasa { status } desde sus pestanas; antes se ignoraba y siempre
  // salian solo las pendientes.
  let query = supabase
    .from('review_appeals')
    .select('*, reviews(*, businesses(name, slug))')
    .order('created_at', { ascending: false });
  const status = options?.status ?? 'pending';
  if (status !== 'all') {
    query = query.eq('status', status);
  }
  const { data, error } = await query;
  if (error) throw error;
  return attachProfiles(data || [], 'id, name, username');
};

// Fecha de publicacion que hay que escribir al aprobar una resena: la ORIGINAL si
// ya estuvo publicada (aprobar de nuevo tras rechazarla no cambia su fecha ni su
// posicion publica) y la de ahora solo la primera vez.
const fechaPublicacionAlAprobar = async (reviewId: string): Promise<string> => {
  const { data, error } = await supabase
    .from('reviews')
    .select('published_at')
    .eq('id', reviewId)
    .maybeSingle();
  if (error) throw error;
  return (data?.published_at as string | null) || new Date().toISOString();
};

export const resolveReviewAppeal = async (appealId: string, resolution: string, adminNotes: string) => {
  const { data, error } = await supabase
    .from('review_appeals')
    .update({ status: resolution, admin_notes: adminNotes, resolved_at: new Date().toISOString() })
    .eq('id', appealId)
    .select()
    .single();
  if (error) throw error;

  // Aprobar la apelacion tiene que rehabilitar la resena; antes solo cambiaba
  // el estado de la apelacion y la resena seguia rechazada.
  if (resolution === 'approved' && data?.review_id) {
    const { error: reviewError } = await supabase
      .from('reviews')
      .update({ status: 'approved', rejection_reason: null, published_at: await fechaPublicacionAlAprobar(data.review_id) })
      .eq('id', data.review_id);
    if (reviewError) throw reviewError;
  }
  return data;
};

export const getAdminReviews = async (
  filters: { status?: string } = {},
  page: number = 1,
  limit: number = 50
) => {
  const offset = (page - 1) * limit;

  let query = supabase
    .from('reviews')
    // country: ReviewCard lo usa para no pedir a Google traducir es->es
    // cuando el texto es demasiado corto para detectar su idioma.
    .select('*, businesses(name, slug, country)')
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(offset, offset + limit - 1);

  if (filters.status) {
    query = query.eq('status', filters.status);
  }

  const { data, error } = await query;
  if (error) throw error;
  const withProfiles = await attachProfiles(data || [], 'id, name, username, avatar_url');

  // Producto sobre el que opina el autor (lo elige al escribir). Sin esto el
  // admin aprobaba sin saber de que curso o servicio era la resena.
  const ids = withProfiles.map((r: any) => r.id);
  if (ids.length === 0) return withProfiles;
  const { data: links, error: linksError } = await supabase
    .from('review_subject_links')
    .select('review_id, review_subjects(name)')
    .in('review_id', ids);
  if (linksError) {
    console.error('Error cargando productos de las resenas:', linksError);
    return withProfiles;
  }
  const productByReview = new Map((links || []).map((l: any) => [l.review_id, l.review_subjects?.name ?? null]));
  return withProfiles.map((r: any) => ({ ...r, product_name: productByReview.get(r.id) ?? null }));
};

export const adminUpdateReviewStatus = async (reviewId: string, status: string, adminNotes?: string) => {
  // La columna es rejection_reason (reviews no tiene admin_notes: rechazar con
  // motivo daba 400 PGRST204). Es el texto que ve el autor al apelar.
  const updates: any = { status };
  if (status === 'rejected') {
    updates.rejection_reason = adminNotes || null;
  }
  if (status === 'approved') {
    updates.rejection_reason = null;
    updates.published_at = await fechaPublicacionAlAprobar(reviewId);
  }

  const { data, error } = await supabase
    .from('reviews')
    .update(updates)
    .eq('id', reviewId)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const getAdminDashboardStats = async () => {
  const [businessesRes, usersRes, reviewsRes] = await Promise.all([
    supabase.from('businesses').select('*', { count: 'exact', head: true }),
    supabase.from('profiles').select('*', { count: 'exact', head: true }),
    // Solo publicadas: antes sumaba pendientes y rechazadas (105 frente a 100 reales).
    supabase.from('reviews').select('*', { count: 'exact', head: true }).eq('status', 'approved'),
  ]);

  if (businessesRes.error) throw businessesRes.error;
  if (usersRes.error) throw usersRes.error;
  if (reviewsRes.error) throw reviewsRes.error;

  return {
    users: usersRes.count ?? 0,
    businesses: businessesRes.count ?? 0,
    reviews: reviewsRes.count ?? 0,
  };
};

// ==================== RENDIMIENTO DE LA PLATAFORMA (admin) ====================

export interface PlatformTopBusiness {
  id: string;
  name: string;
  // URL canonica de la ficha; ausente si admin_platform_stats aun no la devuelve.
  slug?: string | null;
  country: string | null;
  reviews: number;
  avgRating: number;
}

/**
 * Cifras globales para /admin/rendimiento. Cada bloque es `null` cuando no se
 * pudo calcular (tabla ausente en el entorno, o funcion `admin_platform_stats`
 * sin aplicar y se muestran solo los conteos basicos): la pantalla pinta
 * «no disponible» en ese bloque en vez de romperse.
 */
export interface PlatformStats {
  generatedAt: string;
  /** true = la RPC no existe y solo hay conteos basicos. */
  partial: boolean;
  users: { total: number; new7d: number | null; new30d: number | null; byRole: Record<string, number> | null; byPlan: Record<string, number> | null } | null;
  businesses: { total: number; withOwner: number | null; featured: number | null; withoutReviews: number | null; new30d: number | null; byPlan: Record<string, number> | null } | null;
  reviews: {
    published: number; pending: number; new7d: number | null; new30d: number | null;
    oldestPending: string | null; avgRating: number | null;
    ratingDistribution: Record<string, number> | null; bySource: Record<string, number> | null;
  } | null;
  subscriptions: { byStatus: Record<string, number>; cancelAtPeriodEnd: number; pastDue: number; paidByPlan: Record<string, number> } | null;
  requests: { claimsOpen: number; bugsOpen: number; appealsOpen: number } | null;
  scraping: { queuePending: number; queueFailed: number; queueScheduled: number; queueCompleted: number; sessionsRunning: number | null; lastSessionAt: string | null } | null;
  trends: { weekStart: string; reviews: number; signups: number }[] | null;
  top: { byReviews: PlatformTopBusiness[]; byRating: PlatformTopBusiness[]; minReviews: number } | null;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const countMap = (v: unknown): Record<string, number> | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v as Record<string, unknown>)) out[k] = num(n);
  return out;
};
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Convierte el jsonb de admin_platform_stats en un objeto tipado y sin sorpresas. */
export const normalizePlatformStats = (raw: any): PlatformStats => {
  const r = isObj(raw) ? raw : {};
  const topList = (v: unknown): PlatformTopBusiness[] =>
    Array.isArray(v)
      ? v.filter(isObj).map(b => ({ id: String(b.id), name: String(b.name ?? ''), slug: typeof b.slug === 'string' && b.slug ? b.slug : null, country: b.country ?? null, reviews: num(b.reviews), avgRating: num(b.avg_rating) }))
      : [];
  return {
    generatedAt: typeof r.generated_at === 'string' ? r.generated_at : new Date().toISOString(),
    partial: false,
    users: isObj(r.users) ? {
      total: num(r.users.total), new7d: numOrNull(r.users.new_7d), new30d: numOrNull(r.users.new_30d),
      byRole: countMap(r.users.by_role), byPlan: countMap(r.users.by_plan),
    } : null,
    businesses: isObj(r.businesses) ? {
      total: num(r.businesses.total), withOwner: numOrNull(r.businesses.with_owner), featured: numOrNull(r.businesses.featured),
      withoutReviews: numOrNull(r.businesses.without_reviews), new30d: numOrNull(r.businesses.new_30d), byPlan: countMap(r.businesses.by_plan),
    } : null,
    reviews: isObj(r.reviews) ? {
      published: num(r.reviews.published), pending: num(r.reviews.pending),
      new7d: numOrNull(r.reviews.new_7d), new30d: numOrNull(r.reviews.new_30d),
      oldestPending: typeof r.reviews.oldest_pending === 'string' ? r.reviews.oldest_pending : null,
      avgRating: numOrNull(r.reviews.avg_rating),
      ratingDistribution: countMap(r.reviews.rating_distribution), bySource: countMap(r.reviews.by_source),
    } : null,
    subscriptions: isObj(r.subscriptions) ? {
      byStatus: countMap(r.subscriptions.by_status) ?? {}, cancelAtPeriodEnd: num(r.subscriptions.cancel_at_period_end),
      pastDue: num(r.subscriptions.past_due), paidByPlan: countMap(r.subscriptions.paid_by_plan) ?? {},
    } : null,
    requests: isObj(r.requests) ? {
      claimsOpen: num(r.requests.claims_open), bugsOpen: num(r.requests.bugs_open), appealsOpen: num(r.requests.appeals_open),
    } : null,
    scraping: isObj(r.scraping) ? {
      queuePending: num(r.scraping.queue_pending), queueFailed: num(r.scraping.queue_failed),
      queueScheduled: num(r.scraping.queue_scheduled), queueCompleted: num(r.scraping.queue_completed),
      sessionsRunning: numOrNull(r.scraping.sessions_running),
      lastSessionAt: typeof r.scraping.last_session_at === 'string' ? r.scraping.last_session_at : null,
    } : null,
    trends: Array.isArray(r.trends)
      ? r.trends.filter(isObj).map(w => ({ weekStart: String(w.week_start), reviews: num(w.reviews), signups: num(w.signups) }))
      : null,
    top: isObj(r.top) ? { byReviews: topList(r.top.by_reviews), byRating: topList(r.top.by_rating), minReviews: num(r.top.min_reviews_for_rating) || 5 } : null,
  };
};

/**
 * Lee admin_platform_stats(). Si la funcion aun no esta en la base (migracion
 * sin aplicar: PGRST202 / 42883 / 404) cae a unos conteos basicos con las
 * tablas que el admin ya lee por RLS, marcando `partial`. Cualquier otro error
 * se lanza.
 */
export const getAdminPlatformStats = async (): Promise<PlatformStats> => {
  const { data, error } = await supabase.rpc('admin_platform_stats');
  if (!error) return normalizePlatformStats(data);

  const e = error as { code?: string; message?: string; status?: number };
  const funcionAusente = e.code === 'PGRST202' || e.code === '42883' || e.status === 404
    || /admin_platform_stats/.test(e.message || '') && /(could not find|does not exist|not found)/i.test(e.message || '');
  if (!funcionAusente) throw error;

  const head = (table: string, build?: (q: any) => any) => {
    const q = supabase.from(table).select('*', { count: 'exact', head: true });
    return build ? build(q) : q;
  };
  const dia = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
  const [users, users7, users30, biz, published, pending, claims, bugs, appeals] = await Promise.all([
    head('profiles'),
    head('profiles', q => q.gte('created_at', dia(7))),
    head('profiles', q => q.gte('created_at', dia(30))),
    head('businesses'),
    head('reviews', q => q.eq('status', 'approved').lte('created_at', new Date().toISOString())),
    head('reviews', q => q.eq('status', 'pending')),
    head('claims', q => q.in('status', ['pending', 'in_review'])),
    head('bug_reports', q => q.in('status', ['open', 'in_progress'])),
    head('review_appeals', q => q.eq('status', 'pending')),
  ]);
  const fallo = [users, biz, published, pending].find(r => r.error);
  if (fallo?.error) throw fallo.error;
  return {
    generatedAt: new Date().toISOString(),
    partial: true,
    users: { total: users.count ?? 0, new7d: users7.error ? null : users7.count ?? 0, new30d: users30.error ? null : users30.count ?? 0, byRole: null, byPlan: null },
    businesses: { total: biz.count ?? 0, withOwner: null, featured: null, withoutReviews: null, new30d: null, byPlan: null },
    reviews: { published: published.count ?? 0, pending: pending.count ?? 0, new7d: null, new30d: null, oldestPending: null, avgRating: null, ratingDistribution: null, bySource: null },
    subscriptions: null,
    requests: claims.error || bugs.error || appeals.error ? null : { claimsOpen: claims.count ?? 0, bugsOpen: bugs.count ?? 0, appealsOpen: appeals.count ?? 0 },
    scraping: null,
    trends: null,
    top: null,
  };
};

// ==================== PORTADA DEL PANEL DE ADMIN (colas de trabajo) ====================

export type OverviewReviewFilter = 'all' | 'late' | 'low' | 'image';

export interface OverviewBusinessRef {
  name: string | null;
  country: string | null;
  logoUrl: string | null;
  logoTone: LogoTone | null;
}
export interface OverviewReview {
  id: string;
  rating: number;
  title: string;
  /** Hasta 300 caracteres, con «…» si el texto era mas largo. */
  excerpt: string;
  since: string;
  images: number;
  business: OverviewBusinessRef;
  category: string | null;
  author: string | null;
}
export interface OverviewClaim { id: string; since: string; business: OverviewBusinessRef; claimant: string | null }
export interface OverviewAppeal { id: string; since: string; business: OverviewBusinessRef; reason: string }
export interface OverviewBug { id: string; since: string; title: string; pageUrl: string | null; mobile: boolean | null }
export interface OverviewPastDue { id: string; since: string | null; status: string; plan: string | null; user: string | null; username: string | null }
export interface OverviewPair { current: number; previous: number }

export interface AdminOverview {
  generatedAt: string;
  reviews: {
    pending: number;
    oldest: string | null;
    counts: Record<OverviewReviewFilter, number>;
    items: Record<OverviewReviewFilter, OverviewReview[]>;
  };
  claims: { open: number; oldest: string | null; items: OverviewClaim[] };
  appeals: { open: number; oldest: string | null; items: OverviewAppeal[] };
  bugs: { open: number; oldest: string | null; items: OverviewBug[] };
  pastDue: { count: number; oldest: string | null; items: OverviewPastDue[] };
  week: {
    reviews: OverviewPair;
    users: OverviewPair;
    businesses: OverviewPair;
    avgRating: { current: number | null; previous: number | null };
  };
  totals: {
    users: number;
    businesses: number;
    businessesWithOwner: number;
    businessesWithoutReviews: number;
    reviewsPublished: number;
    /** Lo que borra «Eliminar empresas vacias» (businesses_without_reviews). */
    emptyBusinesses: number;
  };
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const idOf = (v: unknown): string => String(v ?? '');
const businessRef = (o: Record<string, any>): OverviewBusinessRef => ({
  name: str(o.business_name),
  country: str(o.business_country),
  logoUrl: str(o.business_logo_url),
  logoTone: o.business_logo_tone === 'light' || o.business_logo_tone === 'dark' ? o.business_logo_tone : null,
});
const asList = <T,>(v: unknown, map: (o: Record<string, any>) => T): T[] => (Array.isArray(v) ? v.filter(isObj).map(map) : []);
const pair = (v: unknown): OverviewPair => (isObj(v) ? { current: num(v.this), previous: num(v.prev) } : { current: 0, previous: 0 });
const ELLIPSIS_AT = 300;
const clip = (v: unknown, max: number): string => {
  const s = typeof v === 'string' ? v : '';
  return s.length > max ? `${s.slice(0, max).trimEnd()}…` : s;
};

/** Convierte el jsonb de admin_dashboard_overview en un objeto tipado y sin sorpresas. */
export const normalizeAdminOverview = (raw: any): AdminOverview => {
  const r = isObj(raw) ? raw : {};
  const rv = isObj(r.reviews) ? r.reviews : {};
  const counts = isObj(rv.counts) ? rv.counts : {};
  const items = isObj(rv.items) ? rv.items : {};
  const reviewItem = (o: Record<string, any>): OverviewReview => ({
    id: idOf(o.id),
    rating: Math.min(5, Math.max(0, num(o.rating))),
    title: clip(o.title, 200),
    excerpt: clip(o.excerpt, ELLIPSIS_AT),
    since: String(o.since ?? ''),
    images: num(o.images),
    business: businessRef(o),
    category: str(o.business_category),
    author: str(o.author),
  });
  const block = (v: unknown) => (isObj(v) ? v : {});
  const claims = block(r.claims), appeals = block(r.appeals), bugs = block(r.bugs), due = block(r.past_due);
  const week = block(r.week), totals = block(r.totals);
  const avg = block(week.avg_rating);
  return {
    generatedAt: typeof r.generated_at === 'string' ? r.generated_at : new Date().toISOString(),
    reviews: {
      pending: num(rv.pending),
      oldest: str(rv.oldest_pending),
      counts: { all: num(counts.all), late: num(counts.late), low: num(counts.low), image: num(counts.image) },
      items: {
        all: asList(items.all, reviewItem), late: asList(items.late, reviewItem),
        low: asList(items.low, reviewItem), image: asList(items.image, reviewItem),
      },
    },
    claims: {
      open: num(claims.open), oldest: str(claims.oldest),
      items: asList(claims.items, o => ({ id: idOf(o.id), since: String(o.since ?? ''), business: businessRef(o), claimant: str(o.claimant) })),
    },
    appeals: {
      open: num(appeals.open), oldest: str(appeals.oldest),
      items: asList(appeals.items, o => ({ id: idOf(o.id), since: String(o.since ?? ''), business: businessRef(o), reason: clip(o.reason, 160) })),
    },
    bugs: {
      open: num(bugs.open), oldest: str(bugs.oldest),
      items: asList(bugs.items, o => ({ id: idOf(o.id), since: String(o.since ?? ''), title: clip(o.title, 160), pageUrl: str(o.page_url), mobile: typeof o.mobile === 'boolean' ? o.mobile : null })),
    },
    pastDue: {
      count: num(due.count), oldest: str(due.oldest),
      items: asList(due.items, o => ({ id: idOf(o.id), since: str(o.since), status: String(o.status ?? 'past_due'), plan: str(o.plan), user: str(o.user), username: str(o.username) })),
    },
    week: {
      reviews: pair(week.reviews), users: pair(week.users), businesses: pair(week.businesses),
      avgRating: { current: numOrNull(avg.this), previous: numOrNull(avg.prev) },
    },
    totals: {
      users: num(totals.users), businesses: num(totals.businesses),
      businessesWithOwner: num(totals.businesses_with_owner), businessesWithoutReviews: num(totals.businesses_without_reviews),
      reviewsPublished: num(totals.reviews_published), emptyBusinesses: num(totals.empty_businesses),
    },
  };
};

/** Error de getAdminDashboardOverview cuando la funcion de la base de datos aun no esta aplicada. */
export class AdminOverviewMissingError extends Error {
  constructor() {
    super('Falta la función admin_dashboard_overview en la base de datos.');
    this.name = 'AdminOverviewMissingError';
  }
}

/**
 * Lee admin_dashboard_overview(): las colas de trabajo con sus 5 primeros
 * elementos, la semana actual frente a la anterior y los totales, en UNA
 * llamada. Si la funcion no esta (migracion sin aplicar: PGRST202 / 42883 /
 * 404) lanza AdminOverviewMissingError; cualquier otro error se relanza tal cual.
 */
const pedirAdminDashboardOverview = async (): Promise<AdminOverview> => {
  const { data, error } = await supabase.rpc('admin_dashboard_overview');
  if (!error) return normalizeAdminOverview(data);
  const e = error as { code?: string; message?: string; status?: number };
  const ausente = e.code === 'PGRST202' || e.code === '42883' || e.status === 404
    || (/admin_dashboard_overview/.test(e.message || '') && /(could not find|does not exist|not found)/i.test(e.message || ''));
  if (ausente) throw new AdminOverviewMissingError();
  throw error;
};

export const deleteBusinessesWithoutReviews = async () => {
  // OJO: esta funcion borra. La version anterior deducia que empresas tienen
  // resenas leyendo la tabla entera desde el cliente:
  //
  //     .from('reviews').select('business_id')   -> PostgREST corta en 1.000
  //
  // Con 48.654 resenas esas 1.000 filas pertenecian a solo 15 empresas, y el
  // DELETE se lanzaba contra todo lo que no estuviera en esa lista: 1.003 de
  // 1.018 empresas, arrastrando sus resenas por ON DELETE CASCADE. Ahora la
  // lista de empresas vacias se calcula en Postgres, donde no hay tope, y el
  // borrado va contra ids explicitos en vez de contra una negacion.
  const { data, error } = await supabase.rpc('businesses_without_reviews');
  if (error) throw error;

  const ids = (data || []).map((b: { id: string }) => b.id);
  if (ids.length === 0) return 0;

  // Red de seguridad: si alguna vez la lista abarcase casi todo el catalogo
  // seria senal de que el calculo volvio a romperse. Antes de borrar, aborta.
  const { count: totalBusinesses, error: countError } = await supabase
    .from('businesses')
    .select('*', { count: 'exact', head: true });
  if (countError) throw countError;

  if (totalBusinesses && ids.length > totalBusinesses * 0.5) {
    throw new Error(
      `Operacion abortada: se iban a borrar ${ids.length} de ${totalBusinesses} empresas. ` +
      `Revisa businesses_without_reviews antes de continuar.`
    );
  }

  const { error: deleteError } = await supabase
    .from('businesses')
    .delete()
    .in('id', ids);
  if (deleteError) throw deleteError;

  return ids.length;
};

export const getAdminBugReports = async (status?: string) => {
  console.log('getAdminBugReports called with status:', status);
  let query = supabase
    .from('bug_reports')
    .select('*')
    .order('created_at', { ascending: false });

  if (status) {
    console.log('Filtering by status:', status);
    query = query.eq('status', status);
  }

  const { data, error } = await query;
  console.log('Bug reports query result:', { data, error, count: data?.length });
  if (error) throw error;
  return attachProfiles(data || [], 'id, name, username');
};

export const updateBugReport = async (bugId: string, updates: any) => {
  const { data, error } = await supabase
    .from('bug_reports')
    .update(updates)
    .eq('id', bugId)
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const getAdminClaims = async (options?: { status?: string }) => {
  let query = supabase
    .from('claims')
    .select(`
      *,
      businesses(name, country, owner_id),
      profiles!claims_user_id_fkey(name, username)
    `)
    .order('created_at', { ascending: false });

  if (options?.status && options.status !== 'all') {
    query = query.eq('status', options.status);
  }

  const { data, error } = await query;
  if (error) throw error;
  return data || [];
};

export interface ClaimOwnerInfo {
  id: string;
  name: string | null;
  username: string | null;
  email: string | null;
}

// Dueno actual de una empresa, para que el admin lo vea antes de aprobar una
// reclamacion que se la quitaria. El correo solo lo da admin_list_users (profiles
// no lo tiene): mejor esfuerzo; si no aparece se ensena nombre y @usuario.
export const getClaimCurrentOwner = async (ownerId: string): Promise<ClaimOwnerInfo> => {
  const { data: perfil, error } = await supabase
    .from('profiles')
    .select('id, name, username')
    .eq('id', ownerId)
    .maybeSingle();
  if (error) throw error;
  const info: ClaimOwnerInfo = {
    id: ownerId,
    name: perfil?.name ?? null,
    username: perfil?.username ?? null,
    email: null,
  };
  const termino = (perfil?.username || perfil?.name || '').replace(/[%_\\]/g, '\\$&');
  if (termino) {
    try {
      const { data } = await supabase.rpc('admin_list_users', { p_search: termino, p_role: null, p_limit: 50, p_offset: 0 });
      const fila = ((data || []) as any[]).find(u => u.id === ownerId);
      info.email = fila?.email ?? null;
    } catch {
      // sin correo: no bloquea la revision
    }
  }
  return info;
};

/**
 * Resuelve una reclamacion. Al aprobar sobre una empresa que YA tiene otro
 * dueno hay que pasar `confirmReplaceOwner: true` (el admin lo confirma en el
 * modal); sin eso se rechaza, para que el traspaso nunca sea silencioso. El
 * dueno anterior queda anotado en las notas de la reclamacion.
 */
export const resolveClaim = async (
  claimId: number,
  status: string,
  adminNotes: string,
  opts: { confirmReplaceOwner?: boolean } = {}
) => {
  const { data: { user } } = await supabase.auth.getUser();

  // Primero obtener el claim para saber el business_id y user_id
  const { data: claim, error: claimError } = await supabase
    .from('claims')
    .select('business_id, user_id')
    .eq('id', claimId)
    .single();

  if (claimError) throw claimError;

  let notasFinales = adminNotes;

  // Si se aprueba, asignar la empresa al usuario y actualizar su rol
  if (status === 'approved' && claim) {
    // 0. Dueno actual: se lee ahora (el del modal pudo cambiar entre medias).
    const { data: empresa, error: empresaError } = await supabase
      .from('businesses')
      .select('owner_id')
      .eq('id', claim.business_id)
      .single();
    if (empresaError) throw empresaError;

    const duenoPrevio: string | null = empresa?.owner_id ?? null;
    if (duenoPrevio && duenoPrevio !== claim.user_id) {
      if (!opts.confirmReplaceOwner) {
        throw new Error('OWNER_CONFIRM_REQUIRED');
      }
      const previo = await getClaimCurrentOwner(duenoPrevio).catch(() => null);
      const quien = previo
        ? `${previo.name || 'sin nombre'}${previo.username ? ` (@${previo.username})` : ''}${previo.email ? ` <${previo.email}>` : ''}`
        : 'desconocido';
      const nota = `[Dueño anterior: ${quien}, id ${duenoPrevio}]`;
      notasFinales = adminNotes ? `${adminNotes}\n${nota}` : nota;
    }

    // 1. Asignar la empresa al usuario. El UPDATE exige que el dueno siga siendo
    // el que se ha visto: si cambio entre medias, 0 filas y error claro.
    let asignar = supabase
      .from('businesses')
      .update({ owner_id: claim.user_id })
      .eq('id', claim.business_id);
    asignar = duenoPrevio ? asignar.eq('owner_id', duenoPrevio) : asignar.is('owner_id', null);
    const { data: updateData, error: updateError } = await asignar.select('id, owner_id');

    if (updateError) throw updateError;
    if (!updateData || updateData.length === 0) {
      throw new Error('No se pudo asignar la empresa: su dueño ha cambiado mientras la revisabas, o faltan permisos. Recarga la lista y vuelve a revisarla.');
    }

    // 2. Actualizar el rol del usuario a business_owner para que pueda acceder al dashboard.
    // Solo si es un usuario normal: un admin que reclama una empresa conserva su
    // rol (antes pasaba a business_owner y perdia el acceso al panel; mismo
    // criterio que upgrade_user_to_business_owner, migracion 20260924240000).
    const { data: claimantProfile, error: claimantError } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', claim.user_id)
      .single();
    if (claimantError) throw claimantError;

    if (claimantProfile?.role === 'authenticated') {
      const { error: roleError } = await supabase
        .from('profiles')
        .update({ role: 'business_owner' })
        .eq('id', claim.user_id);

      if (roleError) throw roleError;
    }
  }

  // Actualizar el claim
  const { data, error } = await supabase
    .from('claims')
    .update({
      status,
      admin_notes: notasFinales,
      resolved_at: new Date().toISOString(),
      resolved_by: user?.id || null
    })
    .eq('id', claimId)
    .select()
    .single();

  if (error) throw error;
  return data;
};

export const adminCreateBusiness = async (businessData: any) => {
  // Generar slug automáticamente si no viene en los datos y hay nombre
  if (!businessData.slug && businessData.name) {
    businessData.slug = await generateUniqueSlug(businessData.name);
  }

  const { data, error } = await supabase
    .from('businesses')
    .insert([businessData])
    .select()
    .single();
  if (error) throw error;
  return data;
};

export async function getBusinessAnalytics(businessId: string, days: 30 | 90 | 3650) {
  try {
    // Aggregated in Postgres. The previous version pulled every review in the
    // range and computed total, average, response rate, distribution, source
    // split and the time series in JS — so PostgREST's 1000-row cap silently
    // truncated ALL of those metrics for any business above that threshold.
    const { data, error } = await supabase
      .rpc('business_analytics', { p_business_id: businessId, p_days: days });
    if (error) throw error;

    const a: any = data || {};
    const totalReviews = Number(a.totalReviews ?? 0);

    const empty = {
      totalReviews: 0,
      averageRating: 0,
      responseRate: 0,
      ratingDistribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      reviewsBySource: {},
      reviewsOverTime: []
    };
    if (totalReviews === 0) return empty;

    const rd = a.ratingDistribution || {};
    const ratingDistribution: Record<number, number> = {
      1: Number(rd['1'] ?? 0), 2: Number(rd['2'] ?? 0), 3: Number(rd['3'] ?? 0),
      4: Number(rd['4'] ?? 0), 5: Number(rd['5'] ?? 0),
    };

    // The RPC only returns buckets that actually have reviews. Filling the gaps
    // is a presentation decision, so it stays here: for short ranges with enough
    // volume we show every day, otherwise sparse bars become invisible.
    const serie: { date: string; count: number }[] = (a.reviewsOverTime || [])
      .map((p: any) => ({ date: String(p.date), count: Number(p.count) || 0 }));

    let reviewsOverTime = serie;
    if (days <= 90 && totalReviews > 10) {
      const byDate = new Map(serie.map(p => [p.date, p.count]));
      const filled: { date: string; count: number }[] = [];
      const now = new Date();
      const cursor = new Date(now);
      cursor.setDate(cursor.getDate() - days);
      while (cursor <= now) {
        const key = cursor.toISOString().split('T')[0];
        filled.push({ date: key, count: byDate.get(key) || 0 });
        cursor.setDate(cursor.getDate() + 1);
      }
      reviewsOverTime = filled;
    }

    return {
      totalReviews,
      averageRating: Number(a.averageRating ?? 0),
      responseRate: Number(a.responseRate ?? 0),
      ratingDistribution,
      reviewsBySource: (a.reviewsBySource || {}) as Record<string, number>,
      reviewsOverTime
    };
  } catch (error) {
    console.error('Error fetching business analytics:', error);
    throw error;
  }
}

// ==================== SUPPORT FUNCTIONS ====================

/** Si el usuario ya tiene una reclamacion pendiente sobre esa empresa. */
export const hasPendingClaim = async (userId: string, businessId: string): Promise<boolean> => {
  const { count, error } = await supabase
    .from('claims')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('business_id', businessId)
    .eq('status', 'pending');
  if (error) {
    console.error('Error comprobando reclamaciones pendientes:', error);
    return false;
  }
  return (count ?? 0) > 0;
};

export const createClaim = async (claimData: any) => {
  const { data, error } = await supabase
    .from('claims')
    .insert([claimData])
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const createBugReport = async (bugData: any) => {
  const { data, error } = await supabase
    .from('bug_reports')
    .insert([bugData])
    .select()
    .single();
  if (error) throw error;
  return data;
};

// Correo de aviso al usuario (Edge Function send-notification-email, solo
// admin). Complementa el aviso de la campana; si el envio falla (p. ej. Make
// sin configurar) no se interrumpe nada: la campana ya avisa.
export const sendNotificationEmail = async (payload: { kind: 'support_reply'; ticketId: number } | { kind: 'review_published'; reviewId: string | number }) => {
  try {
    const { error } = await supabase.functions.invoke('send-notification-email', { body: payload });
    if (error) console.warn('send-notification-email:', error.message);
  } catch (err) {
    console.warn('send-notification-email:', err);
  }
};

// Formulario de contacto (no es soporte): cualquiera escribe, solo el admin lee
// (migracion 20260929120000). Sin .select(): el visitante no puede leer la fila.
export const CONTACT_KINDS = ['contact', 'careers', 'press', 'partnership'] as const;
export type ContactKind = typeof CONTACT_KINDS[number];
export interface ContactMessage {
  id: number;
  created_at: string;
  kind: ContactKind;
  name: string;
  email: string;
  message: string;
  status: 'new' | 'read' | 'archived';
}

export const sendContactMessage = async (input: { kind: ContactKind; name: string; email: string; message: string }) => {
  const datos = { name: input.name.trim(), email: input.email.trim(), message: input.message.trim() };
  const { error } = await supabase.from('contact_messages').insert({ kind: input.kind, ...datos });
  if (error) {
    if (/contact_rate_limited/.test(error.message || '')) throw new Error('CONTACT_RATE_LIMITED');
    throw error;
  }
  // Avisa al equipo por correo (notify-contact-message). El mensaje ya esta guardado: si el aviso falla no se
  // le dice a la persona que su mensaje no se envio; el equipo lo ve igualmente en /admin/soporte.
  supabase.functions.invoke('notify-contact-message', { body: datos }).then(() => {}, () => {});
};

export const adminListContactMessages = async (status: 'new' | 'read' | 'archived' | 'all' = 'all'): Promise<ContactMessage[]> => {
  let q = supabase.from('contact_messages').select('id, created_at, kind, name, email, message, status').order('created_at', { ascending: false }).limit(200);
  if (status !== 'all') q = q.eq('status', status);
  const { data, error } = await q;
  if (error) throw error;
  return (data || []) as ContactMessage[];
};

// Mensajes de contacto sin leer (los lee el admin en /admin/soporte, pestana «Contacto»): la portada del panel los cuenta.
// ---- Pagos del panel de admin (RPC admin_payments_overview, solo lectura, solo admin) ----
export interface AdminPaymentRow {
  id: string;
  status: string;
  cancelAtPeriodEnd: boolean;
  periodStart: string | null;
  periodEnd: string | null;
  createdAt: string | null;
  endedAt: string | null;
  priceId: string | null;
  /** Importe del precio en la unidad menor (céntimos); null si el precio no está en la BD. */
  amount: number | null;
  currency: string | null;
  interval: string | null;
  productName: string | null;
  userId: string;
  userName: string | null;
  userEmail: string | null;
  plan: string | null;
  trialUntil: string | null;
  stripeCustomerId: string | null;
  businessCount: number;
  businesses: string[];
  /** Ultimo reembolso de esta suscripcion (webhook charge.refunded); null/ausente si no hay. */
  refund?: {
    amount: number;
    currency: string | null;
    full: boolean;
    action: 'recorded' | 'alert' | 'cancelled';
    /** 'refund' (reembolso) o 'dispute' (contracargo); ausente en filas antiguas = reembolso. */
    kind?: 'refund' | 'dispute';
    at: string;
  } | null;
}

export interface AdminPaymentsOverview {
  generatedAt: string;
  rows: AdminPaymentRow[];
}

export class AdminPaymentsMissingError extends Error {
  constructor() {
    super('Falta la función admin_payments_overview en la base de datos.');
    this.name = 'AdminPaymentsMissingError';
  }
}

export const adminPaymentsOverview = async (): Promise<AdminPaymentsOverview> => {
  const { data, error } = await supabase.rpc('admin_payments_overview');
  if (error) {
    const e = error as { code?: string; message?: string; status?: number };
    const ausente = e.code === 'PGRST202' || e.code === '42883' || e.status === 404
      || (/admin_payments_overview/.test(e.message || '') && /(could not find|does not exist|not found)/i.test(e.message || ''));
    if (ausente) throw new AdminPaymentsMissingError();
    throw error;
  }
  const d = (data ?? {}) as { generatedAt?: string; rows?: unknown };
  const rows = (Array.isArray(d.rows) ? d.rows : []) as AdminPaymentRow[];
  return {
    generatedAt: d.generatedAt || new Date().toISOString(),
    rows: rows.map(r => ({ ...r, businesses: Array.isArray(r.businesses) ? r.businesses : [], businessCount: Number(r.businessCount) || 0 })),
  };
};

// --- Ficha de usuario del admin (migración 20261030100000_admin_user_overview) -------------------------------------

/**
 * Progreso real del «Empieza aquí» del Centro de ayuda: cuántas reseñas publicadas, respuestas del dueño e
 * invitaciones enviadas tiene la empresa. Cada cifra es null si no se pudo leer (el paso queda sin marcar,
 * nunca como hecho por error).
 */
export interface HelpCenterProgress { reviews: number | null; responses: number | null; invitations: number | null }

export const getHelpCenterProgress = async (businessId: string): Promise<HelpCenterProgress> => {
  const contar = async (consulta: PromiseLike<{ count: number | null; error: unknown }>): Promise<number | null> => {
    try {
      const { count, error } = await consulta;
      return error ? null : (count ?? 0);
    } catch { return null; }
  };
  const [reviews, responses, invitations] = await Promise.all([
    contar(supabase.from('reviews').select('id', { count: 'exact', head: true }).eq('business_id', businessId).eq('status', 'approved')),
    contar(supabase.from('review_responses').select('id, reviews!inner(business_id)', { count: 'exact', head: true }).eq('reviews.business_id', businessId)),
    contar(supabase.from('review_invitations').select('id', { count: 'exact', head: true }).eq('business_id', businessId)),
  ]);
  return { reviews, responses, invitations };
};

/** Perfil de un usuario (plan, créditos, prueba) para que un admin vea el panel de empresa tal como lo ve su dueño. */
export const getProfileForAdminView = async (userId: string) => {
  const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
  if (error) throw error;
  return data;
};

export class AdminUserOverviewMissingError extends Error {
  constructor() {
    super('admin_user_overview no está aplicada en la base de datos.');
    this.name = 'AdminUserOverviewMissingError';
  }
}

export interface AdminUserOverview {
  generatedAt: string;
  account: {
    id: string;
    name: string | null;
    username: string | null;
    email: string | null;
    role: 'authenticated' | 'business_owner' | 'admin';
    plan: string | null;
    billing_cycle: string | null;
    plan_expires_at: string | null;
    trial_full_access_until: string | null;
    avatar_url: string | null;
    created_at: string | null;
    last_sign_in_at: string | null;
    email_confirmed: boolean;
    provider: string | null;
    preferred_language: string | null;
    preferred_country: string | null;
    ai_credits_used: number | null;
    ai_credit_limit: number | null;
    business_limit: number | null;
    stripe_customer_id: string | null;
  };
  counts: {
    reviews_total: number; reviews_approved: number; reviews_pending: number; reviews_rejected: number;
    businesses: number; tickets: number; bugs: number; claims: number; appeals: number;
    likes_received: number; dislikes_received: number; votes_given_helpful: number; votes_given_not_helpful: number;
  };
  reviews: Array<{
    id: number; business_id: string; business_name: string | null; business_slug: string | null; business_country: string | null;
    rating: number; title: string | null; text: string; status: 'pending' | 'approved' | 'rejected';
    rejection_reason: string | null; source: string | null; helpful_votes: number; not_helpful_votes: number;
    created_at: string; published_at: string | null;
  }>;
  votes: Array<{
    id: number; review_id: number; is_helpful: boolean; review_title: string | null; review_rating: number | null;
    review_status: string | null; business_id: string | null; business_name: string | null; business_slug: string | null;
    business_country: string | null; created_at: string;
  }>;
  businesses: Array<{
    id: string; name: string; slug: string | null; country: string | null; category: string | null; logo_url: string | null;
    is_featured: boolean | null; created_at: string; reviews_approved: number; reviews_pending: number;
    avg_rating: number | null; invitations_sent: number;
  }>;
  subscriptions: Array<{
    id: string; status: string; price_id: string | null; cancel_at_period_end: boolean | null; created: string | null;
    current_period_end: string | null; trial_end: string | null; canceled_at: string | null;
  }>;
  tickets: Array<{ id: number; type: string | null; subject: string; status: string; created_at: string }>;
  bugs: Array<{ id: number | string; title: string | null; description: string; status: string | null; created_at: string }>;
  claims: Array<{ id: number; business_id: string; business_name: string | null; business_slug: string | null; status: string; created_at: string }>;
  appeals: Array<{ id: number; review_id: number; review_title: string | null; status: string | null; created_at: string }>;
}

export const adminUserOverview = async (userId: string): Promise<AdminUserOverview> => {
  const { data, error } = await supabase.rpc('admin_user_overview', { p_user_id: userId });
  if (error) {
    const e = error as { code?: string; message?: string; status?: number };
    const ausente = e.code === 'PGRST202' || e.code === '42883' || e.status === 404
      || (/admin_user_overview/.test(e.message || '') && /(could not find|does not exist|not found)/i.test(e.message || ''));
    if (ausente) throw new AdminUserOverviewMissingError();
    throw error;
  }
  const d = (data ?? {}) as Partial<AdminUserOverview>;
  const arr = <T,>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : []);
  return {
    generatedAt: d.generatedAt || new Date().toISOString(),
    account: d.account as AdminUserOverview['account'],
    counts: { reviews_total: 0, reviews_approved: 0, reviews_pending: 0, reviews_rejected: 0, businesses: 0, tickets: 0, bugs: 0, claims: 0, appeals: 0, likes_received: 0, dislikes_received: 0, votes_given_helpful: 0, votes_given_not_helpful: 0, ...(d.counts || {}) },
    reviews: arr(d.reviews), votes: arr(d.votes), businesses: arr(d.businesses), subscriptions: arr(d.subscriptions),
    tickets: arr(d.tickets), bugs: arr(d.bugs), claims: arr(d.claims), appeals: arr(d.appeals),
  };
};

export interface AdminUserStats { id: string; reviews_count: number; votes_count: number; businesses_count: number; last_sign_in_at: string | null; provider: string | null }

/** Cifras de los usuarios de la página del listado. Si la función no está aplicada devuelve {} y el listado sigue como antes. */
export const adminUsersStats = async (ids: string[]): Promise<Record<string, AdminUserStats>> => {
  if (!ids.length) return {};
  const { data, error } = await supabase.rpc('admin_users_stats', { p_ids: ids });
  if (error) return {};
  const out: Record<string, AdminUserStats> = {};
  for (const r of (data || []) as any[]) {
    out[r.id] = { id: r.id, reviews_count: Number(r.reviews_count) || 0, votes_count: Number(r.votes_count) || 0, businesses_count: Number(r.businesses_count) || 0, last_sign_in_at: r.last_sign_in_at ?? null, provider: r.provider ?? null };
  }
  return out;
};

const pedirAdminContactNewCount = async (): Promise<number> => {
  const { count, error } = await supabase.from('contact_messages').select('id', { count: 'exact', head: true }).eq('status', 'new');
  if (error) throw error;
  return count || 0;
};

export const adminSetContactMessageStatus = async (id: number, status: 'new' | 'read' | 'archived') => {
  const { error } = await supabase.from('contact_messages').update({ status }).eq('id', id);
  if (error) throw error;
};

// Captura adjunta a un reporte de error: bucket PRIVADO bug_screenshots, en la
// carpeta del usuario (migracion 20260929110000). Devuelve la ruta; el admin
// la ve con una URL firmada (getBugScreenshotUrl).
export const BUG_SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
export const BUG_SCREENSHOT_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export const uploadBugScreenshot = async (userId: string, file: File): Promise<string> => {
  const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
  const path = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await supabase.storage.from('bug_screenshots').upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw error;
  return path;
};

// Solo admin (politica «Admin delete bug screenshots», migracion 3.31).
export const deleteBugScreenshot = async (path: string): Promise<void> => {
  const { error } = await supabase.storage.from('bug_screenshots').remove([path]);
  if (error) throw error;
};

export const getBugScreenshotUrl = async (path: string): Promise<string | null> => {
  const { data, error } = await supabase.storage.from('bug_screenshots').createSignedUrl(path, 60 * 60);
  if (error) return null;
  return data?.signedUrl ?? null;
};

export const createReviewAppeal = async (appealData: any) => {
  const { data, error} = await supabase
    .from('review_appeals')
    .insert([appealData])
    .select()
    .single();
  if (error) throw error;
  return data;
};

// La Edge Function espera { formType, data }. SupportPage la llamaba como
// (formType, data) pero la firma solo tenia un parametro: el body era la cadena
// 'bug' y la funcion respondia 400, asi que ningun aviso llegaba al equipo.
export const sendSupportEmail = async (formType: 'bug' | 'claim' | 'claim_review' | 'ticket', data: Record<string, unknown>) => {
  const { data: result, error } = await supabase.functions.invoke('send-support-email', {
    body: { formType, data },
  });
  if (error) throw error;
  return result;
};

// ==================== SUPPORT TICKETS ====================
// Tablas support_tickets / support_ticket_messages (migracion 20260925110000).
// RLS: cada usuario ve lo suyo; el admin todo. is_staff, autor y estado los
// pone el servidor; el estado solo cambia con support_ticket_set_status().

export const SUPPORT_TICKET_TYPES = ['question', 'account', 'billing', 'business', 'account_deletion', 'review_deletion', 'other'] as const;
export type SupportTicketType = typeof SUPPORT_TICKET_TYPES[number];
// Los que se eligen en el formulario de Soporte: 'review_deletion' solo se abre
// desde la propia resena («Solicitar eliminacion» en el perfil).
export const USER_SELECTABLE_TICKET_TYPES = SUPPORT_TICKET_TYPES.filter(t => t !== 'review_deletion');
export const SUPPORT_TICKET_STATUSES = ['open', 'in_progress', 'waiting_user', 'resolved', 'closed'] as const;
export type SupportTicketStatus = typeof SUPPORT_TICKET_STATUSES[number];
export const SUPPORT_SUBJECT_MAX = 150;
export const SUPPORT_BODY_MAX = 5000;

export interface SupportTicket {
  id: number;
  user_id: string;
  type: SupportTicketType;
  subject: string;
  status: SupportTicketStatus;
  business_id: string | null;
  created_at: string;
  updated_at: string;
  last_message_at: string;
}

export interface SupportTicketMessage {
  id: number;
  ticket_id: number;
  author_id: string | null;
  is_staff: boolean;
  body: string;
  created_at: string;
}

export interface AdminSupportTicketRow extends SupportTicket {
  user_name: string | null;
  user_username: string | null;
  user_email: string | null;
  business_name: string | null;
  message_count: number;
  last_is_staff: boolean | null;
  total_count: number;
}

/** El error de la BD es uno de los nuestros (p. ej. 'support_ticket_rate_limited'). */
export const isSupportError = (error: unknown, code: string) =>
  String((error as { message?: string })?.message || '').includes(code);

export const createSupportTicket = async (input: { type: SupportTicketType; subject: string; body: string; businessId?: string | null }) => {
  const { data, error } = await supabase.rpc('create_support_ticket', {
    p_type: input.type,
    p_subject: input.subject.trim(),
    p_body: input.body.trim(),
    p_business_id: input.businessId || null,
  });
  if (error) throw error;
  return Number(data);
};

export const getMySupportTickets = async (userId: string): Promise<SupportTicket[]> => {
  const { data, error } = await supabase
    .from('support_tickets')
    .select('*')
    .eq('user_id', userId)
    .order('last_message_at', { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data || []) as SupportTicket[];
};

export const getSupportTicket = async (ticketId: number): Promise<SupportTicket | null> => {
  const { data, error } = await supabase
    .from('support_tickets')
    .select('*')
    .eq('id', ticketId)
    .maybeSingle();
  if (error) throw error;
  return (data as SupportTicket) || null;
};

export const getSupportTicketMessages = async (ticketId: number): Promise<SupportTicketMessage[]> => {
  const { data, error } = await supabase
    .from('support_ticket_messages')
    .select('id, ticket_id, author_id, is_staff, body, created_at')
    .eq('ticket_id', ticketId)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw error;
  return (data || []) as SupportTicketMessage[];
};

// Vale para el usuario y para el admin: is_staff lo decide el trigger.
export const replyToSupportTicket = async (ticketId: number, authorId: string, body: string) => {
  const { error } = await supabase
    .from('support_ticket_messages')
    .insert({ ticket_id: ticketId, author_id: authorId, body: body.trim() });
  if (error) throw error;
};

export const setSupportTicketStatus = async (ticketId: number, status: SupportTicketStatus) => {
  const { error } = await supabase.rpc('support_ticket_set_status', { p_ticket_id: ticketId, p_status: status });
  if (error) throw error;
};

export const adminListSupportTickets = async (opts: { status?: string; type?: string; search?: string; limit?: number; offset?: number } = {}) => {
  const { data, error } = await supabase.rpc('admin_list_support_tickets', {
    p_status: opts.status || null,
    p_type: opts.type || null,
    // La RPC usa ILIKE (y un atajo "#123" por numero): se escapan % _ \ para que
    // sean literales; los digitos y el # no cambian.
    p_search: opts.search?.trim().replace(/[%_\\]/g, '\\$&') || null,
    p_limit: opts.limit ?? 25,
    p_offset: opts.offset ?? 0,
  });
  if (error) throw error;
  const rows = (data || []) as AdminSupportTicketRow[];
  return { rows, total: rows.length ? Number(rows[0].total_count) : 0 };
};

const pedirAdminSupportTicketCounts = async (): Promise<Record<SupportTicketStatus, number>> => {
  const { data, error } = await supabase.rpc('admin_support_ticket_counts');
  if (error) throw error;
  const counts = { open: 0, in_progress: 0, waiting_user: 0, resolved: 0, closed: 0 } as Record<SupportTicketStatus, number>;
  for (const row of (data || []) as { status: SupportTicketStatus; n: number }[]) {
    if (row.status in counts) counts[row.status] = Number(row.n);
  }
  return counts;
};

// Tramites de los formularios de siempre (errores, reclamaciones, apelaciones)
// en modo lectura para «Mis solicitudes». Las tres tablas ya dejan al usuario
// leer sus filas (RLS «view own»). Las columnas cambian entre prod y local
// (page_url/url, title...), por eso select('*') y se normaliza aqui. No se
// devuelven admin_notes: son notas internas.
export interface SupportRequestSummary {
  kind: 'bug' | 'claim' | 'appeal';
  id: string;
  status: string;
  created_at: string;
  label: string;
}

export const getMySupportRequests = async (userId: string): Promise<SupportRequestSummary[]> => {
  const [bugs, claims, appeals] = await Promise.all([
    supabase.from('bug_reports').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(20),
    supabase.from('claims').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(20),
    supabase.from('review_appeals').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(20),
  ]);
  const out: SupportRequestSummary[] = [];
  for (const b of (bugs.data || []) as any[]) {
    const texto = String(b.title || b.description || '').split('\n')[0];
    out.push({ kind: 'bug', id: String(b.id), status: String(b.status || 'open'), created_at: b.created_at, label: texto.slice(0, 120) });
  }
  const claimRows = (claims.data || []) as any[];
  const bizIds = [...new Set(claimRows.map(c => c.business_id).filter(Boolean))];
  const bizNames = new Map<string, string>();
  if (bizIds.length) {
    const { data: bizs } = await supabase.from('businesses').select('id, name').in('id', bizIds);
    for (const b of (bizs || []) as any[]) bizNames.set(String(b.id), b.name);
  }
  for (const c of claimRows) {
    out.push({ kind: 'claim', id: String(c.id), status: String(c.status || 'pending'), created_at: c.created_at, label: bizNames.get(String(c.business_id)) || '' });
  }
  for (const a of (appeals.data || []) as any[]) {
    out.push({ kind: 'appeal', id: String(a.id), status: String(a.status || 'pending'), created_at: a.created_at, label: String(a.reason || '').slice(0, 120) });
  }
  return out.sort((x, y) => (y.created_at || '').localeCompare(x.created_at || ''));
};

// ==================== ENTERPRISE FUNCTIONS ====================

export const getEnterpriseUsers = async () => {
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('plan', 'enterprise')
    .order('name');
  if (error) throw error;
  return data || [];
};

export const searchAssignableUsers = async (searchTerm: string) => {
  // Comas, parentesis y comodines rompen o amplian el filtro .or() de PostgREST.
  const limpio = searchTerm.replace(/[,()%_*\\]/g, ' ').trim();
  // Solo comodines o signos: nada que buscar (antes quedaba "%%" y devolvia 20 usuarios cualquiera).
  if (!limpio) return [];
  const { data, error } = await supabase
    .from('profiles')
    .select('id, name, username')
    .or(`name.ilike.%${limpio}%,username.ilike.%${limpio}%`)
    .limit(20);
  if (error) throw error;
  return data || [];
};

// ==================== SCRAPING FUNCTIONS ====================

export interface InstantFullScrapeResult {
  success: boolean;
  business?: any;
  reviews?: any[];
  error?: string;
}

export interface ScrapingSession {
  id: string;
  business_id: string;
  status: string;
  total_reviews: number;
  scraped_reviews: number;
  created_at: string;
  updated_at: string;
}

// La Edge Function import-google-reviews no esta en el repo (puede estar solo
// desplegada). Si no existe responde 404: se traduce a un mensaje claro en vez
// de "Edge Function returned a non-2xx status code".
export const importSerpApiGoogleReviews = async (businessId: string, googleMapsUrl: string) => {
  const { data, error } = await supabase.functions.invoke('import-google-reviews', {
    body: { businessId, googleMapsUrl },
  });
  if (error) {
    const status = (error as any)?.context?.status;
    throw new Error(status === 404
      ? 'La importación de reseñas desde Google no está disponible en este momento.'
      : await functionErrorMessage(error, 'No se pudieron importar las reseñas de Google.'));
  }
  return data;
};

export const getScrapingQueue = async () => {
  const { data, error } = await supabase
    .from('scraping_queue')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
};

/**
 * Mensaje legible de un error de Edge Function. supabase-js lanza siempre
 * "Edge Function returned a non-2xx status code" y deja el cuerpo de la
 * respuesta en error.context; ahi viene el motivo real ({ error | details |
 * message }), que es lo que hay que ensenar al usuario.
 */
export const functionErrorMessage = async (error: any, fallback: string): Promise<string> => {
  try {
    const context = error?.context;
    if (context && typeof context.json === 'function') {
      const body = await context.clone().json();
      const detail = body?.details || body?.error || body?.message;
      if (typeof detail === 'string' && detail.trim()) return detail;
    }
  } catch { /* cuerpo no JSON */ }
  const message = error?.message;
  if (typeof message === 'string' && message && !/non-2xx status code/i.test(message)) return message;
  return fallback;
};

/**
 * Encola busquedas de Google Maps para el scraping. Antes insertaba a mano en
 * scraping_queue (guardando el array de URLs como texto, sin buscar nada) y
 * avisaba "undefined empresas anadidas". La Edge Function start-scraping-search
 * hace la busqueda y encola cada negocio encontrado.
 */
export const startScrapingSearch = async (searchUrls: string[], country: string) => {
  const { data, error } = await supabase.functions.invoke('start-scraping-search', {
    body: { searchUrls, country },
  });
  if (error) throw new Error(await functionErrorMessage(error, 'No se pudo iniciar la búsqueda.'));
  return data as { added_to_queue: number; message?: string };
};

export const deleteScrapingQueueItems = async (ids: string[]) => {
  const { error } = await supabase
    .from('scraping_queue')
    .delete()
    .in('id', ids);
  if (error) throw error;
};

export const updateScrapingQueueItem = async (id: string, updates: any) => {
  const { data, error } = await supabase
    .from('scraping_queue')
    .update(updates)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

/**
 * Importacion completa. La funcion espera { searchUrls, country, maxBusinesses };
 * antes se enviaba { googleMapsUrl } y siempre fallaba. Ademas el error se
 * devolvia como { success: false } sin `errors`, y la pagina se caia al leer
 * errors.length. Ahora un fallo se lanza y la pagina lo muestra como aviso.
 */
export const instantFullScrape = async (
  searchUrls: string[],
  country: string,
  maxBusinesses?: number
): Promise<InstantFullScrapeResult> => {
  const { data, error } = await supabase.functions.invoke('instant-full-scrape', {
    body: { searchUrls, country, maxBusinesses },
  });
  if (error) throw new Error(await functionErrorMessage(error, 'No se pudo completar la importación.'));
  const result = data as InstantFullScrapeResult;
  if (result && (result as any).success === false) {
    throw new Error((result as any).error || 'No se pudo completar la importación.');
  }
  return { ...result, errors: (result as any)?.errors ?? [] } as InstantFullScrapeResult;
};

export const getScrapingSession = async (sessionId: string): Promise<ScrapingSession | null> => {
  const { data, error } = await supabase
    .from('scraping_sessions')
    .select('*')
    .eq('id', sessionId)
    .single();
  if (error) return null;
  return data as ScrapingSession;
};

// ==================== SLUG & URL REDIRECT FUNCTIONS ====================

/**
 * Buscar empresa por slug exacto
 */
export const getBusinessBySlug = async (slug: string) => {
  try {
    const cacheKey = `business_slug_${slug.toLowerCase()}`;
    const cached = getCached<any>(cacheKey);
    if (cached !== null) return cached;

    const { data, error } = await supabase
      .from('businesses')
      .select('*')
      .eq('slug', slug.toLowerCase())
      .maybeSingle();

    if (error) {
      console.error('Error in getBusinessBySlug:', error);
      return null;
    }

    setCache(cacheKey, data);
    return data;
  } catch (error) {
    console.error('Error in getBusinessBySlug:', error);
    return null;
  }
};

/**
 * Generar un slug único para una empresa
 * Si el slug base ya existe, agrega un sufijo numérico
 */
export const generateUniqueSlug = async (businessName: string): Promise<string> => {
  const baseSlug = slugify(businessName);
  if (!baseSlug) return '';

  // Verificar si el slug base está disponible
  const isAvailable = await isSlugAvailable(baseSlug);
  if (isAvailable) return baseSlug;

  // Si no está disponible, buscar un sufijo único
  let counter = 2;
  let newSlug = `${baseSlug}_${counter}`;

  while (!(await isSlugAvailable(newSlug)) && counter < 100) {
    counter++;
    newSlug = `${baseSlug}_${counter}`;
  }

  return newSlug;
};

/**
 * Verificar si un slug está disponible
 */
export const isSlugAvailable = async (slug: string, excludeBusinessId?: string): Promise<boolean> => {
  try {
    let query = supabase
      .from('businesses')
      .select('id')
      .eq('slug', slug.toLowerCase());

    if (excludeBusinessId) {
      query = query.neq('id', excludeBusinessId);
    }

    const { data, error } = await query.maybeSingle();

    if (error) {
      console.error('Error checking slug availability:', error);
      return false;
    }

    // También verificar en redirecciones
    const { data: redirectData } = await supabase
      .from('url_redirects')
      .select('id')
      .eq('old_slug', slug.toLowerCase())
      .maybeSingle();

    return !data && !redirectData;
  } catch (error) {
    console.error('Error in isSlugAvailable:', error);
    return false;
  }
};

/**
 * Actualizar slug de empresa y opcionalmente crear redirección
 */
export const updateBusinessSlug = async (
  businessId: string,
  newSlug: string,
  createRedirect: boolean = true,
  originalUrlSlug?: string // URL original exacta para la redirección (con caracteres especiales)
): Promise<{ success: boolean; error?: string }> => {
  try {
    // Obtener el slug actual
    const { data: currentBusiness } = await supabase
      .from('businesses')
      .select('slug, name')
      .eq('id', businessId)
      .single();

    // Usar la URL original si se proporciona explícitamente
    // Esto permite crear redirecciones desde URLs con caracteres especiales
    // aunque el negocio ya tenga un slug limpio guardado
    const oldSlug = originalUrlSlug || currentBusiness?.slug || currentBusiness?.name?.replace(/ /g, '_');

    // Para la comparación, necesitamos decodificar la URL si está encoded
    // para evitar comparar "Cerrajeros%20Madrid" con "cerrajeros_madrid"
    const decodedOldSlug = oldSlug ? decodeURIComponent(oldSlug).replace(/ /g, '_') : null;

    // Verificar disponibilidad del nuevo slug
    const available = await isSlugAvailable(newSlug, businessId);
    if (!available) {
      return { success: false, error: 'El slug ya está en uso' };
    }

    // Actualizar el slug
    const { error: updateError } = await supabase
      .from('businesses')
      .update({ slug: newSlug.toLowerCase() })
      .eq('id', businessId);

    if (updateError) {
      return { success: false, error: updateError.message };
    }

    // Crear redirección si se solicita y hay un slug anterior diferente
    // Comparamos el oldSlug original (que puede tener caracteres especiales/encoded)
    // con el newSlug normalizado. Si son diferentes, creamos la redirección.
    // Esto permite crear redirecciones desde URLs como "Cerrajeros%C3%A1" a "cerrajeros"
    const slugsAreDifferent = oldSlug !== newSlug && oldSlug !== newSlug.toLowerCase();

    if (createRedirect && oldSlug && slugsAreDifferent) {
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.log('[updateBusinessSlug] ✅ Intentando crear redirección:', {
        businessId,
        oldSlug,
        newSlug,
        createRedirect,
        slugsAreDifferent,
        conditionMet: true
      });
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

      // Verificar si ya existe una redirección para ESTA EMPRESA con ese old_slug
      // La verificación debe ser por business_id + old_slug, no solo old_slug
      const { data: exactMatch } = await supabase
        .from('url_redirects')
        .select('id')
        .eq('business_id', businessId)
        .eq('old_slug', oldSlug)
        .maybeSingle();

      let existingRedirect = exactMatch;

      // Si no hay match exacto, buscar con case-insensitive para esta empresa
      if (!existingRedirect && oldSlug !== oldSlug.toLowerCase()) {
        const { data: caseInsensitiveMatch } = await supabase
          .from('url_redirects')
          .select('id')
          .eq('business_id', businessId)
          .eq('old_slug', oldSlug.toLowerCase())
          .maybeSingle();

        existingRedirect = caseInsensitiveMatch;
      }

      if (!existingRedirect) {
        console.log('[updateBusinessSlug] 🔄 Creando nueva redirección...');
        // Admin-only flow; policy "Only admins can manage redirects" allows this
        // via the regular client when caller is admin.
        const { data: insertedData, error: insertError } = await supabase
          .from('url_redirects')
          .insert({
            old_slug: oldSlug, // Sin .toLowerCase() - mantener original
            business_id: businessId,
            hits: 0
          })
          .select();

        if (insertError) {
          console.error('❌ [updateBusinessSlug] ERROR al crear redirección:', {
            error: insertError,
            message: insertError.message,
            details: insertError.details,
            hint: insertError.hint,
            code: insertError.code
          });

          // Si el error es de RLS, mostrar mensaje específico
          if (insertError.code === '42501' || insertError.message?.includes('row-level security')) {
            console.error('🔒 ERROR RLS: necesitas iniciar sesión como admin para gestionar redirecciones.');
            return { success: false, error: 'Error de permisos al crear redirección. Contacta al administrador.' };
          }
          return { success: false, error: `Error al crear redirección: ${insertError.message}` };
        } else {
          console.log('✅ [updateBusinessSlug] Redirección creada EXITOSAMENTE:', insertedData);
        }
      } else {
        console.log('⏭️ [updateBusinessSlug] Redirección ya existe, saltando:', existingRedirect);
      }
      // Nota: Si la redirección ya existe para esta empresa, no la duplicamos
    } else {
      console.log('[updateBusinessSlug] No se creará redirección:', {
        createRedirect,
        hasOldSlug: !!oldSlug,
        oldSlug,
        newSlug,
        slugsAreDifferent: oldSlug !== newSlug && oldSlug !== newSlug.toLowerCase()
      });
    }

    // Limpiar caché
    clearCache('business_');

    return { success: true };
  } catch (error: any) {
    console.error('Error in updateBusinessSlug:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Eliminar el slug de una empresa (vuelve a usar URL basada en nombre)
 * Útil cuando quieres deshacer una redirección y que la URL original funcione
 */
export const removeBusinessSlug = async (businessId: string): Promise<{ success: boolean; error?: string }> => {
  try {
    const { error: updateError } = await supabase
      .from('businesses')
      .update({ slug: null })
      .eq('id', businessId);

    if (updateError) {
      return { success: false, error: updateError.message };
    }

    // Limpiar caché
    clearCache('business_');

    return { success: true };
  } catch (error: any) {
    console.error('Error in removeBusinessSlug:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Buscar redirección por slug antiguo
 * Busca tanto la URL exacta como versión case-insensitive
 */
export const getRedirectByOldSlug = async (oldSlug: string): Promise<{ business_id: string; new_slug: string } | null> => {
  try {
    // Primero intentar búsqueda exacta, luego case-insensitive
    let redirect = null;

    // 1. Búsqueda exacta
    const { data: exactMatch } = await supabase
      .from('url_redirects')
      .select('business_id, old_slug')
      .eq('old_slug', oldSlug)
      .maybeSingle();

    if (exactMatch) {
      redirect = exactMatch;
    } else {
      // 2. Búsqueda case-insensitive (ilike)
      const { data: insensitiveMatch } = await supabase
        .from('url_redirects')
        .select('business_id, old_slug')
        .ilike('old_slug', oldSlug)
        .maybeSingle();

      redirect = insensitiveMatch;
    }

    if (!redirect) return null;

    // Obtener el nuevo slug de la empresa
    const { data: business } = await supabase
      .from('businesses')
      .select('slug, name')
      .eq('id', redirect.business_id)
      .single();

    if (!business) return null;

    // Incrementar hits en background (no esperar)
    incrementRedirectHits(redirect.old_slug);

    return {
      business_id: redirect.business_id,
      new_slug: business.slug || business.name?.replace(/ /g, '_') || ''
    };
  } catch (error) {
    console.error('Error in getRedirectByOldSlug:', error);
    return null;
  }
};

/**
 * Incrementar contador de hits de redirección
 */
export const incrementRedirectHits = async (oldSlug: string): Promise<void> => {
  // RPC SECURITY DEFINER (migracion 20260923200000). El antiguo "fallback" de
  // UPDATE directo no se ejecutaba nunca (rpc() no lanza) y un anonimo no puede
  // actualizar url_redirects. Contar visitas no es critico: sin reintentos.
  const { error } = await supabase.rpc('increment_redirect_hits', { slug_param: oldSlug.toLowerCase() });
  if (error) console.warn('increment_redirect_hits:', error.message);
};

/**
 * Obtener todas las redirecciones (para admin).
 * Admin-only flow; covered by "Only admins can manage redirects" policy.
 */
export const getUrlRedirects = async () => {
  try {
    const { data, error } = await supabase
      .from('url_redirects')
      .select(`
        *,
        businesses:business_id (id, name, slug, country, logo_url)
      `)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Error fetching redirects:', error);
      throw error;
    }
    return data || [];
  } catch (error) {
    console.error('Error in getUrlRedirects:', error);
    return [];
  }
};

/**
 * Eliminar una redirección.
 * Admin-only flow; covered by "Only admins can manage redirects" policy.
 */
export const deleteUrlRedirect = async (id: string): Promise<boolean> => {
  try {
    const { error } = await supabase
      .from('url_redirects')
      .delete()
      .eq('id', id);

    if (error) {
      console.error('Error deleting redirect:', error);
    }
    return !error;
  } catch (error) {
    console.error('Error in deleteUrlRedirect:', error);
    return false;
  }
};

/**
 * Obtener empresas con URLs problemáticas (para admin)
 * @param page - Número de página (1-indexed)
 * @param pageSize - Tamaño de página
 * @param searchTerm - Término de búsqueda opcional para filtrar por nombre
 *                     Si hay searchTerm, busca en TODAS las empresas (para poder editar cualquiera)
 *                     Si no hay searchTerm, solo muestra las que no tienen slug
 */
export const getBusinessesWithProblematicUrls = async (
  page: number = 1,
  pageSize: number = 50,
  searchTerm?: string
) => {
  try {
    const offset = (page - 1) * pageSize;
    const hasSearch = searchTerm && searchTerm.trim();
    // % y _ son comodines de ILIKE: se escapan para que busquen el caracter literal.
    const escapedSearch = hasSearch ? searchTerm!.trim().replace(/[%_\\]/g, '\\$&') : '';

    // Conteo de empresas SIN slug (siempre mostrar este número en el tab)
    const { count: problematicCount, error: problemCountError } = await supabase
      .from('businesses')
      .select('id', { count: 'exact', head: true })
      .is('slug', null);

    if (problemCountError) throw problemCountError;

    // Si hay búsqueda, buscar en TODAS las empresas
    // Si no hay búsqueda, solo mostrar las que no tienen slug
    let countQuery = supabase
      .from('businesses')
      .select('id', { count: 'exact', head: true });

    if (hasSearch) {
      // Buscar en todas las empresas
      countQuery = countQuery.ilike('name', `%${escapedSearch}%`);
    } else {
      // Solo empresas sin slug
      countQuery = countQuery.is('slug', null);
    }

    const { count: totalCount, error: countError } = await countQuery;
    if (countError) throw countError;

    // Obtener datos
    let dataQuery = supabase
      .from('businesses')
      .select('id, name, slug, country, logo_url, created_at');

    if (hasSearch) {
      // Buscar en todas las empresas
      dataQuery = dataQuery.ilike('name', `%${escapedSearch}%`);
    } else {
      // Solo empresas sin slug
      dataQuery = dataQuery.is('slug', null);
    }

    const { data, error } = await dataQuery
      .order('name', { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) throw error;

    return {
      data: data || [],
      total: totalCount || 0,
      problematicCount: problematicCount || 0
    };
  } catch (error) {
    console.error('Error in getBusinessesWithProblematicUrls:', error);
    return { data: [], total: 0, problematicCount: 0 };
  }
};

/**
 * Actualizar múltiples slugs en batch
 */
export const batchUpdateSlugs = async (
  updates: Array<{ businessId: string; newSlug: string; createRedirect: boolean; originalUrlSlug?: string }>
): Promise<{ success: number; failed: number; errors: string[] }> => {
  const results = { success: 0, failed: 0, errors: [] as string[] };

  console.log(`[batchUpdateSlugs] Iniciando batch de ${updates.length} empresas`);

  for (let i = 0; i < updates.length; i++) {
    const update = updates[i];
    console.log(`[batchUpdateSlugs] Procesando ${i + 1}/${updates.length}:`, update.originalUrlSlug);

    try {
      // Red de seguridad: este lote es solo para empresas SIN slug. Una que ya lo
      // tiene tiene una URL que funciona: no se cambia ni se redirige aqui.
      const { data: actual, error: actualError } = await supabase
        .from('businesses')
        .select('slug')
        .eq('id', update.businessId)
        .maybeSingle();
      if (actualError) throw actualError;
      if (actual?.slug) {
        results.errors.push(`${update.originalUrlSlug}: omitida, ya tiene slug (${actual.slug})`);
        continue;
      }

      const result = await updateBusinessSlug(
        update.businessId,
        update.newSlug,
        update.createRedirect,
        update.originalUrlSlug
      );

      if (result.success) {
        results.success++;
        console.log(`[batchUpdateSlugs] ✓ ${i + 1}/${updates.length} exitoso`);
      } else {
        results.failed++;
        results.errors.push(`${update.originalUrlSlug}: ${result.error}`);
        console.error(`[batchUpdateSlugs] ✗ ${i + 1}/${updates.length} falló:`, result.error);
      }
    } catch (error: any) {
      results.failed++;
      const errorMsg = error?.message || 'Error desconocido';
      results.errors.push(`${update.originalUrlSlug}: ${errorMsg}`);
      console.error(`[batchUpdateSlugs] ✗ ${i + 1}/${updates.length} excepción:`, error);
    }
  }

  console.log(`[batchUpdateSlugs] Finalizado: ${results.success} exitosos, ${results.failed} fallidos`);
  if (results.errors.length > 0) {
    console.error('[batchUpdateSlugs] Errores:', results.errors);
  }

  return results;
};

// Export a default object with all functions for convenience
export default {
  supabase,
  signIn,
  signInWithGoogle,
  signOut,
  signUp,
  resetPassword,
  updatePassword,
  getUserProfile,
  updateUserProfile,
  updateUserRole,
  upgradeUserToBusinessOwner,
  getBusinessByName,
  getBusinessById,
  getBusinessesForOwner,
  getBusinessListItemById,
  searchBusinessList,
  getBusinessIdAndNameList,
  getBusinessesWithLocations,
  updateBusinessProfile,
  userCreateBusiness,
  createReview,
  getPublicReviews,
  getBusinessCountByFilters,
  voteOnReview,
  getRejectedReviewsForUser,
  getNotifications,
  markNotificationsAsRead,
  savePushSubscription,
  getAdminBusinessesPaginated,
  adminBulkUpdateBusinesses,
  getAdminUsersPaginated,
  adminGetFeaturedCompanies,
  adminSetFeaturedCompanies,
  getAdminReviewAppeals,
  resolveReviewAppeal,
  createClaim,
  createBugReport,
  createReviewAppeal,
  sendSupportEmail,
  getEnterpriseUsers,
  searchAssignableUsers,
  getCachedTranslation,
  setCachedTranslation,
};

// ==================== Translation Cache ====================

export async function getCachedTranslation(textHash: string, targetLang: string): Promise<string | null> {
  const { data } = await supabase
    .from('translation_cache')
    .select('translated_text')
    .eq('text_hash', textHash)
    .eq('target_lang', targetLang)
    // maybeSingle: sin fila no es un error (con .single() cada texto aun no
    // cacheado dejaba un 406 en la consola).
    .maybeSingle();
  return data?.translated_text || null;
}

export async function setCachedTranslation(textHash: string, sourceText: string, targetLang: string, translatedText: string): Promise<void> {
  await supabase
    .from('translation_cache')
    .upsert({
      text_hash: textHash,
      source_text: sourceText.slice(0, 500),
      target_lang: targetLang,
      translated_text: translatedText,
    }, { onConflict: 'text_hash,target_lang' });
}

// ==================== PRODUCTOS (REVIEW SUBJECTS) ====================
// Entidades reseñables dentro de una empresa. Una reseña se asigna a un
// producto de forma explícita (tabla review_subject_links); nunca por herencia.
// Las cifras de la empresa no dependen de esto y no cambian al crear productos.

/**
 * Productos de una empresa con su nota y su número de reseñas.
 * Las estadísticas llegan en una sola llamada (business_subject_stats) en lugar
 * de una consulta por producto.
 */
/**
 * Igual que getBusinessProducts pero SIN el código interno, para la ficha
 * pública. El visitante no tiene por qué ver la referencia de curso del negocio,
 * y el rol anónimo tampoco puede leer esa columna (ver la migración).
 */
// PostgREST devuelve como maximo 1.000 filas por peticion (max_rows). Psiko
// Aprende tiene 1.006 programas: sin paginar, 6 desaparecian en silencio del
// selector del formulario, de la ficha y del panel. Pide bloques hasta agotar.
// La consulta que se pase tiene que tener un orden total (desempate por id).
const PAGINA_PRODUCTOS = 1000;
async function fetchAllRows<T>(
  buildQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>
): Promise<{ data: T[]; error: any }> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGINA_PRODUCTOS) {
    const { data, error } = await buildQuery(from, from + PAGINA_PRODUCTOS - 1);
    if (error) return { data: rows, error };
    rows.push(...(data || []));
    if (!data || data.length < PAGINA_PRODUCTOS) return { data: rows, error: null };
  }
}

export const getPublicBusinessProducts = async (businessId: string): Promise<ReviewSubject[]> => {
  const [productsRes, statsRes] = await Promise.all([
    fetchAllRows<any>((from, to) => supabase
      .from('review_subjects')
      .select('id, business_id, type, name, slug, description, image_url, is_active, created_at')
      .eq('business_id', businessId)
      .eq('type', 'product')
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(from, to)),
    fetchAllRows<any>((from, to) => supabase
      .rpc('business_subject_stats', { p_business_id: businessId })
      .range(from, to)),
  ]);

  if (productsRes.error) throw productsRes.error;
  if (statsRes.error) console.error('business_subject_stats error:', statsRes.error);

  const stats = new Map<string, { review_count: number; avg_rating: number }>(
    (statsRes.data || []).map((row: any) => [row.subject_id, {
      review_count: Number(row.review_count ?? 0),
      avg_rating: Number(row.avg_rating ?? 0),
    }])
  );

  // Orden para el visitante: primero los que tienen mas resenas y, a igualdad,
  // por nombre. Con cientos de cursos creados a la vez, el orden por fecha de
  // alta no ayudaba a encontrar nada.
  return ((productsRes.data || []).map((p: any) => ({
    ...p,
    code: null,
    review_count: stats.get(p.id)?.review_count ?? 0,
    avg_rating: stats.get(p.id)?.avg_rating ?? 0,
  })) as ReviewSubject[]).sort((a, b) =>
    (b.review_count ?? 0) - (a.review_count ?? 0) || a.name.localeCompare(b.name, 'es'));
};

/**
 * Sube la imagen de un producto y devuelve su URL publica.
 *
 * Reutiliza el bucket `business_logos`, que ya existe y ya tiene politica de
 * escritura para usuarios autenticados. Antes solo se podia pegar una URL, lo
 * que obliga al cliente a alojar la foto en otro sitio: la mayoria no lo hace y
 * el producto se queda sin imagen.
 */
/**
 * Cuantas resenas esperan moderacion.
 *
 * Las resenas escritas desde la web entran como `pending` y no se ven en
 * ninguna ficha hasta que un administrador las aprueba. Esa cola no estaba a la
 * vista en ningun sitio: en produccion habia 49.763 aprobadas, 2 rechazadas y
 * cero pendientes, o sea que nadie la miraba porque nunca llegaba nada. Ahora
 * que el boton del widget funciona, empezara a llegar.
 */
export const getPendingReviewCount = async (): Promise<number> => {
  const { count, error } = await supabase
    .from('reviews')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending');
  if (error) {
    console.error('Error contando reseñas pendientes:', error);
    return 0;
  }
  return count ?? 0;
};

/** Codigo del error de uploadProductImage cuando el fichero no es una imagen de verdad. */
export const INVALID_IMAGE_CODE = 'INVALID_IMAGE';

export const uploadProductImage = async (businessId: string, fichero: File): Promise<string> => {
  // El tipo declarado sale de la extension («falso.png» = image/png aunque sea
  // texto) y el bucket solo mira eso: se comprueba tambien la firma real.
  const tipoPermitido = !fichero.type || Object.values(IMAGE_KIND_MIME).includes(fichero.type);
  const tipoReal = tipoPermitido ? await detectImageKind(fichero) : null;
  if (!tipoReal) {
    throw Object.assign(new Error('El fichero no es una imagen PNG, JPG, WebP o GIF.'), { code: INVALID_IMAGE_CODE });
  }
  // Extension y tipo segun el CONTENIDO, no segun el nombre.
  const ruta = `productos/${businessId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${IMAGE_KIND_EXT[tipoReal]}`;
  const { error } = await supabase.storage
    .from('business_logos')
    // Con un Blob, storage-js usa el tipo del propio Blob y no la opcion contentType.
    .upload(ruta, fichero.slice(0, fichero.size, IMAGE_KIND_MIME[tipoReal]), { cacheControl: '31536000', upsert: false, contentType: IMAGE_KIND_MIME[tipoReal] });
  if (error) throw error;
  return supabase.storage.from('business_logos').getPublicUrl(ruta).data.publicUrl;
};

/**
 * Columnas de review_subjects legibles por anon/authenticated. `code` NO esta:
 * desde 20260924100000_review_subjects_code_privado.sql esa columna no tiene
 * SELECT para esos roles (pedirla, o `select=*`, da 42501). El dueno y el admin
 * la leen con la RPC business_subject_codes.
 */
const PRODUCT_COLUMNS = 'id, business_id, type, name, slug, description, image_url, is_active, created_at, updated_at';

export const getBusinessProducts = async (businessId: string): Promise<ReviewSubject[]> => {
  const [productsRes, statsRes, codesRes] = await Promise.all([
    fetchAllRows<any>((from, to) => supabase
      .from('review_subjects')
      .select(PRODUCT_COLUMNS)
      .eq('business_id', businessId)
      .eq('type', 'product')
      // Los activos primero: un producto retirado no debe encabezar la pantalla
      // solo por ser el ultimo que se toco. Dentro de cada grupo, el mas reciente.
      .order('is_active', { ascending: false })
      .order('created_at', { ascending: false })
      // Los cargados en lote comparten created_at: a igualdad, por nombre (y
      // por id para que la paginacion por bloques sea estable).
      .order('name', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)),
    fetchAllRows<any>((from, to) => supabase
      .rpc('business_subject_stats', { p_business_id: businessId })
      .range(from, to)),
    // Solo devuelve filas al dueno de la empresa o a un admin.
    fetchAllRows<any>((from, to) => supabase
      .rpc('business_subject_codes', { p_business_id: businessId })
      .range(from, to)),
  ]);

  if (productsRes.error) throw productsRes.error;
  // Sin codigos se muestra el listado igual: son una ayuda para buscar.
  if (codesRes.error) console.error('business_subject_codes error:', codesRes.error);
  const codes = new Map<string, string>(
    (codesRes.data || []).map((row: any) => [row.subject_id, row.code])
  );
  // Las estadísticas son un extra: si fallan, se muestra el listado sin cifras
  // en vez de dejar al usuario sin sus productos.
  if (statsRes.error) console.error('business_subject_stats error:', statsRes.error);

  const stats = new Map<string, { review_count: number; avg_rating: number }>(
    (statsRes.data || []).map((row: any) => [row.subject_id, {
      review_count: Number(row.review_count ?? 0),
      avg_rating: Number(row.avg_rating ?? 0),
    }])
  );

  return (productsRes.data || []).map((p: any) => ({
    ...p,
    code: codes.get(p.id) ?? null,
    review_count: stats.get(p.id)?.review_count ?? 0,
    avg_rating: stats.get(p.id)?.avg_rating ?? 0,
  })) as ReviewSubject[];
};

/**
 * Crea un producto. El slug sale del nombre; si ya existe uno igual en esa
 * empresa (UNIQUE business_id+slug) se reintenta con sufijo en vez de fallar
 * delante del usuario.
 */
export const createBusinessProduct = async (
  businessId: string,
  fields: { name: string; code?: string | null; description?: string | null; image_url?: string | null }
): Promise<ReviewSubject> => {
  const base = slugify(fields.name) || 'producto';

  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = attempt === 0 ? base : `${base}_${attempt + 1}`;
    const { data, error } = await supabase
      .from('review_subjects')
      .insert({
        business_id: businessId,
        type: 'product',
        name: fields.name.trim(),
        code: fields.code?.trim() || null,
        slug,
        description: fields.description?.trim() || null,
        image_url: fields.image_url?.trim() || null,
      })
      // Columnas explicitas: `code` no es legible por la API (ver PRODUCT_COLUMNS).
      .select(PRODUCT_COLUMNS)
      .single();

    if (!error) return { ...(data as any), code: fields.code?.trim() || null } as ReviewSubject;
    if (error.code !== '23505') throw error; // 23505 = unique_violation

    // Hay DOS restricciones únicas: (business_id, slug) y (business_id, code).
    // El sufijo solo resuelve la del slug; si la colisión es del código, el
    // reintento no puede arreglarla y hay que decírselo al usuario.
    const detalle = `${error.message || ''} ${error.details || ''}`;
    if (/code/i.test(detalle)) {
      const duplicado: any = new Error('DUPLICATE_PRODUCT_CODE');
      duplicado.code = 'DUPLICATE_PRODUCT_CODE';
      throw duplicado;
    }
  }
  throw new Error('No se pudo generar un identificador único para el producto.');
};

export const updateBusinessProduct = async (
  productId: string,
  updates: Partial<Pick<ReviewSubject, 'name' | 'code' | 'description' | 'image_url' | 'is_active'>>
): Promise<ReviewSubject> => {
  const { data, error } = await supabase
    .from('review_subjects')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', productId)
    // Columnas explicitas: `code` no es legible por la API (ver PRODUCT_COLUMNS).
    .select(PRODUCT_COLUMNS)
    .single();
  if (error) throw error;
  // `code` solo viaja si se ha cambiado; si no, el llamador conserva el que tenia.
  return ('code' in updates ? { ...(data as any), code: updates.code ?? null } : data) as ReviewSubject;
};

/**
 * Borra un producto. Sus reseñas NO se borran: solo desaparece la asignación
 * (review_subject_links cae por ON DELETE CASCADE sobre el enlace).
 */
export const deleteBusinessProduct = async (productId: string): Promise<void> => {
  const { error } = await supabase
    .from('review_subjects')
    .delete()
    .eq('id', productId);
  if (error) throw error;
};

/**
 * Producto asignado a cada una de las reseñas indicadas.
 * Devuelve un mapa review_id -> subject_id; las reseñas sin asignar
 * sencillamente no aparecen en el mapa.
 */
export const getReviewProductLinks = async (reviewIds: string[]): Promise<Record<string, string>> => {
  if (reviewIds.length === 0) return {};
  const { data, error } = await supabase
    .from('review_subject_links')
    .select('review_id, subject_id')
    .in('review_id', reviewIds);
  if (error) throw error;

  const map: Record<string, string> = {};
  for (const row of data || []) map[(row as any).review_id] = (row as any).subject_id;
  return map;
};

/**
 * Asigna una reseña a un producto. Una reseña pertenece como mucho a un
 * producto (UNIQUE sobre review_id), así que reasignar sustituye la anterior.
 * La barrera de empresas distintas la aplica un trigger en la base de datos.
 */
export const assignReviewToProduct = async (reviewId: string, productId: string): Promise<void> => {
  const { error } = await supabase
    .from('review_subject_links')
    .upsert({ review_id: reviewId, subject_id: productId }, { onConflict: 'review_id' });
  if (error) throw error;
};

/** Quita la asignación. La reseña no se toca: sigue contando en la empresa. */
export const unassignReviewFromProduct = async (reviewId: string): Promise<void> => {
  const { error } = await supabase
    .from('review_subject_links')
    .delete()
    .eq('review_id', reviewId);
  if (error) throw error;
};

/**
 * Cuántas reseñas aprobadas de la empresa no están asignadas a ningún producto.
 * Google y el scraping traen reseñas nuevas cada mes y ninguna se asigna sola:
 * sin este número, el widget de un producto se queda atrás sin que nadie lo vea.
 */
export const getUnassignedReviewCount = async (businessId: string): Promise<number> => {
  const { data, error } = await supabase
    .rpc('business_unassigned_review_count', { p_business_id: businessId });
  if (error) throw error;
  return Number(data ?? 0);
};

/**
 * Asigna VARIAS reseñas a un producto de una vez. Con miles de reseñas,
 * hacerlo de una en una desde un desplegable no es un flujo, es un castigo.
 * Mismo upsert que la asignación individual: reasignar mueve el enlace.
 */
export const assignReviewsToProduct = async (reviewIds: string[], productId: string): Promise<void> => {
  if (reviewIds.length === 0) return;
  const { error } = await supabase
    .from('review_subject_links')
    .upsert(reviewIds.map(id => ({ review_id: id, subject_id: productId })), { onConflict: 'review_id' });
  if (error) throw error;
};

/** Quita la asignación de varias reseñas. Las reseñas no se tocan. */
export const unassignReviews = async (reviewIds: string[]): Promise<void> => {
  if (reviewIds.length === 0) return;
  const { error } = await supabase
    .from('review_subject_links')
    .delete()
    .in('review_id', reviewIds);
  if (error) throw error;
};

/**
 * El AUTOR de una reseña la enlaza a un producto, al publicarla desde el widget
 * de ese producto. Es un INSERT simple (no upsert): la política RLS solo permite
 * insertar, no reasignar — decir de qué va tu reseña, sí; reescribir enlaces
 * después, no.
 *
 * No lanza: si el enlace falla, la reseña ya está guardada y es lo que importa.
 * Se registra en consola y se sigue.
 */
export const linkOwnReviewToProduct = async (reviewId: string, productId: string): Promise<boolean> => {
  const { error } = await supabase
    .from('review_subject_links')
    .insert({ review_id: reviewId, subject_id: productId });
  if (error) {
    console.error('No se pudo enlazar la reseña con el producto:', error);
    return false;
  }
  return true;
};

/** Datos públicos de un producto, para decirle al autor sobre qué está opinando. */
export const getPublicProductById = async (productId: string): Promise<{ id: string; business_id: string; name: string } | null> => {
  const { data, error } = await supabase
    .from('review_subjects')
    .select('id, business_id, name')
    .eq('id', productId)
    .eq('is_active', true)
    .maybeSingle();
  if (error) {
    console.error('No se pudo cargar el producto:', error);
    return null;
  }
  return data as any;
};

// ---------------------------------------------------------------------------
// Invitaciones a reseñar (issue #5, migracion 20261015100000_review_invitations)
// El enlace del correo lleva ?invitacion=<uuid>. Ambas llamadas son "mejor
// esfuerzo": un fallo aqui nunca debe impedir abrir ni publicar la reseña.
// ---------------------------------------------------------------------------
const INVITATION_STORAGE_KEY = 'opynio_invitacion';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Al abrir el enlace: marca la invitacion como "abierta" y la recuerda hasta publicar. */
export const registerInvitationOpened = async (invitationId: string | null, businessId?: string | null): Promise<void> => {
  if (!invitationId || !UUID_RE.test(invitationId)) return;
  try {
    sessionStorage.setItem(INVITATION_STORAGE_KEY, JSON.stringify({ id: invitationId, businessId: businessId ?? null }));
  } catch { /* storage bloqueado: sigue funcionando con la URL */ }
  const { error } = await supabase.rpc('mark_invitation_opened', { p_id: invitationId });
  if (error) console.warn('mark_invitation_opened:', error.message);
};

/** Tras publicar: marca "reseña escrita". Usa la URL o lo recordado (el login puede perder la query). */
export const registerInvitationReviewed = async (invitationId: string | null, businessId: string): Promise<void> => {
  let id = invitationId && UUID_RE.test(invitationId) ? invitationId : null;
  if (!id) {
    try {
      const guardada = JSON.parse(sessionStorage.getItem(INVITATION_STORAGE_KEY) || 'null');
      if (guardada?.id && UUID_RE.test(guardada.id) && (!guardada.businessId || guardada.businessId === businessId)) id = guardada.id;
    } catch { /* sin nada guardado */ }
  }
  if (!id) return;
  const { error } = await supabase.rpc('mark_invitation_reviewed', { p_id: id });
  if (error) console.warn('mark_invitation_reviewed:', error.message);
  else try { sessionStorage.removeItem(INVITATION_STORAGE_KEY); } catch { /* nada */ }
};

// --- Precarga del panel de admin -----------------------------------------------------------------------------------
// Al entrar a /admin la pantalla esperaba a cargar el perfil (1,5-2 s) y las notificaciones y empresas (0,6 s) ANTES de
// pedir el resumen y los contadores, que tardan otros 2 s: todo en cadena (unos 6 s hasta ver el panel). Aquí se piden a
// la vez que se carga el perfil, en cuanto se entra a una ruta de admin, y la pantalla recoge esa respuesta cuando la
// necesita. Se usa UNA vez y solo si es reciente (la siguiente llamada, p. ej. tras actualizar, va a la red como siempre).
// Si la precarga falla (p. ej. aún sin sesión), quien la recoge repite la petición normal.
interface PrecargaAdmin {
  t: number;
  overview?: Promise<AdminOverview>;
  support?: Promise<Record<SupportTicketStatus, number>>;
  contact?: Promise<number>;
}
let precargaAdmin: PrecargaAdmin | null = null;
const PRECARGA_ADMIN_MS = 15000;

function tomarPrecargaAdmin<K extends 'overview' | 'support' | 'contact'>(k: K): PrecargaAdmin[K] | undefined {
  if (!precargaAdmin || Date.now() - precargaAdmin.t > PRECARGA_ADMIN_MS) return undefined;
  const p = precargaAdmin[k];
  delete precargaAdmin[k];
  return p;
}

export const prefetchAdminPanelData = (): void => {
  if (precargaAdmin && Date.now() - precargaAdmin.t < 3000) return; // ya se ha lanzado hace nada
  const p: PrecargaAdmin = { t: Date.now() };
  p.overview = pedirAdminDashboardOverview();
  p.support = pedirAdminSupportTicketCounts();
  p.contact = pedirAdminContactNewCount();
  // Sin esto, un rechazo que nadie recoge saldría como «unhandled rejection» en consola.
  p.overview.catch(() => undefined);
  p.support.catch(() => undefined);
  p.contact.catch(() => undefined);
  precargaAdmin = p;
};

/** Resumen del panel. `fresco` fuerza ir a la red (botón «Actualizar», borrado de empresas vacías...). */
export const getAdminDashboardOverview = (opts?: { fresco?: boolean }): Promise<AdminOverview> => {
  const pre = opts?.fresco ? undefined : tomarPrecargaAdmin('overview');
  return pre ? pre.catch(() => pedirAdminDashboardOverview()) : pedirAdminDashboardOverview();
};

export const adminSupportTicketCounts = (): Promise<Record<SupportTicketStatus, number>> => {
  const pre = tomarPrecargaAdmin('support');
  return pre ? pre.catch(() => pedirAdminSupportTicketCounts()) : pedirAdminSupportTicketCounts();
};

export const adminContactNewCount = (): Promise<number> => {
  const pre = tomarPrecargaAdmin('contact');
  return pre ? pre.catch(() => pedirAdminContactNewCount()) : pedirAdminContactNewCount();
};
