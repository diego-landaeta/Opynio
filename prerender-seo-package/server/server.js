const express = require('express');
const puppeteer = require('puppeteer-core');
const zlib = require('zlib');

const app = express();
const PORT = 3002;

// ============================================
// CONFIGURACIÓN - OPTIMIZADO PARA SEO
// ============================================
const CACHE_TTL = 60 * 60 * 1000; // 1 hora: hasta aquí, la página guardada está al día
// Pasada la hora se sigue dando la guardada, al momento, y se prepara otra por detrás.
const CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const MAX_CACHE_SIZE = 5000; // Más que el mapa del sitio. Comprimidas, de 100 a 300 MB si se llena
const RENDER_TIMEOUT = 30000; // 30 segundos timeout
const LIMITE_TOTAL = 55000; // Una página de principio a fin; nginx deja de esperar a los 60 s
const LIMITE_CIERRE = 5000; // Lo que se espera a que Chrome cierre una pestaña

// ============================================
// DIRECCIÓN PEDIDA
// ============================================
// Los únicos parámetros con los que la app enseña otra cosa a un visitante:
// explorar y buscar (q, category), registro (type) y escribir reseña (businessId, producto).
const CON_CONTENIDO = new Set(['q', 'category', 'type', 'businessId', 'producto']);
// Se quitan: campañas, los que la app solo usa con sesión iniciada (plan, billingCycle) e
// invitacion, que marca el enlace como abierto y eso le toca a la persona, no a un buscador.
const SIN_EFECTO = /^(utm_\w+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|ttclid|twclid|yclid|igshid|srsltid|mc_cid|mc_eid|_ga\w*|_gl|plan|billingCycle|invitacion)$/i;

// Devuelve { url, guardable }, o null si no es una página de web.opynio.com.
function leerDireccion(texto) {
    let u;
    try {
        // nginx la pasa tal cual, con sus propios & (y puede repetir los parámetros detrás);
        // a mano suele llegar codificada.
        u = new URL(/^https?:\/\//i.test(texto) ? texto : decodeURIComponent(texto.split('&')[0]));
    } catch (e) {
        return null;
    }
    if (!/^https?:$/.test(u.protocol) || u.hostname !== 'web.opynio.com' || u.port || u.username || u.password) return null;

    const params = new URLSearchParams();
    let guardable = true;
    u.searchParams.sort();
    for (const [nombre, valor] of u.searchParams) {
        if (SIN_EFECTO.test(nombre) || params.has(nombre)) continue;
        // Parámetro desconocido: se prepara la página, pero no ocupa sitio en la caché.
        if (!CON_CONTENIDO.has(nombre)) guardable = false;
        else if (!valor.trim()) continue;
        params.set(nombre, valor);
    }
    u.protocol = 'https:';
    u.hash = '';
    u.search = params.toString();
    u.pathname = u.pathname.replace(/%[0-9a-f]{2}/gi, (x) => x.toUpperCase());
    return { url: u.href, guardable };
}

// ============================================
// CACHÉ EN MEMORIA
// ============================================
const cache = new Map();

// HTML final para el buscador: sin los scripts de la app (si los volvia a ejecutar
// y le fallaba un recurso, la app pintaba encima un 404 con noindex). Se conserva ld+json.
function quitarScripts(html) {
    return html
        .replace(/<script\b(?![^>]*application\/ld\+json)[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<link\b[^>]*rel="modulepreload"[^>]*>/gi, '');
}

// El HTML se guarda comprimido: cabe la semana entera sin llenar la memoria.
function getCached(url) {
    const cached = cache.get(url);
    if (!cached) return null;
    const edad = Date.now() - cached.timestamp;
    if (edad >= CACHE_MAX_AGE) {
        cache.delete(url);
        return null;
    }
    // Al final de la cola, con su fecha: al llenarse salen las que nadie visita.
    cache.delete(url);
    cache.set(url, cached);
    return { html: zlib.gunzipSync(cached.gz).toString('utf8'), vieja: edad >= CACHE_TTL };
}

function setCache(url, html) {
    cache.delete(url);
    if (cache.size >= MAX_CACHE_SIZE) {
        // Sale la que lleva más sin visitarse; antes, las que llevan parámetros (hay infinitas).
        const claves = [...cache.keys()];
        cache.delete(claves.find((k) => k.includes('?')) || claves[0]);
    }
    cache.set(url, { gz: zlib.gzipSync(html), timestamp: Date.now() });
    console.log(`[CACHE SET] ${url} (${cache.size} items en caché)`);
}

// ============================================
// BROWSER MANAGEMENT
// ============================================
let browser = null;
let browserLaunchPromise = null;

async function getBrowser() {
    // Si ya hay un browser válido, usarlo
    if (browser && browser.isConnected()) {
        return browser;
    }

    // Si ya hay un launch en progreso, esperar
    if (browserLaunchPromise) {
        return browserLaunchPromise;
    }

    // Lanzar nuevo browser
    console.log('[BROWSER] Iniciando Chrome...');
    browserLaunchPromise = puppeteer.launch({
        executablePath: '/usr/bin/google-chrome',
        headless: 'new',
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--no-first-run',
            '--disable-extensions',
            '--disable-background-networking',
            '--disable-default-apps',
            '--disable-sync',
            '--disable-translate',
            '--metrics-recording-only',
            '--mute-audio',
            '--no-default-browser-check',
            '--safebrowsing-disable-auto-update'
        ]
    });

    try {
        const nuevo = await browserLaunchPromise;
        browser = nuevo;
        console.log('[BROWSER] Chrome iniciado correctamente');

        // Manejar cierre inesperado
        nuevo.on('disconnected', () => {
            console.log('[BROWSER] Chrome desconectado, se reiniciará en el próximo request');
            // Puede ser uno ya retirado: no se suelta el que lo sustituyó.
            if (browser === nuevo) browser = null;
        });

        return nuevo;
    } finally {
        browserLaunchPromise = null;
    }
}

// Un Chrome que no responde no se usa más: la siguiente página abre otro. Se mata cuando
// las que tenía a medias ya han acabado o vencido, y con él las pestañas que no cerró.
const retirados = new WeakSet();
function retirar(chrome) {
    if (browser === chrome) browser = null;
    if (retirados.has(chrome)) return;
    retirados.add(chrome);
    console.warn('[BROWSER] Chrome no responde, se cambia por otro');
    setTimeout(() => {
        try { chrome.process()?.kill('SIGKILL'); } catch (e) { /* ya no estaba */ }
    }, LIMITE_TOTAL);
}

// Nadie espera al cierre.
function cerrar(chrome, page) {
    const reloj = setTimeout(() => retirar(chrome), LIMITE_CIERRE);
    page.close()
        .catch(() => { if (chrome.isConnected()) retirar(chrome); })
        .finally(() => clearTimeout(reloj));
}

// ============================================
// ENDPOINTS
// ============================================

// Health check
app.get('/health', (req, res) => {
    res.json({
        status: fallosSeguidos >= 5 ? 'con fallos' : 'ok',
        browserConnected: browser?.isConnected() || false,
        cacheSize: cache.size,
        preparando: enCurso.size,
        porRenovar: porRenovar.size,
        fallosSeguidos,
        uptime: process.uptime()
    });
});

// Limpiar caché. Lo que se está preparando es de la versión anterior: ni se guarda ni se comparte.
let version = 0;
app.get('/cache/clear', (req, res) => {
    const size = cache.size;
    version++;
    cache.clear();
    enCurso.clear();
    porRenovar.clear();
    console.log(`[CACHE] Limpiada (${size} items eliminados)`);
    res.json({ cleared: size });
});

// Dos visitas a la vez a la misma página la preparan una sola vez.
const enCurso = new Map();
let fallosSeguidos = 0;
function preparar(url, guardable = true) {
    if (enCurso.has(url)) return enCurso.get(url);
    const suVersion = version;
    const tarea = renderizar(url).then(r => {
        fallosSeguidos = r.status === 500 ? fallosSeguidos + 1 : 0;
        if (suVersion !== version) return r;
        if (r.status === 200 && guardable) setCache(url, r.html);
        // Ya no existe o se ha movido: fuera la guardada. Con un fallo pasajero (500, 503) se queda.
        else if (r.status === 404 || r.status === 301) cache.delete(url);
        return r;
    }).finally(() => { if (enCurso.get(url) === tarea) enCurso.delete(url); });
    enCurso.set(url, tarea);
    return tarea;
}

// Renovar por detrás, de una en una para no quitar sitio a quien está esperando.
const porRenovar = new Set();
let renovando = false;
async function renovar(url) {
    porRenovar.add(url);
    if (renovando) return;
    renovando = true;
    try {
        for (const u of porRenovar) {
            await preparar(u).catch(e => console.error(`[RENOVAR] ${u}: ${e.message}`));
            porRenovar.delete(u);
        }
    } finally {
        renovando = false;
    }
}

// Abre la página en Chrome y devuelve { status, html, location }. No responde a nadie.
// Acaba siempre, como mucho en LIMITE_TOTAL, aunque Chrome se quede colgado en cualquier paso.
async function renderizar(url) {
    let chrome = null, page = null, reloj = null, acabada = false;
    const trabajo = async () => {
        chrome = await getBrowser();
        const nueva = await chrome.newPage();
        // Se abrió fuera de plazo: no queda abierta.
        if (acabada) return cerrar(chrome, nueva);
        page = nueva;
        return fotografiar(page, url);
    };
    const limite = new Promise((_, falla) => {
        reloj = setTimeout(() => falla(new Error(`sin acabar en ${LIMITE_TOTAL / 1000} s`)), LIMITE_TOTAL);
    });
    try {
        return await Promise.race([trabajo(), limite]);
    } catch (error) {
        console.error(`[ERROR] ${url}: ${error.message}`);
        // El browser murió, frame detached, o ni siquiera abre pestañas
        if (chrome && (!page || /Target closed|Session closed|frame was detached/.test(error.message))) retirar(chrome);
        return { status: 500 };
    } finally {
        acabada = true;
        clearTimeout(reloj);
        if (page) cerrar(chrome, page);
    }
}

async function fotografiar(page, url) {
    // Bloquear recursos innecesarios para acelerar
    await page.setRequestInterception(true);
    page.on('request', (request) => {
        const resourceType = request.resourceType();
        if (['image', 'stylesheet', 'font', 'media'].includes(resourceType)) {
            request.abort();
        } else if (resourceType === 'document') {
            // nginx no pone caducidad al index.html y Chrome se lo quedaba: tras publicar
            // seguía saliendo la web anterior. Los assets llevan hash y sí se reutilizan.
            request.continue({ headers: { ...request.headers(), 'cache-control': 'no-cache' } });
        } else {
            request.continue();
        }
    });

    // Configurar viewport y user agent
    await page.setViewport({ width: 1280, height: 800 });
    // IMPORTANTE: NO usar User-Agent de bot para evitar loop con nginx
    await page.setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Prerender');

    // Cada render empieza sin estado: la app guarda idioma/pais en localStorage y,
    // como todas las pestanas comparten contexto, tras renderizar una URL /jp/...
    // las siguientes (tambien /es/...) salian en japones.
    await page.evaluateOnNewDocument(() => { try { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('opynio_cookie_consent', 'denied'); } catch (e) {} });

    console.log(`[RENDER] Iniciando: ${url}`);
    await page.goto(url, {
        waitUntil: 'networkidle2',
        timeout: RENDER_TIMEOUT
    });

    // Esperar un poco más para que React termine
    await new Promise(resolve => setTimeout(resolve, 1000));

    // La ficha puede estar reintentando una consulta: no se fotografia el spinner.
    const cargada = await page
        .waitForFunction(() => !document.querySelector('[aria-busy="true"]'), { timeout: 18000 })
        .then(() => true, () => false);

    // SEO: Detectar si React Router hizo un redirect client-side
    // Si page.url() difiere de la URL original, hubo un navigate()
    const finalUrl = page.url();

    // Normalizar URLs para comparación (quitar trailing slash)
    const normalizeUrl = (u) => { let x = u; try { x = decodeURI(u); } catch (e) {} return x.replace(/\/$/, '') || x; };  // decodeURI: los slugs no latinos (ja/zh/ko) llegan codificados en page.url() y sin codificar en ?url=; sin esto daba un 301 a si misma
    const isRedirect = normalizeUrl(finalUrl) !== normalizeUrl(url) &&
                       !finalUrl.includes('/404');

    if (isRedirect) {
        // React Router redirigió (ej: país incorrecto, slug canonicalización)
        // Devolver HTTP 301 para que Google actualice su índice
        console.log(`[REDIRECT 301] ${url} → ${finalUrl}`);
        return { status: 301, location: finalUrl };
    }

    const html = quitarScripts(await page.content());

    // Fallo pasajero de datos: 503, nunca 404 ni cache. El buscador vuelve mas tarde.
    if (!cargada || html.includes('name="prerender-status-code" content="503"')) {
        console.warn(`[RENDER] Datos no disponibles, 503: ${url}`);
        return { status: 503, html };
    }

    // SEO: Detectar si es página 404 para devolver código HTTP correcto
    // Múltiples señales: URL final con /404, títulos, meta noindex, textos en todos los idiomas
    const is404Page = finalUrl.includes('/404') ||
                      html.includes('<title>404') ||
                      html.includes('noindex, nofollow') ||
                      html.includes('Página No Encontrada') ||
                      html.includes('Page Not Found') ||
                      html.includes('Seite nicht gefunden') ||
                      html.includes('Page non trouvée') ||
                      html.includes('Pagina non trovata') ||
                      html.includes('Página não encontrada');

    console.log(`[RENDER] Completado: ${url}${is404Page ? ' (404)' : ''}`);

    return { status: is404Page ? 404 : 200, html };
}

// Renderizar página
app.get('/render', async (req, res) => {
    const texto = (req.originalUrl.match(/[?&]url=(.+)$/) || [])[1];
    if (!texto) {
        return res.status(400).send('Missing url parameter');
    }

    const pedida = leerDireccion(texto);
    if (!pedida) {
        return res.status(403).send('Only web.opynio.com URLs allowed');
    }
    const { url, guardable } = pedida;

    const cached = getCached(url);
    if (cached) {
        console.log(`[CACHE HIT${cached.vieja ? ' VIEJA' : ''}] ${url}`);
        if (cached.vieja) renovar(url);
        return res.send(cached.html);
    }

    const r = await preparar(url, guardable);
    if (r.status === 301) return res.status(301).set('Location', r.location).set('Cache-Control', 'public, max-age=86400').send('');
    if (r.status === 503) return res.status(503).set('Retry-After', '600').send(r.html);
    if (r.status === 500) return res.status(500).send('Error rendering page');
    return res.status(r.status).send(r.html);
});

// ============================================
// INICIAR SERVIDOR
// ============================================
// Solo desde el propio servidor: nginx entra por 127.0.0.1.
app.listen(PORT, '127.0.0.1', () => {
    console.log(`[SERVER] Prerender corriendo en puerto ${PORT}`);
    console.log(`[CONFIG] Caché TTL: ${CACHE_TTL/1000}s, Max: ${MAX_CACHE_SIZE} items`);
});

// Graceful shutdown
process.on('SIGTERM', async () => {
    console.log('[SERVER] Apagando...');
    if (browser) {
        await browser.close();
    }
    process.exit(0);
});
