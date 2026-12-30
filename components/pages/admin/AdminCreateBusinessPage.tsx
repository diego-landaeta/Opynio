import React, { useState, useEffect, useCallback, useRef } from 'react';
import * as ReactRouterDOM from 'react-router-dom';
import { adminCreateBusiness, isSlugAvailable } from '../../../services/supabaseService';
import type { Business, BusinessHours, Json } from '../../../types';
import { useNotification } from '../../../contexts/NotificationContext';
import { CATEGORIES, COUNTRIES } from '../../../constants';
import { slugify, isValidSlug } from '../../../utils/slugify';
import Meta from '../../Meta';
import L from 'leaflet';
import { useTranslation } from '../../../contexts/i18nContext';
import AdminBackLink, { useUnsavedChangesGuard } from './AdminBackLink';

const orderedDays: (keyof BusinessHours)[] = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
const INITIAL_FORM = { name: '', slug: '', website_url: '', twitter: '', instagram: '', logo_url: '', google_maps_url: '', category: '', description: '', contact_email: '', contact_phone: '', country: 'ES' };

const DaySchedule: React.FC<{ day: keyof BusinessHours; value: { open: string; close: string } | 'cerrado'; onChange: (day: keyof BusinessHours, value: { open: string; close: string } | 'cerrado') => void; }> = ({ day, value, onChange }) => {
    const isClosed = value === 'cerrado';
    const t = useTranslation();
    const handleOpenToggle = () => onChange(day, isClosed ? { open: '09:00', close: '17:00' } : 'cerrado');
    const handleTimeChange = (part: 'open' | 'close', time: string) => {
        if (typeof value === 'object') onChange(day, { ...value, [part]: time });
    };
    return (
        <div className="grid grid-cols-[1fr,2fr] items-center gap-4 py-3">
            <label className="font-medium text-gray-700 dark:text-gray-300 capitalize flex items-center gap-3 cursor-pointer select-none">
                 <input type="checkbox" checked={!isClosed} onChange={handleOpenToggle} className="h-4 w-4 rounded border-gray-300 dark:border-zinc-500 text-brand-green focus:ring-2 focus:ring-offset-2 focus:ring-brand-green" />
                <span>{t(`businessPage.day_${day}`)}</span>
            </label>
            <div className={`grid grid-cols-2 items-center gap-2 transition-opacity ${isClosed ? 'opacity-40 pointer-events-none' : 'opacity-100'}`}>
                <div className="relative"><input type="time" value={isClosed ? '' : value.open} onChange={(e) => handleTimeChange('open', e.target.value)} disabled={isClosed} className="w-full p-2 border border-gray-300 dark:border-zinc-600 rounded-lg focus:ring-2 focus:ring-brand-green focus:border-transparent bg-white dark:bg-zinc-700 text-sm" aria-label={`Hora de apertura para ${day}`} /><i className="fa-regular fa-clock absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none"></i></div>
                <div className="relative"><input type="time" value={isClosed ? '' : value.close} onChange={(e) => handleTimeChange('close', e.target.value)} disabled={isClosed} className="w-full p-2 border border-gray-300 dark:border-zinc-600 rounded-lg focus:ring-2 focus:ring-brand-green focus:border-transparent bg-white dark:bg-zinc-700 text-sm" aria-label={`Hora de cierre para ${day}`} /><i className="fa-regular fa-clock absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none"></i></div>
            </div>
        </div>
    );
};

const AdminCreateBusinessPage: React.FC = () => {
    const navigate = ReactRouterDOM.useNavigate();
    const { showNotification } = useNotification();
    const t = useTranslation();

    const [createdBusiness, setCreatedBusiness] = useState<Business | null>(null);
    const [formData, setFormData] = useState(INITIAL_FORM);
    const [horarios, setHorarios] = useState<BusinessHours>({});
    const [slugAvailable, setSlugAvailable] = useState<boolean | null>(null);
    const [checkingSlug, setCheckingSlug] = useState(false);
    const [location, setLocation] = useState<{ lat: number; lng: number } | null>(null);
    const [addressSearch, setAddressSearch] = useState('');
    const [isSearchingAddress, setIsSearchingAddress] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const mapContainerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<L.Map | null>(null);
    const markerRef = useRef<L.Marker | null>(null);

    // Formulario largo: si hay algo escrito y aun no se ha creado la empresa, salir avisa antes.
    const manualDirty = !createdBusiness && (
        (Object.keys(INITIAL_FORM) as (keyof typeof INITIAL_FORM)[]).some(k => formData[k] !== INITIAL_FORM[k])
        || Object.keys(horarios).length > 0
        || location !== null
    );
    useUnsavedChangesGuard(manualDirty || loading);
    
    useEffect(() => {
        if (mapContainerRef.current && !mapRef.current) {
            mapRef.current = L.map(mapContainerRef.current, { center: [40.416775, -3.703790], zoom: 6 });
            L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(mapRef.current);
            setTimeout(() => mapRef.current?.invalidateSize(), 100);
        }
        const map = mapRef.current;
        if (!map) return;
        if (location) {
            if (!markerRef.current) {
                markerRef.current = L.marker([location.lat, location.lng], { draggable: true }).addTo(map);
                markerRef.current.on('dragend', () => {
                    const newPos = markerRef.current!.getLatLng();
                    setLocation({ lat: newPos.lat, lng: newPos.lng });
                });
            } else {
                markerRef.current.setLatLng([location.lat, location.lng]);
            }
            map.setView([location.lat, location.lng], 15);
        } else if (markerRef.current) {
            markerRef.current.remove();
            markerRef.current = null;
        }
    }, [location, createdBusiness]);

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
        const { id, value } = e.target;
        setFormData(prev => ({ ...prev, [id]: value }));
        // Auto-generate slug when name changes
        if (id === 'name') {
            setFormData(prev => ({ ...prev, slug: slugify(value) }));
        }
    };
    const handleSlugChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
        setFormData(prev => ({ ...prev, slug: value }));
    };
    const handleHorariosChange = useCallback((day: keyof BusinessHours, value: any) => setHorarios(prev => ({ ...prev, [day]: value })), []);

    // Check slug availability
    useEffect(() => {
        if (!formData.slug) {
            setSlugAvailable(null);
            return;
        }
        if (!isValidSlug(formData.slug)) {
            setSlugAvailable(false);
            return;
        }
        const timeoutId = setTimeout(async () => {
            setCheckingSlug(true);
            const available = await isSlugAvailable(formData.slug);
            setSlugAvailable(available);
            setCheckingSlug(false);
        }, 500);
        return () => clearTimeout(timeoutId);
    }, [formData.slug]);
    const handleAddressSearch = async (e: React.MouseEvent) => {
        e.preventDefault();
        if (!addressSearch.trim()) return;
        setIsSearchingAddress(true);
        try {
            const response = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(addressSearch)}`);
            const data = await response.json();
            if (data && data.length > 0) setLocation({ lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) });
            else showNotification(t('adminBulkEdit.addressNotFound'), 'error');
        } catch (error) { showNotification(t('adminBulkEdit.addressSearchError'), 'error'); }
        finally { setIsSearchingAddress(false); }
    };

    const handleCreateBusiness = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);
        setError(null);
        try {
            const { twitter, instagram, slug, ...restFormData } = formData;
            const social_links = { twitter: twitter.trim(), instagram: instagram.trim() };

            // Use slug if provided and valid, otherwise generate from name
            const finalSlug = slug && isValidSlug(slug) && slugAvailable
                ? slug
                : slugify(formData.name);

            const businessData = {
                ...restFormData,
                slug: finalSlug,
                social_links: (social_links.twitter || social_links.instagram) ? social_links : null,
                horarios: Object.keys(horarios).length > 0 ? (horarios as unknown as Json) : null,
                latitude: location?.lat,
                longitude: location?.lng,
            };

            const newBusiness = await adminCreateBusiness(businessData);
            setCreatedBusiness(newBusiness as Business);
            showNotification(t('adminCreateBusiness.businessCreatedSuccess', { name: (newBusiness as Business).name }), 'success');
        } catch (err: any) {
            setError(err.message || 'Error al crear la empresa.');
        } finally {
            setLoading(false);
        }
    };

    // Empezar otra: el mapa se vuelve a montar con el formulario.
    const createAnother = () => {
        mapRef.current?.remove();
        mapRef.current = null;
        markerRef.current = null;
        setFormData(INITIAL_FORM);
        setHorarios({});
        setLocation(null);
        setAddressSearch('');
        setSlugAvailable(null);
        setError(null);
        setCreatedBusiness(null);
    };

    const renderCreated = (business: Business) => (
        <div className="text-center py-6 animate-fade-in-up">
            <i className="fa-solid fa-check-circle text-5xl text-green-500 mb-4" aria-hidden="true"></i>
            <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100">{t('adminCreateBusiness.businessCreatedSuccess', { name: business.name })}</h2>
            <div className="mt-6 flex flex-wrap justify-center gap-4">
                <button type="button" onClick={createAnother} className="px-4 py-2 text-sm font-semibold text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-zinc-700 rounded-lg">{t('adminCreateBusiness.createAnother')}</button>
                <ReactRouterDOM.Link to="/admin/panel" className="px-4 py-2 text-sm font-semibold text-white bg-brand-green rounded-lg">{t('adminCreateBusiness.backToPanel')}</ReactRouterDOM.Link>
            </div>
        </div>
    );

    const renderForm = () => (
        <>
            {error && <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded-lg mb-6">{error}</div>}
                <form onSubmit={handleCreateBusiness} className="space-y-8 animate-fade-in-up">
                    <div>
                        <label htmlFor="name" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('adminCreateBusiness.businessNameRequired')}</label>
                        <input id="name" type="text" value={formData.name} onChange={handleInputChange} required className="w-full p-3 border border-gray-300 dark:border-zinc-600 rounded-lg bg-transparent"/>
                    </div>
                    <div>
                        <label htmlFor="slug" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                            {t('admin.urlManager.slug')} <span className="text-gray-400 font-normal">({t('admin.urlManager.optional')})</span>
                        </label>
                        <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">/{formData.country.toLowerCase()}/empresa/</span>
                            <input
                                id="slug"
                                type="text"
                                value={formData.slug}
                                onChange={handleSlugChange}
                                placeholder={slugify(formData.name) || 'mi_empresa'}
                                className={`w-full p-3 pl-[140px] border rounded-lg bg-transparent ${
                                    slugAvailable === false ? 'border-red-500' : slugAvailable === true ? 'border-green-500' : 'border-gray-300 dark:border-zinc-600'
                                }`}
                            />
                            {checkingSlug && <div className="absolute right-3 top-1/2 -translate-y-1/2"><div className="w-4 h-4 border-2 border-brand-dark border-t-transparent rounded-full animate-spin"></div></div>}
                            {!checkingSlug && slugAvailable === true && <i className="fa-solid fa-check text-green-500 absolute right-3 top-1/2 -translate-y-1/2"></i>}
                            {!checkingSlug && slugAvailable === false && <i className="fa-solid fa-times text-red-500 absolute right-3 top-1/2 -translate-y-1/2"></i>}
                        </div>
                        {slugAvailable === false && formData.slug && (
                            <p className="text-sm text-red-500 mt-1">
                                {!isValidSlug(formData.slug) ? t('admin.urlManager.invalidSlug') : t('admin.urlManager.slugTaken')}
                            </p>
                        )}
                        <p className="text-xs text-gray-500 mt-1">{t('admin.urlManager.slugHelp')}</p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                         <div>
                            <label htmlFor="category" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('adminCreateBusiness.categoryRequired')}</label>
                            <select id="category" value={formData.category} onChange={handleInputChange} required className="w-full p-3 border border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-800 rounded-lg">
                                <option value="" disabled>{t('adminCreateBusiness.selectCategory')}</option>
                                {Object.entries(CATEGORIES).map(([main, subs]) => (
                                    <optgroup key={main} label={t(`categories.${main}`)}>{subs.map(s => <option key={s} value={`${main}:${s}`}>{t(`subcategories.${s}`)}</option>)}</optgroup>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label htmlFor="country" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('adminCreateBusiness.countryRequired')}</label>
                            <select id="country" value={formData.country} onChange={handleInputChange} required className="w-full p-3 border border-gray-300 dark:border-zinc-600 bg-white dark:bg-zinc-800 rounded-lg">
                                {COUNTRIES.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
                            </select>
                        </div>
                     </div>
                    <div><label htmlFor="description" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('adminCreateBusiness.description')}</label><textarea id="description" value={formData.description} onChange={handleInputChange} rows={4} className="w-full p-3 border border-gray-300 dark:border-zinc-600 rounded-lg bg-transparent"/></div>
                    <div><label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('adminCreateBusiness.logoUrl')}</label><input id="logo_url" type="url" value={formData.logo_url} onChange={handleInputChange} placeholder={t('adminCreateBusiness.logoPlaceholder')} className="w-full p-3 border border-gray-300 dark:border-zinc-600 rounded-lg bg-transparent"/></div>
                    <div><h3 className="text-lg font-semibold text-gray-800 dark:text-gray-200 mb-2">{t('adminCreateBusiness.location')}</h3><div className="flex items-center gap-2 mb-4"><input type="text" value={addressSearch} onChange={(e) => setAddressSearch(e.target.value)} placeholder={t('adminCreateBusiness.addressPlaceholder')} className="flex-grow p-3 border border-gray-300 dark:border-zinc-600 rounded-lg bg-transparent"/><button type="button" onClick={handleAddressSearch} disabled={isSearchingAddress} className="bg-brand-dark text-white font-semibold px-4 py-3 rounded-lg w-16 h-[48px] flex items-center justify-center">{isSearchingAddress ? <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div> : <i className="fa-solid fa-search"></i>}</button></div><div ref={mapContainerRef} className="w-full h-80 bg-gray-200 dark:bg-zinc-700 rounded-lg z-0"></div></div>
                    <div><label className="block text-lg font-semibold text-gray-800 dark:text-gray-200 mb-3">{t('adminCreateBusiness.schedule')}</label><div className="p-4 border dark:border-zinc-700 rounded-xl shadow-sm">{orderedDays.map(day=><DaySchedule key={day} day={day} value={horarios[day] ?? 'cerrado'} onChange={handleHorariosChange} />)}</div></div>
                    <div className="pt-4 flex items-center justify-end gap-4 border-t dark:border-zinc-700">
                        <ReactRouterDOM.Link to="/admin/panel" className="text-sm font-semibold text-gray-600 dark:text-gray-300 hover:underline">{t('common.cancel')}</ReactRouterDOM.Link>
                        {/* Con el slug ocupado o invalido (aviso rojo de arriba) no se envia: antes el alta
                            seguia, fallaba con «duplicate key…» o se creaba con otro slug sin avisar. */}
                        <button type="submit" disabled={loading || !formData.name || !formData.category || slugAvailable === false || checkingSlug} className="bg-brand-green text-white font-bold py-2 px-6 rounded-lg disabled:bg-gray-400 flex items-center justify-center gap-2">
                            {loading && <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>}
                            <span>{loading ? t('adminCreateBusiness.creating') : t('adminCreateBusiness.saveAndContinue')}</span>
                        </button>
                    </div>
                </form>
        </>
    );

    return (
        <>
            <Meta title={`${t('adminCreateBusiness.title')} - Admin`} description={t('adminCreateBusiness.title')} />
            <AdminBackLink />
            <div className="max-w-4xl mx-auto bg-white dark:bg-zinc-800 p-8 rounded-xl shadow-lg">
                <h1 className="text-3xl font-extrabold text-gray-800 dark:text-gray-100 mb-6">{t('adminCreateBusiness.title')}</h1>

                {createdBusiness ? renderCreated(createdBusiness) : renderForm()}
            </div>
        </>
    );
};

export default AdminCreateBusinessPage;