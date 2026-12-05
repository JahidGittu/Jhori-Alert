// ============================================
// ঝড়ি এলার্ট — Service Worker v2.5.1
// অফলাইন ক্যাশ + ১৫-মিনিট প্রিসিশন ব্যাকগ্রাউন্ড এলার্ট
// ============================================

const CACHE_NAME = 'jhori-alert-v26';
const DATA_CACHE_NAME = 'jhori-data-store';
const LOCATION_CACHE_KEY = 'jhori-location-data';
const ALERT_CACHE_KEY = 'jhori-alert-state';
const WEATHER_CACHE_KEY = 'jhori-weather-bg';
const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

const ASSETS = [
    './',
    './index.html',
    './style.css?v=2.5.1',
    './data.js?v=2.5.1',
    './app.js?v=2.5.1',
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

// ============ Dhaka Time Helpers (Timezone Independent) ============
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

// ============ Core Background Weather Check (forecast_days=2 + minutely_15) ============
async function checkWeatherAndAlert() {
    try {
        const location = await getFromCache(LOCATION_CACHE_KEY);
        if (!location || typeof location.lat !== 'number' || typeof location.lon !== 'number') {
            return;
        }

        const alertSettings = (await getFromCache(ALERT_CACHE_KEY)) || {
            alert15: true, alert30: true, alert60: true
        };

        // forecast_days=2 যাতে রাত ১০:৩০–১২:০০ সময়েও মধ্যরাতের পরের বৃষ্টি মিস না হয়
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${location.lat}&longitude=${location.lon}` +
            `&hourly=precipitation_probability,precipitation,weather_code` +
            `&minutely_15=precipitation,weather_code` +
            `&timezone=Asia/Dhaka&forecast_days=2`;

        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) throw new Error('Open-Meteo HTTP ' + response.status);
        const weatherData = await response.json();

        await saveToCache(WEATHER_CACHE_KEY, { data: weatherData, timestamp: Date.now() });
        await analyzeAndNotify(weatherData, location, alertSettings);
    } catch (error) {
        console.error('[SW] Weather check error:', error);
    }
}

// ============ Unified Alert Analysis (Matches app.js & Android Java 1:1) ============
async function analyzeAndNotify(weatherData, location, settings) {
    if (!weatherData || !weatherData.hourly || !Array.isArray(weatherData.hourly.time)) return;

    const nowMs = Date.now();
    const todayKey = getDhakaPartsSW(nowMs).dateKey;
    const hourly = weatherData.hourly;

    const hourProbMap = new Map();
    for (let i = 0; i < hourly.time.length; i++) {
        hourProbMap.set(String(hourly.time[i]).slice(0, 13), Math.round(Number(hourly.precipitation_probability?.[i]) || 0));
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

            const precipMmH = Math.max(0, Number(m15.precipitation[i]) || 0) * 4;
            const code = Number(m15.weather_code?.[i]) || 0;
            const prob = hourProbMap.get(String(m15.time[i]).slice(0, 13)) ?? (precipMmH >= 0.4 ? 70 : 0);
            steps.push({ tMs, diffMin, precipMmH, prob, code });
        }
    }

    if (steps.length === 0) {
        for (let i = 0; i < hourly.time.length; i++) {
            const tMs = parseDhakaISOSW(hourly.time[i]);
            if (isNaN(tMs)) continue;
            const diffMin = (tMs - nowMs) / 60000;
            if (diffMin < 5) continue;
            if (diffMin > 75) break;

            const precipMmH = Math.max(0, Number(hourly.precipitation?.[i]) || 0);
            const prob = Math.round(Number(hourly.precipitation_probability?.[i]) || 0);
            const code = Number(hourly.weather_code?.[i]) || 0;
            steps.push({ tMs, diffMin, precipMmH, prob, code });
        }
    }

    const sentAlerts = (await getFromCache('jhori-sent-alerts')) || {};
    Object.keys(sentAlerts).forEach((key) => {
        if (sentAlerts[key].date !== todayKey) delete sentAlerts[key];
    });

    const locationName = location.area || location.upazila || location.name || 'আপনার এলাকা';

    for (const st of steps) {
        const isAlertWorthy = st.code >= 95 || (st.precipMmH >= 0.8 && st.prob >= 45) || st.precipMmH >= 1.5;
        if (!isAlertWorthy) continue;

        const rainType = getRainTypeSW(st.precipMmH, st.code);
        const parts = getDhakaPartsSW(st.tMs);
        const timeStr = formatHourBanglaSW(parts.hour);
        const slotKey = `${parts.dateKey}_${parts.hour}`;

        // ৬০ মিনিট আগে (৪৫–৭৫ মি.)
        if (settings.alert60 && st.diffMin >= 45 && st.diffMin <= 75) {
            const key = `60_${slotKey}`;
            if (!sentAlerts[key]) {
                sentAlerts[key] = { date: todayKey, time: nowMs };
                await showRainNotification(
                    '⏰ ১ ঘন্টা আগে সতর্কতা',
                    `${locationName}তে আর ১ ঘন্টার মধ্যে ${rainType} শুরু হতে পারে (${timeStr})। ছাতা রাখুন!`,
                    'medium'
                );
            }
            break;
        }

        // ৩০ মিনিট আগে (২২–৪৪ মি.)
        if (settings.alert30 && st.diffMin >= 22 && st.diffMin < 45) {
            const key = `30_${slotKey}`;
            if (!sentAlerts[key]) {
                sentAlerts[key] = { date: todayKey, time: nowMs };
                await showRainNotification(
                    '⚠️ ৩০ মিনিটে বৃষ্টি!',
                    `${locationName}তে আর ৩০ মিনিটে ${rainType} শুরু হতে পারে। নিরাপদ আশ্রয় নিন!`,
                    'high'
                );
            }
            break;
        }

        // ১৫ মিনিট আগে (৫–২১ মি.)
        if (settings.alert15 && st.diffMin >= 5 && st.diffMin < 22) {
            const key = `15_${slotKey}`;
            if (!sentAlerts[key]) {
                sentAlerts[key] = { date: todayKey, time: nowMs };
                await showRainNotification(
                    '🚨 মাত্র ১৫ মিনিটে বৃষ্টি!',
                    `${locationName}তে মাত্র ১৫ মিনিটে ${rainType} শুরু হতে পারে! এখনই ছাতা নিন!`,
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
function getRainTypeSW(precipMmH, code) {
    if (code === 96 || code === 99) return 'বজ্রসহ শিলাবৃষ্টি';
    if (code >= 95) return 'বজ্রসহ ঝড়বৃষ্টি';
    if (precipMmH >= 10.0) return 'অতি ভারী বৃষ্টি';
    if (code === 65 || code === 67 || code === 82 || precipMmH >= 5.0) return 'ভারী বৃষ্টি';
    if (code === 63 || code === 81 || precipMmH >= 1.5) return 'মাঝারি বৃষ্টি';
    if (code === 61 || code === 80 || precipMmH >= 0.4) return 'হালকা বৃষ্টি';
    return 'গুঁড়ি গুঁড়ি বৃষ্টি';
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
