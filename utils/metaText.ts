/**
 * Meta descripcion de una pagina con el pais al final («... widgets y mas en Espana.»).
 * Los textos de los locales ya terminan en punto, asi que se quita antes de añadir el pais:
 * sin esto salia «... y mas. en Espana.» (y «..» cuando no hay pais). Se cierra con el mismo
 * signo del texto: en chino y japones «。», no «.».
 */
export const descriptionWithCountry = (base: string, countryInTitle: string): string => {
    const punto = (base || '').match(/([.。।])\s*$/u);
    const texto = punto ? base.slice(0, punto.index) : (base || '');
    return `${texto}${countryInTitle}${punto ? punto[1] : '.'}`;
};
