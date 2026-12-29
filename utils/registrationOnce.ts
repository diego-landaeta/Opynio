// Registro completado (issue #18): reglas para lanzar CompleteRegistration UNA
// sola vez por alta. Sin dependencias (ni Supabase ni el pixel) para poder
// comprobarlas sueltas; el envio lo hace trackCompleteRegistration en metaPixel.ts.
//
// Cuando cuenta como registro (usuario y empresa por igual, al crear la cuenta):
//   - con correo: auth.signUp devuelve una cuenta NUEVA (ver isNewSignUp), en
//     RegisterPage.
//   - con Google: primera entrada de una cuenta recien creada (ver
//     isFreshOAuthSignUp), al llegar a /post-acceso.
// El asistente de empresa (CompleteBusinessRegistrationPage) NO lanza nada: esa
// alta ya se conto al crear la cuenta y saldria dos veces.

export type RegistrationKind = 'user' | 'business';

// Clave que ya usa la web publicada: no cambiarla, o las altas ya contadas en
// ese navegador podrian volver a salir.
const KEY_PREFIX = 'opynio_reg_evt_';

interface KeyValueStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

const defaultStorage = (): KeyValueStorage | null => {
    try {
        return typeof window !== 'undefined' ? window.localStorage : null;
    } catch {
        return null;
    }
};

// Mismo id en el pixel y en la Conversions API (Meta los deduplica), y fijo
// por cuenta: si por lo que sea saliera dos veces, es el mismo evento.
export const registrationEventId = (userId: string): string => `reg_${userId}`;

// Reserva el evento de esta alta. Devuelve true solo la primera vez para esa
// cuenta en este navegador: recargar, volver atras o pasar otra vez por
// /post-acceso ya no lo lanza.
export function claimRegistrationEvent(
    userId: string | null | undefined,
    storage: KeyValueStorage | null = defaultStorage(),
): boolean {
    if (!userId) return false;
    const key = `${KEY_PREFIX}${userId}`;
    try {
        if (storage?.getItem(key)) return false;
        storage?.setItem(key, '1');
    } catch {
        // Sin almacenamiento: se lanza igual. Los disparadores son de un solo
        // paso (envio del formulario, cuenta de Google recien creada) y el
        // event_id fijo deja a Meta deduplicar.
    }
    return true;
}

interface SignUpResultLike {
    user?: { id?: string; identities?: unknown[] | null } | null;
}

// Supabase, con confirmacion por correo, NO da error si el correo ya tiene
// cuenta: devuelve un usuario sin identidades. Eso no es un registro nuevo.
export function isNewSignUp(data: SignUpResultLike | null | undefined): boolean {
    const user = data?.user;
    if (!user?.id) return false;
    return !Array.isArray(user.identities) || user.identities.length > 0;
}

interface AuthUserLike {
    created_at?: string | null;
    last_sign_in_at?: string | null;
    app_metadata?: { provider?: string } | null;
}

// Cuenta creada con Google en esta misma entrada: la creacion y el ultimo
// acceso se llevan menos de 2 minutos y fue hace menos de 1 hora. Las cuentas
// de correo cuentan al registrarse (RegisterPage), no aqui.
export function isFreshOAuthSignUp(user: AuthUserLike | null | undefined, now: number = Date.now()): boolean {
    if (user?.app_metadata?.provider !== 'google') return false;
    const created = Date.parse(user?.created_at ?? '');
    const lastSignIn = Date.parse(user?.last_sign_in_at ?? '');
    if (Number.isNaN(created) || Number.isNaN(lastSignIn)) return false;
    const MISMA_ENTRADA_MS = 2 * 60 * 1000;
    const RECIENTE_MS = 60 * 60 * 1000;
    return Math.abs(lastSignIn - created) < MISMA_ENTRADA_MS && Math.abs(now - created) < RECIENTE_MS;
}
