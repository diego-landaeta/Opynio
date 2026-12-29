// Redes sociales de la empresa: se guardan en businesses.social_links (JSON) y salen en la ficha.

export const SOCIAL_KEYS = ['twitter', 'instagram', 'facebook', 'linkedin', 'tiktok', 'youtube', 'whatsapp'] as const;
export type SocialKey = typeof SOCIAL_KEYS[number];

const BASE: Record<Exclude<SocialKey, 'whatsapp' | 'youtube'>, string> = {
    twitter: 'https://twitter.com/',
    instagram: 'https://instagram.com/',
    facebook: 'https://facebook.com/',
    linkedin: 'https://linkedin.com/',
    tiktok: 'https://www.tiktok.com/@',
};

/** Prefijo internacional (+ o 00) y de 8 a 15 cifras: sin el país, wa.me abre el chat de otra persona. */
const whatsappDigits = (v: string): string | null => {
    if (!/^(\+|00)[\d\s().-]+$/.test(v)) return null;
    const n = v.replace(/^00/, '').replace(/\D/g, '');
    return n.length >= 8 && n.length <= 15 ? n : null;
};

/**
 * Enlace de una red a partir de lo que escribió la empresa (usuario, @usuario, URL con o sin https, o teléfono en
 * WhatsApp). Null si no sirve: vacío, un esquema que no es https (javascript:, data:, http:) o un teléfono sin país.
 */
export const socialHref = (key: SocialKey, value: unknown): string | null => {
    let v = typeof value === 'string' ? value.trim() : '';
    if (!v) return null;
    // «www.tiktok.com/@x» pegado sin https.
    if (/^(www\.)?(x|twitter|instagram|facebook|linkedin|tiktok|youtube|youtu|wa|api\.whatsapp)\.(com|be|me)\//i.test(v)) v = `https://${v}`;
    if (/^https:\/\//i.test(v)) return v;
    if (key === 'whatsapp') {
        const n = whatsappDigits(v);
        return n ? `https://wa.me/${n}` : null;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null;
    v = v.replace(/^\/+/, '').replace(/^@/, '');
    if (!v) return null;
    // YouTube: «@canal» o «channel/UC…», «c/nombre».
    if (key === 'youtube') return `https://www.youtube.com/${v.includes('/') ? '' : '@'}${v}`;
    return BASE[key] + v;
};
