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
const MAX_CACHE_SIZE = 1000; // Máximo 1000 páginas en caché (antes: 100)
const RENDER_TIMEOUT = 30000; // 30 segundos timeout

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
    return { html: zlib.gunzipSync(cached.gz).toString('utf8'), vieja: edad >= CACHE_TTL };
}

function setCache(url, html) {
    // Se borra antes de poner: la renovada pasa al final y al llenarse sale la más antigua.
    cache.delete(url);
    if (cache.size >= MAX_CACHE_SIZE) {
        const oldestKey = cache.keys().next().value;
        cache.delete(oldestKey);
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
        browser = await browserLaunchPromise;
        console.log('[BROWSER] Chrome iniciado correctamente');

        // Manejar cierre inesperado
        browser.on('disconnected', () => {
            console.log('[BROWSER] Chrome desconectado, se reiniciará en el próximo request');
            browser = null;
        });

        return browser;
    } finally {
        browserLaunchPromise = null;
    }
}

// ============================================
// ENDPOINTS
// ============================================

// Health check
app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        browserConnected: browser?.isConnected() || false,
        cacheSize: cache.size,
        uptime: process.uptime()
    });
});

// Limpiar caché
app.get('/cache/clear', (req, res) => {
    const size = cache.size;
    cache.clear();
    console.log(`[CACHE] Limpiada (${size} items eliminados)`);
    res.json({ cleared: size });
});

// Dos visitas a la vez a la misma página la preparan una sola vez.
const enCurso = new Map();
function preparar(url) {
    if (!enCurso.has(url)) {
        enCurso.set(url, renderizar(url).then(r => {
            if (r.status === 200) setCache(url, r.html);
            // Ya no existe o se ha movido: fuera la guardada. Con un fallo pasajero (500, 503) se queda.
            else if (r.status === 404 || r.status === 301) cache.delete(url);
            return r;
        }).finally(() => enCurso.delete(url)));
    }
    return enCurso.get(url);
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
async function renderizar(url) {
    let page = null;
    try {
        const browserInstance = await getBrowser();
        page = await browserInstance.newPage();

        // Bloquear recursos innecesarios para acelerar
        await page.setRequestInterception(true);
        page.on('request', (request) => {
            const resourceType = request.resourceType();
            if (['image', 'stylesheet', 'font', 'media'].includes(resourceType)) {
                request.abort();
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

    } catch (error) {
        console.error(`[ERROR] ${url}: ${error.message}`);

        // Si el browser murió o frame detached, resetear
        if (error.message.includes('Target closed') || error.message.includes('Session closed') || error.message.includes('frame was detached')) {
            browser = null;
        }

        return { status: 500 };
    } finally {
        // Siempre cerrar la página
        if (page) {
            try {
                await page.close();
            } catch (e) {
                // Ignorar errores al cerrar
            }
        }
    }
}

// Renderizar página
app.get('/render', async (req, res) => {
    const url = req.query.url;
    if (!url) {
        return res.status(400).send('Missing url parameter');
    }

    // Validar que es una URL de Opynio
    if (!url.includes('web.opynio.com')) {
        return res.status(403).send('Only web.opynio.com URLs allowed');
    }

    const cached = getCached(url);
    if (cached) {
        console.log(`[CACHE HIT${cached.vieja ? ' VIEJA' : ''}] ${url}`);
        if (cached.vieja) renovar(url);
        return res.send(cached.html);
    }

    const r = await preparar(url);
    if (r.status === 301) return res.status(301).set('Location', r.location).set('Cache-Control', 'public, max-age=86400').send('');
    if (r.status === 503) return res.status(503).set('Retry-After', '600').send(r.html);
    if (r.status === 500) return res.status(500).send('Error rendering page');
    return res.status(r.status).send(r.html);
});

// ============================================
// INICIAR SERVIDOR
// ============================================
app.listen(PORT, () => {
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
