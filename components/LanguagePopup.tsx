import React, { useState, useEffect, useMemo } from 'react';
import { useI18n, useTranslation, Language, getLanguageForCountryCode, isHomeRoute, isSupportedLanguage, LANGUAGE_DEFAULT_COUNTRY, toBcp47, useLocaleDictionary, getNestedTranslation } from '../contexts/i18nContext';
import { useCountry, hasSavedCountry, useSwitchCountry, CountryCode } from '../contexts/CountryContext';
import { useCountryName, intlCountryName } from '../utils/countryName';
import CountrySelect, { LanguageSelect } from './CountrySelect';
import { LANGUAGES, COUNTRIES } from '../constants';
import { useLocation, useNavigationType } from 'react-router-dom';
import { useProfilePreferencesSync } from '../hooks/useProfilePreferencesSync';

const FIRST_VISIT_KEY = 'opynio_first_visit';
const COUNTRY_LANGUAGE_PROMPT_KEY = 'opynio_country_lang_prompt';
const LAST_URL_COUNTRY_KEY = 'opynio_last_url_country';
const INTERNAL_NAV_KEY = 'opynio_internal_nav';

// true si el usuario ya tiene idioma (elegido o de una visita anterior). La
// clave la escribe setLanguage en contexts/i18nContext.tsx.
export const hasSavedLanguage = (): boolean => {
    try { return !!localStorage.getItem('opynio_language'); } catch { return false; }
};

// Helper function to mark navigation as internal (called before navigating to a country)
export const markInternalNavigation = () => {
    sessionStorage.setItem(INTERNAL_NAV_KEY, 'true');
};

// Fase de aterrizaje: desde que carga la pagina hasta la primera navegacion
// del usuario (PUSH: un enlace, un boton). Las redirecciones (REPLACE, p. ej.
// la URL canonica de una ficha) siguen siendo el aterrizaje. Solo ahi, y solo
// sin preferencias guardadas, el pais de la URL da el idioma y el pais de
// busqueda iniciales.
let userHasNavigated = false;

/** true hasta la primera navegacion del usuario (la usa tambien MainLayout). */
export const isLandingNavigation = (): boolean => !userHasNavigated;

// Language names in different languages
const languageNames: Record<string, Record<string, string>> = {
    es: { es: 'Español', en: 'Inglés (US)', gb: 'Inglés (UK)', au: 'Inglés (AU)', sg: 'Inglés (SG)', ie: 'Inglés (IE)', br: 'Portugués (BR)', pt: 'Portugués (PT)', fr: 'Francés', de: 'Alemán', at: 'Alemán (AT)', it: 'Italiano', ca: 'Catalán', cn: 'Chino', sv: 'Sueco', pl: 'Polaco', ja: 'Japonés', vi: 'Vietnamita' },
    en: { es: 'Spanish', en: 'English (US)', gb: 'English (UK)', au: 'English (AU)', sg: 'English (SG)', ie: 'English (IE)', br: 'Portuguese (BR)', pt: 'Portuguese (PT)', fr: 'French', de: 'German', at: 'German (AT)', it: 'Italian', ca: 'Catalan', cn: 'Chinese', sv: 'Swedish', pl: 'Polish', ja: 'Japanese', vi: 'Vietnamese' },
    vi: { es: 'Tiếng Tây Ban Nha', en: 'Tiếng Anh (US)', gb: 'Tiếng Anh (UK)', au: 'Tiếng Anh (AU)', sg: 'Tiếng Anh (SG)', ie: 'Tiếng Anh (IE)', br: 'Tiếng Bồ Đào Nha (BR)', pt: 'Tiếng Bồ Đào Nha (PT)', fr: 'Tiếng Pháp', de: 'Tiếng Đức', it: 'Tiếng Ý', ca: 'Tiếng Catalan', cn: 'Tiếng Trung', sv: 'Tiếng Thụy Điển', pl: 'Tiếng Ba Lan', ja: 'Tiếng Nhật', vi: 'Tiếng Việt', bn: 'Tiếng Bengali' },
    bn: { es: 'স্প্যানিশ', en: 'ইংরেজি (US)', gb: 'ইংরেজি (UK)', au: 'ইংরেজি (AU)', sg: 'ইংরেজি (SG)', ie: 'ইংরেজি (IE)', br: 'পর্তুগিজ (BR)', pt: 'পর্তুগিজ (PT)', fr: 'ফরাসি', de: 'জার্মান', it: 'ইতালিয়ান', ca: 'কাতালান', cn: 'চীনা', sv: 'সুইডিশ', pl: 'পোলিশ', ja: 'জাপানি', vi: 'ভিয়েতনামী', bn: 'বাংলা', hi: 'হিন্দি' },
    hi: { es: 'स्पेनिश', en: 'अंग्रेज़ी (US)', gb: 'अंग्रेज़ी (UK)', au: 'अंग्रेज़ी (AU)', sg: 'अंग्रेज़ी (SG)', ie: 'अंग्रेज़ी (IE)', br: 'पुर्तगाली (BR)', pt: 'पुर्तगाली (PT)', fr: 'फ़्रेंच', de: 'जर्मन', it: 'इतालवी', ca: 'कैटलन', cn: 'चीनी', sv: 'स्वीडिश', pl: 'पोलिश', ja: 'जापानी', vi: 'वियतनामी', bn: 'बंगाली', hi: 'हिन्दी', tl: 'फ़िलिपिनो' },
    tl: { es: 'Espanyol', en: 'Ingles (US)', gb: 'Ingles (UK)', au: 'Ingles (AU)', sg: 'Ingles (SG)', ie: 'Ingles (IE)', br: 'Portuges (BR)', pt: 'Portuges (PT)', fr: 'Pranses', de: 'Aleman', it: 'Italyano', ca: 'Catalan', cn: 'Tsino', sv: 'Suweko', pl: 'Polako', ja: 'Hapon', vi: 'Vietnames', bn: 'Bengali', hi: 'Hindi', tl: 'Filipino' },
    gb: { es: 'Spanish', en: 'English (US)', gb: 'English (UK)', au: 'English (AU)', sg: 'English (SG)', ie: 'English (IE)', br: 'Portuguese (BR)', pt: 'Portuguese (PT)', fr: 'French', de: 'German', it: 'Italian', ca: 'Catalan', cn: 'Chinese', sv: 'Swedish', pl: 'Polish', ja: 'Japanese' },
    au: { es: 'Spanish', en: 'English (US)', gb: 'English (UK)', au: 'English (AU)', sg: 'English (SG)', ie: 'English (IE)', br: 'Portuguese (BR)', pt: 'Portuguese (PT)', fr: 'French', de: 'German', it: 'Italian', ca: 'Catalan', cn: 'Chinese', sv: 'Swedish', pl: 'Polish', ja: 'Japanese' },
    pt: { es: 'Espanhol', en: 'Inglês (US)', gb: 'Inglês (UK)', au: 'Inglês (AU)', sg: 'Inglês (SG)', ie: 'Inglês (IE)', br: 'Português (BR)', pt: 'Português (PT)', fr: 'Francês', de: 'Alemão', it: 'Italiano', ca: 'Catalão', cn: 'Chinês', sv: 'Sueco', pl: 'Polonês', ja: 'Japonês' },
    br: { es: 'Espanhol', en: 'Inglês (US)', gb: 'Inglês (UK)', au: 'Inglês (AU)', sg: 'Inglês (SG)', ie: 'Inglês (IE)', br: 'Português (BR)', pt: 'Português (PT)', fr: 'Francês', de: 'Alemão', it: 'Italiano', ca: 'Catalão', cn: 'Chinês', sv: 'Sueco', pl: 'Polonês', ja: 'Japonês' },
    fr: { es: 'Espagnol', en: 'Anglais (US)', gb: 'Anglais (UK)', au: 'Anglais (AU)', sg: 'Anglais (SG)', ie: 'Anglais (IE)', br: 'Portugais (BR)', pt: 'Portugais (PT)', fr: 'Français', de: 'Allemand', it: 'Italien', ca: 'Catalan', cn: 'Chinois', sv: 'Suédois', pl: 'Polonais', ja: 'Japonais' },
    de: { es: 'Spanisch', en: 'Englisch (US)', gb: 'Englisch (UK)', au: 'Englisch (AU)', sg: 'Englisch (SG)', ie: 'Englisch (IE)', br: 'Portugiesisch (BR)', pt: 'Portugiesisch (PT)', fr: 'Französisch', de: 'Deutsch', at: 'Deutsch (AT)', it: 'Italienisch', ca: 'Katalanisch', cn: 'Chinesisch', sv: 'Schwedisch', pl: 'Polnisch', ja: 'Japanisch' },
    it: { es: 'Spagnolo', en: 'Inglese (US)', gb: 'Inglese (UK)', au: 'Inglese (AU)', sg: 'Inglese (SG)', ie: 'Inglese (IE)', br: 'Portoghese (BR)', pt: 'Portoghese (PT)', fr: 'Francese', de: 'Tedesco', it: 'Italiano', ca: 'Catalano', cn: 'Cinese', sv: 'Svedese', pl: 'Polacco', ja: 'Giapponese' },
    ca: { es: 'Espanyol', en: 'Anglès (US)', gb: 'Anglès (UK)', au: 'Anglès (AU)', sg: 'Anglès (SG)', ie: 'Anglès (IE)', br: 'Portuguès (BR)', pt: 'Portuguès (PT)', fr: 'Francès', de: 'Alemany', it: 'Italià', ca: 'Català', cn: 'Xinès', sv: 'Suec', pl: 'Polonès', ja: 'Japonès' },
    zh: { es: '西班牙语', en: '英语 (US)', gb: '英语 (UK)', au: '英语 (AU)', sg: '英语 (SG)', ie: '英语 (IE)', br: '葡萄牙语 (BR)', pt: '葡萄牙语 (PT)', fr: '法语', de: '德语', it: '意大利语', ca: '加泰罗尼亚语', cn: '中文', sv: '瑞典语', pl: '波兰语', ja: '日语' },
    cn: { es: '西班牙语', en: '英语 (US)', gb: '英语 (UK)', au: '英语 (AU)', sg: '英语 (SG)', ie: '英语 (IE)', br: '葡萄牙语 (BR)', pt: '葡萄牙语 (PT)', fr: '法语', de: '德语', it: '意大利语', ca: '加泰罗尼亚语', cn: '中文', sv: '瑞典语', pl: '波兰语', ja: '日语' },
    sv: { es: 'Spanska', en: 'Engelska (US)', gb: 'Engelska (UK)', au: 'Engelska (AU)', sg: 'Engelska (SG)', ie: 'Engelska (IE)', br: 'Portugisiska (BR)', pt: 'Portugisiska (PT)', fr: 'Franska', de: 'Tyska', it: 'Italienska', ca: 'Katalanska', cn: 'Kinesiska', sv: 'Svenska', pl: 'Polska', ja: 'Japanska' },
    pl: { es: 'Hiszpański', en: 'Angielski (US)', gb: 'Angielski (UK)', au: 'Angielski (AU)', sg: 'Angielski (SG)', ie: 'Angielski (IE)', br: 'Portugalski (BR)', pt: 'Portugalski (PT)', fr: 'Francuski', de: 'Niemiecki', it: 'Włoski', ca: 'Kataloński', cn: 'Chiński', sv: 'Szwedzki', pl: 'Polski', ja: 'Japoński' },
    ja: { es: 'スペイン語', en: '英語 (US)', gb: '英語 (UK)', au: '英語 (AU)', sg: '英語 (SG)', ie: '英語 (IE)', br: 'ポルトガル語 (BR)', pt: 'ポルトガル語 (PT)', fr: 'フランス語', de: 'ドイツ語', it: 'イタリア語', ca: 'カタルーニャ語', cn: '中国語', sv: 'スウェーデン語', pl: 'ポーランド語', ja: '日本語' },
    sg: { es: 'Spanish', en: 'English (US)', gb: 'English (UK)', au: 'English (AU)', sg: 'English (SG)', ie: 'English (IE)', br: 'Portuguese (BR)', pt: 'Portuguese (PT)', fr: 'French', de: 'German', it: 'Italian', ca: 'Catalan', cn: 'Chinese', sv: 'Swedish', pl: 'Polish', ja: 'Japanese' },
    ie: { es: 'Spanish', en: 'English (US)', gb: 'English (UK)', au: 'English (AU)', sg: 'English (SG)', ie: 'English (IE)', br: 'Portuguese (BR)', pt: 'Portuguese (PT)', fr: 'French', de: 'German', it: 'Italian', ca: 'Catalan', cn: 'Chinese', sv: 'Swedish', pl: 'Polish', ja: 'Japanese' },
    at: { es: 'Spanisch', en: 'Englisch (US)', gb: 'Englisch (UK)', au: 'Englisch (AU)', sg: 'Englisch (SG)', ie: 'Englisch (IE)', br: 'Portugiesisch (BR)', pt: 'Portugiesisch (PT)', fr: 'Französisch', de: 'Deutsch', at: 'Deutsch (AT)', it: 'Italienisch', ca: 'Katalanisch', cn: 'Chinesisch', sv: 'Schwedisch', pl: 'Polnisch', ja: 'Japanisch' },
};

type PopupMode = 'first_visit' | 'country_change' | null;

const LanguagePopup: React.FC = () => {
    // requestedLanguage: el idioma al que va la UI. `language` sigue siendo el
    // anterior mientras se descarga el nuevo: comparar con el daba el aviso
    // «Sie haben Opynio Deutschland betreten | Zu Deutsch wechseln» con la UI
    // ya cambiando a aleman.
    const { language, requestedLanguage, setLanguage } = useI18n();
    const { setCountry } = useCountry();
    const switchCountry = useSwitchCountry();
    const t = useTranslation();
    const countryName = useCountryName();
    const location = useLocation();
    // Bienvenida (primera visita): idioma y pais precargados con lo que dice el
    // navegador (es-ES -> espanol y Espana); el usuario los confirma o cambia.
    const [welcomeLang, setWelcomeLang] = useState<Language>(() => {
        const [nav, region] = (typeof navigator !== 'undefined' ? navigator.language : 'es').toLowerCase().split('-');
        // Variante regional del mismo idioma si la hay (pt-BR -> br, en-GB -> gb, zh-TW -> tw).
        const porRegion = region ? getLanguageForCountryCode(region) : null;
        if (porRegion && toBcp47(porRegion).split('-')[0] === nav) return porRegion;
        return isSupportedLanguage(nav) ? nav : 'es';
    });
    // La bienvenida habla el idioma elegido en su selector (al abrirse, el del
    // navegador), no el de la web, que aun es el de por defecto. Si ese idioma
    // aun no ha cargado o le falta una clave, se usa el texto normal.
    const welcomeDict = useLocaleDictionary(welcomeLang);
    const tw = (key: string) => {
        const v = welcomeDict ? getNestedTranslation(welcomeDict, key) : undefined;
        return typeof v === 'string' ? v : t(key);
    };
    // Países en el idioma de la bienvenida: clave del locale si la tiene, si no CLDR.
    const paisEnBienvenida = (code: string, fallback: string) => {
        const v = welcomeDict ? getNestedTranslation(welcomeDict, `countries.${code}`) : undefined;
        return typeof v === 'string' ? v : (intlCountryName(code, welcomeLang) || fallback);
    };
    const [welcomeCountry, setWelcomeCountry] = useState<string>(() => {
        const region = (typeof navigator !== 'undefined' ? navigator.language : '').split('-')[1]?.toUpperCase();
        if (region && COUNTRIES.some(c => c.code === region)) return region;
        const nav = (typeof navigator !== 'undefined' ? navigator.language : 'es').toLowerCase().split('-')[0];
        const porIdioma = isSupportedLanguage(nav) ? LANGUAGE_DEFAULT_COUNTRY[nav]?.toUpperCase() : undefined;
        return porIdioma && COUNTRIES.some(c => c.code === porIdioma) ? porIdioma : 'ES';
    });
    // Preferencias guardadas en el perfil (Editar perfil): se aplican una vez
    // al iniciar sesion en este navegador. Va aqui porque este componente se
    // monta siempre y ya lleva la logica de preferencias de la primera visita.
    useProfilePreferencesSync();
    // Los popups (primera visita y cambio de pais) solo se ENSENAN en la
    // pantalla de inicio (/ y /<pais>), como los selectores. La logica de
    // preferencias (idioma y pais de la primera visita, pais elegido) sigue
    // corriendo en todas las rutas: este componente se monta siempre.
    const onHome = isHomeRoute(location.pathname);
    const [isVisible, setIsVisible] = useState(false);
    const [isClosing, setIsClosing] = useState(false);
    const [popupMode, setPopupMode] = useState<PopupMode>(null);
    const [suggestedLanguage, setSuggestedLanguage] = useState<Language | null>(null);
    const [detectedCountryCode, setDetectedCountryCode] = useState<string | null>(null);

    // Get country code from URL
    const urlCountryCode = useMemo(() => {
        const pathParts = location.pathname.split('/').filter(Boolean);
        if (pathParts.length > 0) {
            const potentialCountry = pathParts[0].toUpperCase();
            if (COUNTRIES.some(c => c.code === potentialCountry)) {
                return potentialCountry;
            }
        }
        return null;
    }, [location.pathname]);

    // Declarado antes que el efecto del pais: en el mismo commit tiene que
    // quedar marcado que el usuario ya ha navegado.
    const navigationType = useNavigationType();
    useEffect(() => {
        if (navigationType === 'PUSH') userHasNavigated = true;
    }, [location.key, navigationType]);

    // Preferencias (idioma de la interfaz y pais de busqueda) segun el pais de
    // la URL. El prefijo es el pais del CONTENIDO, no la preferencia:
    // - Navegacion interna marcada (selector de pais del movil, banderas de la
    //   home): el usuario ha elegido ese pais; se guarda y, si el idioma
    //   difiere, se le PREGUNTA si quiere cambiarlo.
    // - Cualquier otra entrada (enlace a una ficha extranjera, URL escrita,
    //   recarga): no cambia nada si ya hay preferencias. Solo en la primera
    //   visita (aterrizaje sin idioma ni pais guardados) se toman los del pais
    //   de la URL. Antes se ponia SIEMPRE el pais de la URL como pais del
    //   usuario: abrir /it/azienda/x dejaba la cabecera en Italia y Explorar
    //   con negocios de Roma al volver.
    useEffect(() => {
        if (!urlCountryCode) return;

        const countryLanguage = getLanguageForCountryCode(urlCountryCode);
        const lastUrlCountry = sessionStorage.getItem(LAST_URL_COUNTRY_KEY);
        const isInternalNav = sessionStorage.getItem(INTERNAL_NAV_KEY) === 'true';

        // Clear internal nav flag after reading
        sessionStorage.removeItem(INTERNAL_NAV_KEY);

        // Country changed?
        const countryChanged = lastUrlCountry !== urlCountryCode;

        if (countryChanged) {
            // Save the new country
            sessionStorage.setItem(LAST_URL_COUNTRY_KEY, urlCountryCode);
            localStorage.setItem(FIRST_VISIT_KEY, 'true');

            if (isInternalNav) {
                // Internal navigation (clicked country button) - show popup if
                // language differs. Solo en la home: fuera de ella se guarda el
                // pais y no se pregunta nada.
                if (countryLanguage !== requestedLanguage && onHome) {
                    setSuggestedLanguage(countryLanguage);
                    setDetectedCountryCode(urlCountryCode);
                    setPopupMode('country_change');
                    setIsVisible(true);
                }
                // Update country context regardless
                setCountry(urlCountryCode as any);
            } else if (!userHasNavigated && !hasSavedLanguage() && !hasSavedCountry()) {
                // Primera visita. Los buscadores no guardan localStorage: siguen
                // viendo cada pais en su idioma, asi que el SEO no cambia.
                setLanguage(countryLanguage);
                setCountry(urlCountryCode as any);
            }
        }
    }, [urlCountryCode, setLanguage, setCountry, requestedLanguage]);

    // Popup de primera visita (elegir idioma): en la home sin pais en la URL
    // (/, /en...). Si la visita empieza en otra pantalla sin pais (/login), no
    // sale ahi: sale la primera vez que se llega a la home.
    useEffect(() => {
        if (urlCountryCode || !onHome) return;
        let hasVisited = false;
        try { hasVisited = !!localStorage.getItem(FIRST_VISIT_KEY); } catch { /* sin almacenamiento */ }
        if (hasVisited) return;
        const timer = setTimeout(() => {
            setPopupMode('first_visit');
            setIsVisible(true);
        }, 500);
        return () => clearTimeout(timer);
    }, [urlCountryCode, onHome]);

    // Si se sale de la home con el popup abierto (boton atras), se cierra sin
    // guardar nada: la primera visita vuelve a preguntar en la home.
    useEffect(() => {
        if (onHome) return;
        setIsVisible(false);
        setIsClosing(false);
        setPopupMode(null);
        setSuggestedLanguage(null);
        setDetectedCountryCode(null);
    }, [onHome]);

    // «Continuar» de la bienvenida: pais (navega a su home, como el selector) y
    // despues el idioma elegido, que manda sobre el del pais.
    const handleWelcomeContinue = () => {
        try { localStorage.setItem(FIRST_VISIT_KEY, 'true'); } catch { /* sin almacenamiento */ }
        switchCountry(welcomeCountry as CountryCode);
        setLanguage(welcomeLang);
        closePopup();
    };

    const handleChangeLanguage = () => {
        if (suggestedLanguage) {
            setLanguage(suggestedLanguage);
            if (detectedCountryCode) {
                setCountry(detectedCountryCode as any);
            }
        }
        closePopup();
    };

    const handleKeepLanguage = () => {
        closePopup();
    };

    const closePopup = () => {
        setIsClosing(true);
        setTimeout(() => {
            setIsVisible(false);
            setIsClosing(false);
            setPopupMode(null);
            setSuggestedLanguage(null);
            setDetectedCountryCode(null);
        }, 300);
    };

    const handleClose = () => {
        if (popupMode === 'first_visit') {
            localStorage.setItem(FIRST_VISIT_KEY, 'true');
        }
        closePopup();
    };

    if (!isVisible || !onHome) return null;

    // Get country info
    const countryInfo = detectedCountryCode ? COUNTRIES.find(c => c.code === detectedCountryCode) : null;
    const suggestedLangInfo = suggestedLanguage ? LANGUAGES.find(l => l.code === suggestedLanguage) : null;
    // Sin nombre traducido, el del propio idioma («한국어»), no su codigo («ko»).
    const suggestedLanguageName = suggestedLanguage ? (languageNames[language]?.[suggestedLanguage] || suggestedLangInfo?.name || suggestedLanguage) : '';
    // Get translated country name based on current language
    const translatedCountryName = detectedCountryCode ? countryName(detectedCountryCode, countryInfo?.name) : '';

    // Country change popup
    if (popupMode === 'country_change' && countryInfo && suggestedLanguage) {
        return (
            <div
                className={`fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-sm transition-opacity duration-300 ${isClosing ? 'opacity-0' : 'opacity-100'}`}
                onClick={handleClose}
            >
                <div
                    className={`bg-white dark:bg-zinc-800 rounded-2xl shadow-2xl max-w-md w-[90%] mx-4 overflow-hidden transform transition-all duration-300 ${isClosing ? 'scale-95 opacity-0' : 'scale-100 opacity-100'}`}
                    onClick={(e) => e.stopPropagation()}
                >
                    {/* Header */}
                    <div className="bg-gradient-to-r from-brand-green to-green-600 p-5 sm:p-6 text-center">
                        <div className="w-16 h-16 sm:w-20 sm:h-20 bg-white rounded-full mx-auto flex items-center justify-center mb-3 shadow-lg overflow-hidden">
                            <img
                                src={countryInfo.flag}
                                alt={translatedCountryName}
                                className="w-full h-full object-cover"
                            />
                        </div>
                        <h2 className="text-xl sm:text-2xl font-bold text-white mb-1">
                            {t('common.countryEntered', { country: translatedCountryName })}
                        </h2>
                    </div>

                    {/* Options */}
                    <div className="p-5 sm:p-6 space-y-3">
                        {/* Change language button */}
                        <button
                            onClick={handleChangeLanguage}
                            className="w-full flex items-center justify-center gap-3 p-4 rounded-xl bg-brand-green text-white font-semibold hover:bg-brand-green/90 transition-all"
                        >
                            {suggestedLangInfo && (
                                <img
                                    src={suggestedLangInfo.flag}
                                    alt={suggestedLangInfo.name}
                                    className="w-8 h-8 rounded-full object-cover shadow-sm ring-2 ring-white/30"
                                />
                            )}
                            <span>{t('common.switchToLanguage', { language: suggestedLanguageName })}</span>
                        </button>

                        {/* Keep current language button */}
                        <button
                            onClick={handleKeepLanguage}
                            className="w-full flex items-center justify-center gap-2 p-4 rounded-xl border-2 border-gray-200 dark:border-zinc-600 text-gray-700 dark:text-gray-200 font-medium hover:border-gray-300 dark:hover:border-zinc-500 hover:bg-gray-50 dark:hover:bg-zinc-700/50 transition-all"
                        >
                            <span>{t('common.keepLanguage')}</span>
                        </button>
                    </div>

                    {/* Footer hint */}
                    <div className="bg-gray-50 dark:bg-zinc-900 px-4 sm:px-6 py-3 sm:py-4 border-t dark:border-zinc-700">
                        <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400 text-center">
                            <i className="fa-solid fa-info-circle mr-1.5"></i>
                            {t('common.welcomeHint')}
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    // Bienvenida (primera visita): lo esencial, idioma y pais, en un paso.
    const SELECT = 'w-full p-3 border border-gray-300 dark:border-zinc-600 rounded-xl bg-white dark:bg-zinc-900 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-brand-green focus:border-transparent';
    return (
        <div
            className={`fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-sm transition-opacity duration-300 ${isClosing ? 'opacity-0' : 'opacity-100'}`}
            onClick={handleClose}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="welcome-title"
                className={`bg-white dark:bg-zinc-800 rounded-2xl shadow-2xl max-w-md w-[90%] mx-4 max-h-[90vh] flex flex-col overflow-hidden transform transition-all duration-300 ${isClosing ? 'scale-95 opacity-0' : 'scale-100 opacity-100'}`}
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex-shrink-0 bg-gradient-to-r from-brand-green to-green-600 p-5 sm:p-6 text-center">
                    <div className="w-14 h-14 sm:w-16 sm:h-16 bg-white rounded-full mx-auto flex items-center justify-center mb-3 shadow-lg">
                        <i className="fa-solid fa-globe text-brand-green text-2xl sm:text-3xl" aria-hidden="true"></i>
                    </div>
                    <h2 id="welcome-title" className="text-xl sm:text-2xl font-bold text-white mb-1">{tw('common.welcomeTitle')}</h2>
                    <p className="text-green-100 text-sm sm:text-base">{tw('common.welcomeSubtitle')}</p>
                </div>

                <form
                    className="p-5 sm:p-6 space-y-4 overflow-y-auto"
                    onSubmit={(e) => { e.preventDefault(); handleWelcomeContinue(); }}
                >
                    <div>
                        <label htmlFor="welcome-lang" className="block text-sm font-semibold text-gray-700 dark:text-gray-200 mb-1.5">{tw('editProfile.languageLabel')}</label>
                        <LanguageSelect id="welcome-lang" value={welcomeLang} onChange={(v) => setWelcomeLang(v as Language)} className={SELECT} />
                    </div>
                    <div>
                        <label htmlFor="welcome-country" className="block text-sm font-semibold text-gray-700 dark:text-gray-200 mb-1.5">{tw('editProfile.countryLabel')}</label>
                        <CountrySelect id="welcome-country" value={welcomeCountry} onChange={setWelcomeCountry} className={SELECT} nombrePais={paisEnBienvenida} />
                    </div>
                    <button type="submit" className="w-full p-3.5 rounded-xl bg-brand-green text-white font-semibold hover:bg-brand-green/90 transition-colors">
                        {tw('common.welcomeContinue')}
                    </button>
                    <button type="button" onClick={handleClose} className="w-full p-2 text-sm font-medium text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200">
                        {tw('common.welcomeSkip')}
                    </button>
                </form>

                <div className="flex-shrink-0 bg-gray-50 dark:bg-zinc-900 px-4 sm:px-6 py-3 border-t dark:border-zinc-700">
                    <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400 text-center">
                        <i className="fa-solid fa-gear mr-1.5" aria-hidden="true"></i>
                        {tw('common.welcomeHint')}
                    </p>
                </div>
            </div>
        </div>
    );
};

export default LanguagePopup;
