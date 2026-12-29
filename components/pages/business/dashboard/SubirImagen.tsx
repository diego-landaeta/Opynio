import React, { useState } from 'react';
import { INVALID_IMAGE_CODE, uploadProductImage } from '../../../../services/supabaseService';
import { useTranslation } from '../../../../contexts/i18nContext';
import { getUserFacingError } from '../../../../utils/userFacingError';

/**
 * Botón «Subir» para una imagen de la empresa (logo o producto). Pegar una URL obliga a alojar la foto en otro
 * sitio, y la mayoría no lo hace. Devuelve la URL pública: guardarla es cosa del formulario que lo usa.
 */
const SubirImagen: React.FC<{ businessId: string; onSubida: (url: string) => void }> = ({ businessId, onSubida }) => {
    const t = useTranslation();
    const [subiendo, setSubiendo] = useState(false);
    const [error, setError] = useState('');

    const subir = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const fichero = e.target.files?.[0];
        e.target.value = '';
        if (!fichero) return;
        setSubiendo(true);
        setError('');
        try {
            onSubida(await uploadProductImage(businessId, fichero));
        } catch (err: any) {
            if (err?.code === INVALID_IMAGE_CODE) {
                // No es una imagen de verdad (p. ej. un texto con extension .png).
                setError(t('businessDashboard.productImageInvalid'));
            } else {
                // Traducido: Storage responde en ingles («The object exceeded...»).
                const info = await getUserFacingError(err, { fallbackKey: 'businessDashboard.productImageUploadFailed' });
                setError(t(info.key));
            }
        } finally {
            setSubiendo(false);
        }
    };

    return (
        <>
            <label className="inline-flex items-center gap-2 min-h-[44px] px-3 rounded-lg text-xs sm:text-sm font-semibold text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-zinc-700 hover:bg-gray-200 dark:hover:bg-zinc-600 cursor-pointer focus-within:ring-2 focus-within:ring-brand-green transition-colors">
                <i className={`fa-solid ${subiendo ? 'fa-spinner fa-spin' : 'fa-arrow-up-from-bracket'}`} aria-hidden="true"></i>
                <span>{subiendo ? t('common.loading') : t('common.upload')}</span>
                <input type="file" accept="image/png, image/jpeg, image/webp, image/gif" className="sr-only" disabled={subiendo} onChange={subir} />
            </label>
            {error && <p className="text-xs text-red-600 dark:text-red-400" role="alert">{error}</p>}
        </>
    );
};

export default SubirImagen;
