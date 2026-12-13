// ============================================
// ঝড়ি এলার্ট — Service Worker v2.6.4
// অফলাইন ক্যাশ + ৫-মডেল কনসেনসাস + ১৫-মিনিট প্রিসিশন সর্ব-ঋতু ব্যাকগ্রাউন্ড এলার্ট
// ============================================

const CACHE_NAME = 'jhori-alert-v32';
const DATA_CACHE_NAME = 'jhori-data-store';
const LOCATION_CACHE_KEY = 'jhori-location-data';
const ALERT_CACHE_KEY = 'jhori-alert-state';
const WEATHER_CACHE_KEY = 'jhori-weather-bg';
const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

const ASSETS = [
    './',
    './index.html',
    './style.css?v=2.6.4',
    './data.js?v=2.6.4',
    './app.js?v=2.6.4',
    './manifest.json',
    './icon.jpg',
    'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css'
];

// ============ Install ============
self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE_NAME).then(async (cache) => {
            // একটির নেটওয়ার্ক ত্রুটিতে যেন পুরো SW ইনস্টল ফেল না করে
            await Promise.allSettled(ASSETS.map((url) => cache.add(url)));
        })
    );
    self.skipWaiting();
});

// ============ Activate ============
self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then((keys) => {
            return Promise.all(
                keys.map((k) => {
                    if (k !== CACHE_NAME && k !== DATA_CACHE_NAME) {
                        return caches.delete(k);
                    }
                    return Promise.resolve();
                })
            );
        }).then(() => self.clients.claim())
    );
});

// ============ Fetch (Network-First for App Assets, Pass-Through for APIs/TTS) ============
self.addEventListener('fetch', (e) => {
    const reqUrl = e.request.url;

    // শুধুমাত্র GET রিকোয়েস্ট হ্যান্ডেল করা
    if (e.request.method !== 'GET') return;

    // এক্সটার্নাল API ও TTS অডিও সরাসরি নেটওয়ার্কে পাঠানো (ক্যাশে দূষণ নয়)
    if (reqUrl.includes('api.open-meteo.com') ||
        reqUrl.includes('api.bigdatacloud.net') ||
        reqUrl.includes('ipinfo.io') ||
        reqUrl.includes('nominatim.openstreetmap.org') ||
        reqUrl.includes('api.github.com') ||
        reqUrl.includes('translate.google.com')) {
        return;
    }

    e.respondWith(
        fetch(e.request)
            .then((res) => {
                if (res && res.status === 200 && (res.type === 'basic' || res.type === 'cors')) {
                    const resClone = res.clone();
                    caches.open(CACHE_NAME).then((cache) => {
                        cache.put(e.request, resClone);
                    }).catch(() => {});
                }
                return res;
            })
            .catch(() => {
                return caches.match(e.request, { ignoreSearch: true }).then((cached) => {
                    if (cached) return cached;
                    if (e.request.destination === 'document') {
                        return caches.match('./index.html');
                    }
                    return new Response('Offline', { status: 503, statusText: 'Offline' });
                });
            })
    );
});

// ============ Message Handler ============
self.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || !data.type) return;

    if (data.type === 'SAVE_LOCATION' && data.location) {
        event.waitUntil(
            saveToCache(LOCATION_CACHE_KEY, data.location).then(() => checkWeatherAndAlert())
        );
    }

    if (data.type === 'SAVE_ALERT_SETTINGS' && data.settings) {
        event.waitUntil(saveToCache(ALERT_CACHE_KEY, data.settings));
    }

    if (data.type === 'START_BACKGROUND_CHECK') {
        event.waitUntil(checkWeatherAndAlert());
    }

    if (data.type === 'PING') {
        if (event.ports && event.ports[0]) {
            event.ports[0].postMessage({ type: 'PONG' });
        }
    }
});

// ============ Periodic & One-Time Background Sync ============
self.addEventListener('periodicsync', (event) => {
    if (event.tag === 'weather-check') {
        event.waitUntil(checkWeatherAndAlert());
    }
});

self.addEventListener('sync', (event) => {
    if (event.tag === 'weather-check-sync') {
        event.waitUntil(checkWeatherAndAlert());
    }
});

// ============ Notification Click Handler ============
self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    if (event.action === 'dismiss') return;

    const targetUrl = new URL('./', self.location.href).href;

    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
            for (const client of clientList) {
                if (client.url.startsWith(self.location.origin)) {
                    client.focus();
                    client.postMessage({ type: 'ALERT_CLICKED', url: targetUrl });
                    return;
                }
            }
            return clients.openWindow(targetUrl);
        })
    );
});

// ============ Safe Numeric & Dhaka Time Helpers (Timezone Independent) ============
function safeNumSW(val, fallback = null) {
    if (val === null || val === undefined || val === '') return fallback;
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
}

function parseDhakaISOSW(isoStr) {
    if (!isoStr || typeof isoStr !== 'string') return NaN;
    const hasOffset = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(isoStr);
    return Date.parse(hasOffset ? isoStr : `${isoStr}+06:00`);
}

function getDhakaPartsSW(ms) {
    const d = new Date(ms + DHAKA_OFFSET_MS);
    return {
        hour: d.getUTCHours(),
        dateKey: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
    };
}

const WEATHER_CONSENSUS_MODELS_SW = [
    'ecmwf_ifs025',
    'gfs_seamless',
    'icon_seamless',
    'ukmo_seamless',
    'gem_seamless'
];

function calcMedianSW(sortedNums) {
    if (!sortedNums || sortedNums.length === 0) return null;
    const mid = Math.floor(sortedNums.length / 2);
    return sortedNums.length % 2 === 1
        ? sortedNums[mid]
        : (sortedNums[mid - 1] + sortedNums[mid]) / 2;
}

function calcTrimmedMeanSW(nums) {
    if (!nums || nums.length === 0) return null;
    const sorted = [...nums].sort((a, b) => a - b);
    if (sorted.length >= 4) {
        const inner = sorted.slice(1, -1);
        return inner.reduce((a, b) => a + b, 0) / inner.length;
    }
    return calcMedianSW(sorted);
}

function computeConsensusPrecipAndCodeSW({ ratesMmH, probs, codes }) {
    const validRates = ratesMmH.filter(v => v !== null && v >= 0);
    const sortedRates = [...validRates].sort((a, b) => a - b);
    const medianRate = calcMedianSW(sortedRates) ?? 0;
    const trimmedRate = calcTrimmedMeanSW(sortedRates) ?? 0;

    const rainCount = validRates.filter(v => v >= 0.4).length;
    const modRainCount = validRates.filter(v => v >= 1.5).length;
    const drizzleCount = validRates.filter(v => v >= 0.1).length;

    let rateMmH = medianRate;
    if (rainCount >= 3) {
        rateMmH = Math.max(medianRate, trimmedRate);
    } else if (modRainCount >= 2 && sortedRates.length >= 2) {
        rateMmH = Math.max(trimmedRate, sortedRates[sortedRates.length - 2] * 0.65);
    } else if (rainCount === 2) {
        rateMmH = Math.max(medianRate, trimmedRate * 0.85);
    } else if (drizzleCount >= 3) {
        rateMmH = medianRate;
    }
    rateMmH = Number(Math.max(0, rateMmH).toFixed(2));

    let prob = null;
    const validProbs = (probs || []).filter(v => v !== null && v >= 0);
    if (validProbs.length > 0) {
        prob = Math.round(Math.min(100, Math.max(0, calcTrimmedMeanSW(validProbs))));
    }

    const validCodes = (codes || []).filter(c => c !== null);
    const thunderCodes = validCodes.filter(c => c >= 95);
    const allowThunder = thunderCodes.length >= 2 ||
        (thunderCodes.length === 1 && rateMmH >= 1.5 && (prob === null || prob >= 55));

    let code = 0;
    if (allowThunder) {
        const hailCodes = thunderCodes.filter(c => c === 96 || c === 99);
        code = (hailCodes.length >= 2 || (hailCodes.length === 1 && rateMmH >= 5.0)) ? hailCodes[0] : 95;
    } else if (rateMmH >= 0.1 && (prob === null || prob >= 25 || rainCount >= 2 || rateMmH >= 0.4)) {
        if (rateMmH >= 5.0) code = 65;
        else if (rateMmH >= 1.5) code = 63;
        else if (rateMmH >= 0.4) code = 61;
        else code = 51;
    }
    return { rateMmH, prob, code };
}

function normalizeWeatherPayloadSW(raw) {
    if (!raw || typeof raw !== 'object' || !raw.hourly || !Array.isArray(raw.hourly.time)) return raw;
    const h = raw.hourly;
    const models = WEATHER_CONSENSUS_MODELS_SW.filter(m => Array.isArray(h[`precipitation_${m}`]));
    if (models.length < 2) return raw;

    const len = h.time.length;
    const outPrecip = new Array(len);
    const outProb = new Array(len);
    const outCode = new Array(len);
    const outWind = new Array(len);
    const outGust = new Array(len);

    for (let i = 0; i < len; i++) {
        const rates = models.map(m => Math.max(0, safeNumSW(h[`precipitation_${m}`]?.[i], 0)));
        const probs = models.map(m => safeNumSW(h[`precipitation_probability_${m}`]?.[i], null));
        const codes = models.map(m => safeNumSW(h[`weather_code_${m}`]?.[i], null));
        const cons = computeConsensusPrecipAndCodeSW({ ratesMmH: rates, probs, codes });
        outPrecip[i] = cons.rateMmH;
        outProb[i] = cons.prob ?? 0;
        outCode[i] = cons.code;

        const winds = models.map(m => safeNumSW(h[`wind_speed_10m_${m}`]?.[i], null)).filter(v => v !== null).sort((a, b) => a - b);
        const gusts = models.map(m => safeNumSW(h[`wind_gusts_10m_${m}`]?.[i], null)).filter(v => v !== null).sort((a, b) => a - b);
        outWind[i] = winds.length ? (winds.filter(v => v >= 45).length >= 2 ? winds[winds.length - 2] : calcTrimmedMeanSW(winds)) : 0;
        outGust[i] = gusts.length ? (gusts.filter(v => v >= 62).length >= 2 ? gusts[gusts.length - 2] : calcTrimmedMeanSW(gusts)) : 0;
    }

    h.precipitation = outPrecip;
    h.precipitation_probability = outProb;
    h.weather_code = outCode;
    h.wind_speed_10m = outWind;
    h.wind_gusts_10m = outGust;

    const hourProbMap = new Map();
    for (let i = 0; i < len; i++) {
        hourProbMap.set(String(h.time[i]).slice(0, 13), outProb[i]);
    }

    const m15 = raw.minutely_15;
    if (m15 && Array.isArray(m15.time)) {
        const mModels = WEATHER_CONSENSUS_MODELS_SW.filter(m => Array.isArray(m15[`precipitation_${m}`]));
        if (mModels.length >= 2) {
            const mLen = m15.time.length;
            const mPrecip = new Array(mLen);
            const mCode = new Array(mLen);
            for (let i = 0; i < mLen; i++) {
                const hk = String(m15.time[i]).slice(0, 13);
                const hProb = hourProbMap.has(hk) ? hourProbMap.get(hk) : null;
                const ratesMmH = mModels.map(m => Math.max(0, safeNumSW(m15[`precipitation_${m}`]?.[i], 0)) * 4);
                const codes = mModels.map(m => safeNumSW(m15[`weather_code_${m}`]?.[i], null));
                const cons = computeConsensusPrecipAndCodeSW({
                    ratesMmH,
                    probs: hProb !== null ? [hProb] : [],
                    codes
                });
                mPrecip[i] = Number((cons.rateMmH / 4).toFixed(2));
                mCode[i] = cons.code;
            }
            m15.precipitation = mPrecip;
            m15.weather_code = mCode;
        }
    }

    return raw;
}

// ============ Core Background Weather Check (forecast_days=2 + minutely_15 + 5-model consensus) ============
async function checkWeatherAndAlert() {
    try {
        const location = await getFromCache(LOCATION_CACHE_KEY);
        if (!location || typeof location.lat !== 'number' || typeof location.lon !== 'number') {
            return;
        }

        const alertSettings = (await getFromCache(ALERT_CACHE_KEY)) || {
            alert15: true, alert30: true, alert60: true
        };

        const baseQuery = `latitude=${location.lat}&longitude=${location.lon}` +
            `&hourly=precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_gusts_10m` +
            `&minutely_15=precipitation,weather_code` +
            `&timezone=Asia/Dhaka&forecast_days=2`;
        const url = `https://api.open-meteo.com/v1/forecast?${baseQuery}&models=${WEATHER_CONSENSUS_MODELS_SW.join(',')}`;
        const fallbackUrl = `https://api.open-meteo.com/v1/forecast?${baseQuery}`;

        let response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) {
            response = await fetch(fallbackUrl, { cache: 'no-store' });
        }
        if (!response.ok) throw new Error('Open-Meteo HTTP ' + response.status);
        const weatherData = normalizeWeatherPayloadSW(await response.json());

        await saveToCache(WEATHER_CACHE_KEY, { data: weatherData, timestamp: Date.now() });
        await analyzeAndNotify(weatherData, location, alertSettings);
    } catch (error) {
        console.error('[SW] Weather check error:', error);
    }
}

// ============ Unified Alert Analysis (Matches app.js & Android Java 1:1) ============
async function analyzeAndNotify(weatherData, location, settings, nowMs = Date.now()) {
    if (!weatherData || !weatherData.hourly || !Array.isArray(weatherData.hourly.time)) return;

    const hourly = weatherData.hourly;

    const hourMetaMap = new Map();
    for (let i = 0; i < hourly.time.length; i++) {
        hourMetaMap.set(String(hourly.time[i]).slice(0, 13), {
            prob: Math.round(safeNumSW(hourly.precipitation_probability?.[i], 0)),
            precip: Math.max(0, safeNumSW(hourly.precipitation?.[i], 0)),
            code: safeNumSW(hourly.weather_code?.[i], 0),
            windSpeed: safeNumSW(hourly.wind_speed_10m?.[i], 0),
            windGust: safeNumSW(hourly.wind_gusts_10m?.[i], 0)
        });
    }

    const steps = [];
    const m15 = weatherData.minutely_15;
    if (m15 && Array.isArray(m15.time) && Array.isArray(m15.precipitation)) {
        for (let i = 0; i < m15.time.length; i++) {
            const tMs = parseDhakaISOSW(m15.time[i]);
            if (isNaN(tMs)) continue;
            const diffMin = (tMs - nowMs) / 60000;
            if (diffMin < 5) continue;
            if (diffMin > 75) break;

            const hourKey = String(m15.time[i]).slice(0, 13);
            const hMeta = hourMetaMap.get(hourKey) || { prob: 0, precip: 0, code: 0, windSpeed: 0, windGust: 0 };

            const m15RateMmH = Math.max(0, safeNumSW(m15.precipitation[i], 0)) * 4;
            const m15Code = safeNumSW(m15.weather_code?.[i], 0);
            // hourly-র বজ্রঝড় বা ভারী বৃষ্টি কখনোই minutely_15-এ হারিয়ে যাবে না
            const code = Math.max(m15Code, hMeta.code >= 95 ? hMeta.code : 0);
            const precipMmH = (hMeta.code >= 95 || hMeta.precip >= 1.5)
                ? Math.max(m15RateMmH, hMeta.precip)
                : m15RateMmH;
            const prob = hMeta.prob || (precipMmH >= 0.4 ? 70 : 0);
            steps.push({ tMs, diffMin, precipMmH, prob, code, windSpeed: hMeta.windSpeed, windGust: hMeta.windGust });
        }
    }

    if (steps.length === 0) {
        for (let i = 0; i < hourly.time.length; i++) {
            const tMs = parseDhakaISOSW(hourly.time[i]);
            if (isNaN(tMs)) continue;
            const diffMin = (tMs - nowMs) / 60000;
            if (diffMin < 5) continue;
            if (diffMin > 75) break;

            const precipMmH = Math.max(0, safeNumSW(hourly.precipitation?.[i], 0));
            const prob = Math.round(safeNumSW(hourly.precipitation_probability?.[i], 0));
            const code = safeNumSW(hourly.weather_code?.[i], 0);
            const windSpeed = safeNumSW(hourly.wind_speed_10m?.[i], 0);
            const windGust = safeNumSW(hourly.wind_gusts_10m?.[i], 0);
            steps.push({ tMs, diffMin, precipMmH, prob, code, windSpeed, windGust });
        }
    }

    // ১৮ ঘণ্টার টাইমস্ট্যাম্প-ভিত্তিক ডিডুপ (মধ্যরাত ২৩:৩০ -> ০০:৩০ কী কখনোই মুছে যাবে না!)
    const sentAlerts = (await getFromCache('jhori-sent-alerts')) || {};
    Object.keys(sentAlerts).forEach((key) => {
        const entry = sentAlerts[key];
        const ts = typeof entry === 'number' ? entry : (entry && typeof entry.time === 'number' ? entry.time : 0);
        if (!ts || (nowMs - ts) > 18 * 3600000) delete sentAlerts[key];
    });

    const locationName = location.area || location.upazila || location.name || 'আপনার এলাকা';
    const locIn = toBengaliLocativeSW(locationName);

    for (const st of steps) {
        const isRainWorthy = (st.code >= 95 && (st.prob >= 30 || st.precipMmH >= 0.5)) ||
            (st.precipMmH >= 0.8 && st.prob >= 45) ||
            (st.precipMmH >= 1.5 && st.prob >= 30) ||
            st.precipMmH >= 2.5;
        const isWindWorthy = (st.windSpeed >= 45) || (st.windGust >= 62);
        if (!isRainWorthy && !isWindWorthy) continue;

        const rainType = getRainTypeSW(st.precipMmH, st.code, st.windSpeed, st.windGust);
        const isWindOnly = !isRainWorthy && isWindWorthy;
        const isSevereHazard = st.code >= 95 || isWindWorthy;
        const verb = getHazardVerbSW(rainType);
        const parts = getDhakaPartsSW(st.tMs);
        const timePoss = formatHourBanglaSW(parts.hour) + 'র';
        const slotKey = `${parts.dateKey}_${parts.hour}`;

        // ৬০ মিনিট আগে (৪৫–৭৫ মি.)
        if (settings.alert60 && st.diffMin >= 45 && st.diffMin <= 75) {
            const key = `60_${slotKey}`;
            if (!sentAlerts[key]) {
                sentAlerts[key] = { time: nowMs };
                const advice = isSevereHazard
                    ? 'নিরাপদ আশ্রয়ে থাকুন।'
                    : 'বাইরে গেলে ছাতা সাথে রাখুন এবং সতর্ক থাকুন।';
                await showRainNotification(
                    isWindOnly ? '🌪️ ১ ঘণ্টা আগে ঝড়ো হাওয়ার সতর্কতা' : '⏰ ১ ঘণ্টা আগে সতর্কতা',
                    `${timePoss} দিকে, আর প্রায় ১ ঘণ্টার মধ্যে ${locIn} ${rainType} ${verb}। ${advice}`,
                    isSevereHazard ? 'high' : 'medium'
                );
            }
            break;
        }

        // ৩০ মিনিট আগে (২২–৪৪ মি.)
        if (settings.alert30 && st.diffMin >= 22 && st.diffMin < 45) {
            const key = `30_${slotKey}`;
            if (!sentAlerts[key]) {
                sentAlerts[key] = { time: nowMs };
                await showRainNotification(
                    isWindOnly ? '🌪️ ৩০ মিনিটে ঝড়ো হাওয়া!' : '⚠️ ৩০ মিনিটে বৃষ্টি!',
                    `সতর্কতা! আর ৩০ মিনিটে ${locIn} ${rainType} ${verb}। বাইরে থাকলে নিরাপদ আশ্রয় নিন।`,
                    'high'
                );
            }
            break;
        }

        // ১৫ মিনিট আগে (৫–২১ মি.)
        if (settings.alert15 && st.diffMin >= 5 && st.diffMin < 22) {
            const key = `15_${slotKey}`;
            if (!sentAlerts[key]) {
                sentAlerts[key] = { time: nowMs };
                await showRainNotification(
                    isWindOnly ? '🚨 ১৫ মিনিটে তীব্র ঝড়ো হাওয়া!' : '🚨 মাত্র ১৫ মিনিটে বৃষ্টি!',
                    `জরুরি সতর্কতা! আর মাত্র ১৫ মিনিটে ${locIn} ${rainType} ${verb}! এখনই নিরাপদ স্থানে থাকুন।`,
                    'urgent'
                );
            }
            break;
        }
    }

    await saveToCache('jhori-sent-alerts', sentAlerts);
}

// ============ Show Notification ============
async function showRainNotification(title, body, priority) {
    const vibrationPatterns = {
        urgent: [300, 100, 300, 100, 500, 200, 500],
        high: [200, 100, 200, 100, 300],
        medium: [100, 50, 100, 50, 200]
    };

    try {
        await self.registration.showNotification(title, {
            body,
            icon: './icon.jpg',
            badge: './icon.jpg',
            vibrate: vibrationPatterns[priority] || vibrationPatterns.medium,
            tag: `rain-alert-${priority}`,
            renotify: true,
            requireInteraction: priority === 'urgent' || priority === 'high',
            silent: false,
            data: { url: './', priority, timestamp: Date.now() },
            actions: [
                { action: 'open', title: 'অ্যাপ খুলুন' },
                { action: 'dismiss', title: 'বন্ধ করুন' }
            ]
        });

        const clientList = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of clientList) {
            client.postMessage({ type: 'RAIN_ALERT', title, body, priority });
        }
    } catch (err) {
        console.error('[SW] Notification error:', err);
    }
}

// ============ Unified Classification & Formatting ============
function getRainTypeSW(precipMmH, code, windSpeed = 0, windGust = 0) {
    if (code === 96 || code === 99) return 'বজ্রসহ শিলাবৃষ্টি';
    if (code >= 95) return 'বজ্রসহ ঝড়বৃষ্টি';
    if (windSpeed >= 60 || windGust >= 80) return 'তীব্র ঝড়ো হাওয়া';
    if (precipMmH >= 10.0) return 'অতি ভারী বৃষ্টি';
    if (code === 65 || code === 67 || code === 82 || precipMmH >= 5.0) return 'ভারী বৃষ্টি';
    if (windSpeed >= 45 || windGust >= 62) return 'ঝড়ো হাওয়া';
    if (code === 66 || (code >= 71 && code <= 77) || code === 85 || code === 86) return 'হালকা শিলা বা তুষারবৃষ্টি';
    if (code === 63 || code === 81 || precipMmH >= 1.5) return 'মাঝারি বৃষ্টি';
    if (code === 61 || code === 80 || precipMmH >= 0.4) return 'হালকা বৃষ্টি';
    return 'গুঁড়ি গুঁড়ি বৃষ্টি';
}

function toBengaliLocativeSW(placeName) {
    const raw = String(placeName || '').trim();
    if (!raw) return 'আপনার এলাকায়';
    const norm = raw.normalize ? raw.normalize('NFC') : raw;
    const lastChar = norm.slice(-1);
    const code = lastChar.charCodeAt(0);
    if (code < 0x0980 || code > 0x09FF) return `${norm} এলাকায়`;
    if (norm.endsWith('াঁ') || lastChar === 'া' || lastChar === 'আ') return norm + 'য়';
    if ('িীুূেৈোৌ'.includes(lastChar)) return norm + 'তে';
    if ('ইঈউঊএঐওঔং'.includes(lastChar)) return norm + 'য়ে';
    if (lastChar === 'ৎ') return norm.slice(0, -1) + 'তে';
    return norm + 'ে';
}

function getHazardVerbSW(label) {
    const s = String(label || '');
    if (s.includes('হাওয়া')) return 'বয়ে যেতে পারে';
    if (s.includes('ঝড়') || s.includes('তুষার') || s.includes('শিলা')) return 'হতে পারে';
    return 'শুরু হতে পারে';
}

function formatHourBanglaSW(h) {
    const banglaDigits = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
    const toBangla = (n) => String(n).replace(/[0-9]/g, d => banglaDigits[parseInt(d, 10)]);

    if (h === 0) return 'রাত ১২টা';
    if (h < 4) return 'রাত ' + toBangla(h) + 'টা';
    if (h < 6) return 'ভোর ' + toBangla(h) + 'টা';
    if (h < 12) return 'সকাল ' + toBangla(h) + 'টা';
    if (h === 12) return 'দুপুর ১২টা';
    if (h < 15) return 'দুপুর ' + toBangla(h - 12) + 'টা';
    if (h < 18) return 'বিকেল ' + toBangla(h - 12) + 'টা';
    if (h < 20) return 'সন্ধ্যা ' + toBangla(h - 12) + 'টা';
    return 'রাত ' + toBangla(h - 12) + 'টা';
}

// ============ Cache API Helpers ============
async function saveToCache(key, data) {
    try {
        const cache = await caches.open(DATA_CACHE_NAME);
        const response = new Response(JSON.stringify(data), {
            headers: { 'Content-Type': 'application/json' }
        });
        await cache.put(new Request(`/_data/${key}`), response);
    } catch (e) {
        console.error('[SW] Cache save error:', e);
    }
}

async function getFromCache(key) {
    try {
        const cache = await caches.open(DATA_CACHE_NAME);
        const response = await cache.match(new Request(`/_data/${key}`));
        if (response) return await response.json();
        return null;
    } catch (e) {
        console.error('[SW] Cache read error:', e);
        return null;
    }
}
