import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useBusinessDashboard } from '../../../../contexts/BusinessDashboardContext';
import { useTranslation } from '../../../../contexts/i18nContext';
import { canEditPaidProfileFields, effectivePlan, type DashboardSectionId } from '../../../../utils/planFeatures';
import { useDashboardSections } from './useDashboardSections';

/** Lo que solo sabe el dueño (widget puesto, lista oculta), por empresa y en este navegador. */
const claveDe = (businessId: string) => `opynio_primeros_pasos_${businessId}`;
interface Guardado { widget?: boolean; oculta?: boolean }

const leer = (businessId: string): Guardado => {
    try {
        return JSON.parse(localStorage.getItem(claveDe(businessId)) || '{}') || {};
    } catch {
        return {};
    }
};

interface Paso {
    id: 'perfil' | 'logo' | 'resena' | 'widget';
    texto: string;
    hecho: boolean;
    seccion: DashboardSectionId;
}

/**
 * Lista de primeros pasos del Resumen (#17). Perfil, logo y reseña se miran en los datos de la empresa; el widget
 * vive en la web del cliente y desde aquí no se ve, así que lo marca el dueño. Un paso que su plan no permite no
 * sale: la lista es de cosas que puede hacer ya. Desaparece al completarla o al ocultarla.
 */
const PrimerosPasos: React.FC<{ totalReviews: number }> = ({ totalReviews }) => {
    const { business, profile, adminView } = useBusinessDashboard();
    const { sections } = useDashboardSections();
    const t = useTranslation();
    const [guardado, setGuardado] = useState<Guardado>(() => leer(business.id));

    useEffect(() => setGuardado(leer(business.id)), [business.id]);

    const guardar = (cambio: Guardado) => {
        const nuevo = { ...guardado, ...cambio };
        setGuardado(nuevo);
        try {
            localStorage.setItem(claveDe(business.id), JSON.stringify(nuevo));
        } catch {
            // Sin almacenamiento (navegación privada): vale para esta visita.
        }
    };

    // Un administrador mirando el panel de otro no tiene pasos que dar.
    if (adminView || guardado.oculta) return null;

    const seccion = (id: DashboardSectionId) => sections.find(s => s.id === id)!;
    const conLogo = !!business.logo_url;

    const pasos: Paso[] = [
        {
            id: 'perfil',
            texto: t('businessDashboard.firstStepProfile'),
            hecho: !!business.description?.trim() && !!(business.contact_phone || business.website_url),
            seccion: 'profile',
        },
        ...(conLogo || canEditPaidProfileFields(effectivePlan(profile))
            ? [{ id: 'logo', texto: t('businessDashboard.firstStepLogo'), hecho: conLogo, seccion: 'profile' } as Paso]
            : []),
        { id: 'resena', texto: t('businessDashboard.firstStepReview'), hecho: totalReviews > 0, seccion: 'invitations' },
        ...(guardado.widget || !seccion('widgets').access.locked
            ? [{ id: 'widget', texto: t('businessDashboard.firstStepWidget'), hecho: !!guardado.widget, seccion: 'widgets' } as Paso]
            : []),
    ];
    const hechos = pasos.filter(p => p.hecho).length;
    if (hechos === pasos.length) return null;

    const claseTexto = 'flex-1 min-w-0 min-h-[44px] flex items-center text-sm sm:text-base';

    return (
        <section aria-labelledby="primeros-pasos" className="bg-white dark:bg-zinc-800 p-4 sm:p-5 md:p-6 rounded-lg sm:rounded-xl shadow-sm border dark:border-zinc-700">
            <div className="flex items-center justify-between gap-3 mb-1 sm:mb-2">
                <div className="min-w-0">
                    <h2 id="primeros-pasos" className="text-lg sm:text-xl font-bold dark:text-gray-100">{t('businessDashboard.firstStepsTitle')}</h2>
                    <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400">
                        {t('businessDashboard.firstStepsProgress', { done: String(hechos), total: String(pasos.length) })}
                    </p>
                </div>
                <button type="button" onClick={() => guardar({ oculta: true })} className="flex-shrink-0 min-h-[44px] px-2 text-xs sm:text-sm font-semibold text-gray-500 dark:text-gray-400 hover:underline">
                    {t('businessDashboard.firstStepsHide')}
                </button>
            </div>
            <ul className="divide-y divide-gray-100 dark:divide-zinc-700">
                {pasos.map(paso => (
                    <li key={paso.id} className="flex flex-wrap items-center gap-x-3 py-1">
                        <i className={`text-lg ${paso.hecho ? 'fa-solid fa-circle-check text-brand-green' : 'fa-regular fa-circle text-gray-300 dark:text-zinc-500'}`} aria-hidden="true"></i>
                        {paso.hecho ? (
                            <del className={`${claseTexto} no-underline text-gray-500 dark:text-gray-400`}>{paso.texto}</del>
                        ) : paso.id === 'resena' && seccion('invitations').access.locked ? (
                            // Sin invitaciones en su plan, se consigue con el enlace o el QR de «Comparte tu negocio».
                            <a href="#compartir-negocio" className={`${claseTexto} font-semibold text-gray-800 dark:text-gray-100 hover:text-brand-green`}>{paso.texto}</a>
                        ) : (
                            <Link to={seccion(paso.seccion).subpath} className={`${claseTexto} font-semibold text-gray-800 dark:text-gray-100 hover:text-brand-green`}>{paso.texto}</Link>
                        )}
                        {paso.id === 'widget' && !paso.hecho && (
                            <button type="button" onClick={() => guardar({ widget: true })} className="min-h-[44px] text-xs sm:text-sm font-semibold text-brand-green hover:underline ml-8 sm:ml-0">
                                {t('businessDashboard.firstStepMarkDone')}
                            </button>
                        )}
                    </li>
                ))}
            </ul>
        </section>
    );
};

export default PrimerosPasos;
