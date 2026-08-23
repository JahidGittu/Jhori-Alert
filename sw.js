// ============================================
// ঝড়ি এলার্ট — Service Worker v2
// ব্যাকগ্রাউন্ড আবহাওয়া চেক + নোটিফিকেশন
// ============================================

const CACHE_NAME = 'jhori-alert-v3';
const LOCATION_CACHE_KEY = 'jhori-location-data';
const ALERT_CACHE_KEY = 'jhori-alert-state';
const WEATHER_CACHE_KEY = 'jhori-weather-bg';

const ASSETS = [
    './',
    './index.html',
    './style.css',
    './data.js',
    './app.js',
    './manifest.json',
    'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css'
];

// ============ Install ============
self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            return cache.addAll(ASSETS);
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
                    if (k !== CACHE_NAME) return caches.delete(k);
                })
            );
        }).then(() => {
            // Start background check immediately on activation
            scheduleNextCheck();
        })
    );
    self.clients.claim();
});

// ============ Fetch (Network-First for static assets with offline fallback) ============
self.addEventListener('fetch', (e) => {
    // Pass external APIs directly to network
    if (e.request.url.includes('api.open-meteo.com') ||
        e.request.url.includes('nominatim.openstreetmap.org') ||
        e.request.url.includes('api.github.com')) {
        return;
    }

    e.respondWith(
        fetch(e.request)
            .then((res) => {
                if (res && res.status === 200 && (res.type === 'basic' || res.type === 'cors')) {
                    const resClone = res.clone();
                    caches.open(CACHE_NAME).then((cache) => {
                        cache.put(e.request, resClone);
                    });
                }
                return res;
            })
            .catch(() => {
                return caches.match(e.request).then((cached) => {
                    return cached || (e.request.destination === 'document' ? caches.match('./index.html') : null);
                });
            })
    );
});

// ============ Message Handler (from main app) ============
self.addEventListener('message', (event) => {
    const data = event.data;

    if (data.type === 'SAVE_LOCATION') {
        saveToCache(LOCATION_CACHE_KEY, data.location).then(() => {
            console.log('[SW] Location saved:', data.location.upazila || data.location.name);
            // Start checking immediately when location is set
            checkWeatherAndAlert();
        });
    }

    if (data.type === 'SAVE_ALERT_SETTINGS') {
        saveToCache(ALERT_CACHE_KEY, data.settings);
        console.log('[SW] Alert settings saved:', data.settings);
    }

    if (data.type === 'START_BACKGROUND_CHECK') {
        console.log('[SW] Background check requested by app');
        scheduleNextCheck();
    }

    if (data.type === 'PING') {
        // Keep SW alive
        event.ports && event.ports[0] && event.ports[0].postMessage({ type: 'PONG' });
    }
});

// ============ Periodic Background Sync ============
self.addEventListener('periodicsync', (event) => {
    if (event.tag === 'weather-check') {
        console.log('[SW] Periodic sync triggered: weather-check');
        event.waitUntil(checkWeatherAndAlert());
    }
});

// ============ Regular Sync (fallback) ============
self.addEventListener('sync', (event) => {
    if (event.tag === 'weather-check-sync') {
        console.log('[SW] One-time sync triggered');
        event.waitUntil(checkWeatherAndAlert());
    }
});

// ============ Notification Click Handler ============
self.addEventListener('notificationclick', (event) => {
    event.notification.close();

    const urlToOpen = event.notification.data?.url || '/';

    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
            // If app is already open, focus it
            for (const client of clientList) {
                if (client.url.includes('jhori') || client.url === '/' || client.url.endsWith('/index.html')) {
                    client.focus();
                    client.postMessage({ type: 'ALERT_CLICKED', url: urlToOpen });
                    return;
                }
            }
            // Otherwise open new window
            return clients.openWindow(urlToOpen);
        })
    );
});

// ============ Self-Scheduling Timer ============
let checkTimer = null;

function scheduleNextCheck() {
    if (checkTimer) clearTimeout(checkTimer);
    // Check every 10 minutes
    checkTimer = setTimeout(() => {
        checkWeatherAndAlert().then(() => {
            scheduleNextCheck(); // Reschedule
        });
    }, 10 * 60 * 1000);
    console.log('[SW] Next weather check scheduled in 10 minutes');
}

// ============ Core: Background Weather Check ============
async function checkWeatherAndAlert() {
    try {
        const location = await getFromCache(LOCATION_CACHE_KEY);
        if (!location || !location.lat || !location.lon) {
            console.log('[SW] No location saved, skipping check');
            return;
        }

        const alertSettings = await getFromCache(ALERT_CACHE_KEY) || {
            alert15: true, alert30: true, alert60: true
        };

        console.log('[SW] Checking weather for:', location.upazila || location.name);

        // Fetch weather data from Open-Meteo
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${location.lat}&longitude=${location.lon}` +
            `&hourly=precipitation_probability,precipitation,weathercode` +
            `&timezone=Asia/Dhaka&forecast_days=1`;

        const response = await fetch(url);
        if (!response.ok) throw new Error('API error: ' + response.status);
        const weatherData = await response.json();

        // Cache weather data for reference
        await saveToCache(WEATHER_CACHE_KEY, { data: weatherData, timestamp: Date.now() });

        // Analyze for timed alerts
        await analyzeAndNotify(weatherData, location, alertSettings);

    } catch (error) {
        console.error('[SW] Weather check error:', error);
    }
}

// ============ Alert Analysis ============
async function analyzeAndNotify(weatherData, location, settings) {
    if (!weatherData || !weatherData.hourly) return;

    const hourly = weatherData.hourly;
    const now = new Date();

    // Find current hour index
    let startIdx = 0;
    for (let i = 0; i < hourly.time.length; i++) {
        const t = new Date(hourly.time[i]);
        if (t >= now) { startIdx = i; break; }
    }

    // Get previously sent alerts to avoid duplicates
    const sentAlerts = await getFromCache('jhori-sent-alerts') || {};
    const currentHour = now.getHours();
    const currentDate = now.toDateString();

    // Clean old alerts (older than 24h)
    Object.keys(sentAlerts).forEach(key => {
        if (sentAlerts[key].date !== currentDate) {
            delete sentAlerts[key];
        }
    });

    let alertSent = false;

    for (let i = startIdx; i < Math.min(startIdx + 6, hourly.time.length); i++) {
        const t = new Date(hourly.time[i]);
        const diffMs = t - now;
        const diffMin = diffMs / (1000 * 60);

        if (diffMin < 0) continue;
        if (diffMin > 90) break;

        const prob = hourly.precipitation_probability[i];
        const precip = hourly.precipitation[i] || 0;
        const code = hourly.weathercode[i];

        // CRITICAL: Only alert for REAL rain (precip >= 1.0mm).
        // Probability alone is unreliable in Bangladesh — often 90%+ with 0mm actual rain.
        if (precip < 1.0) continue;

        const rainType = getRainTypeSW(precip, code);
        const timeStr = formatHourBanglaSW(t.getHours());
        const locationName = location.upazila || location.area || location.name || 'আপনার এলাকা';

        // 60 min alert
        if (settings.alert60 && diffMin >= 50 && diffMin <= 70) {
            const key = `60_${i}_${currentDate}`;
            if (!sentAlerts[key]) {
                sentAlerts[key] = { date: currentDate, time: Date.now() };
                await showRainNotification(
                    '⏰ ১ ঘন্টা আগে সতর্কতা',
                    `${locationName}তে আর ১ ঘন্টার মধ্যে ${rainType} শুরু হতে পারে (${timeStr})। ছাতা রাখুন!`,
                    'medium'
                );
                alertSent = true;
            }
        }

        // 30 min alert
        if (settings.alert30 && diffMin >= 20 && diffMin <= 40) {
            const key = `30_${i}_${currentDate}`;
            if (!sentAlerts[key]) {
                sentAlerts[key] = { date: currentDate, time: Date.now() };
                await showRainNotification(
                    '⚠️ ৩০ মিনিটে বৃষ্টি!',
                    `${locationName}তে আর ৩০ মিনিটে ${rainType} শুরু হতে পারে। এখনই আশ্রয় নিন!`,
                    'high'
                );
                alertSent = true;
            }
        }

        // 15 min alert
        if (settings.alert15 && diffMin >= 10 && diffMin <= 20) {
            const key = `15_${i}_${currentDate}`;
            if (!sentAlerts[key]) {
                sentAlerts[key] = { date: currentDate, time: Date.now() };
                await showRainNotification(
                    '🚨 মাত্র ১৫ মিনিটে বৃষ্টি!',
                    `${locationName}তে মাত্র ১৫ মিনিটে ${rainType} শুরু! এখনই ছাতা নিন!`,
                    'urgent'
                );
                alertSent = true;
            }
        }
    }

    // Save sent alerts state
    await saveToCache('jhori-sent-alerts', sentAlerts);

    if (!alertSent) {
        console.log('[SW] No rain alerts needed right now');
    }
}

// ============ Show Notification ============
async function showRainNotification(title, body, priority) {
    console.log(`[SW] Sending notification (${priority}):`, title);

    const vibrationPatterns = {
        'urgent': [300, 100, 300, 100, 500, 200, 500],  // Strong urgent pattern
        'high': [200, 100, 200, 100, 300],                // Moderate alert
        'medium': [100, 50, 100, 50, 200]                 // Gentle reminder
    };

    const icons = {
        'urgent': '🚨',
        'high': '⚠️',
        'medium': '⏰'
    };

    try {
        await self.registration.showNotification(title, {
            body: body,
            icon: './icon.jpg',
            badge: './icon.jpg',
            vibrate: vibrationPatterns[priority] || vibrationPatterns['medium'],
            tag: `rain-alert-${priority}`,
            renotify: true,
            requireInteraction: priority === 'urgent' || priority === 'high',
            silent: false,
            data: {
                url: '/',
                priority: priority,
                timestamp: Date.now()
            },
            actions: [
                { action: 'open', title: '📱 অ্যাপ খুলুন' },
                { action: 'dismiss', title: '❌ বন্ধ করুন' }
            ]
        });

        // Also try to notify any open clients to play audio
        const clientList = await clients.matchAll({ type: 'window' });
        for (const client of clientList) {
            client.postMessage({
                type: 'RAIN_ALERT',
                title: title,
                body: body,
                priority: priority
            });
        }
    } catch (err) {
        console.error('[SW] Notification error:', err);
    }
}

// ============ Helper Functions ============
function getRainTypeSW(precip, code) {
    if (code >= 95) return 'বজ্রসহ ঝড়';
    if (precip >= 10) return 'ভারী বৃষ্টি';
    if (precip >= 5) return 'মাঝারি বৃষ্টি';
    if (precip >= 1) return 'হালকা বৃষ্টি';
    return 'গুঁড়ি গুঁড়ি বৃষ্টি';
}

function formatHourBanglaSW(h) {
    const banglaDigits = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
    const toBangla = (n) => String(n).split('').map(d => banglaDigits[parseInt(d)] || d).join('');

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

// ============ Cache API Helpers (SW can't use localStorage) ============
async function saveToCache(key, data) {
    try {
        const cache = await caches.open('jhori-data-store');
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
        const cache = await caches.open('jhori-data-store');
        const response = await cache.match(new Request(`/_data/${key}`));
        if (response) {
            return await response.json();
        }
        return null;
    } catch (e) {
        console.error('[SW] Cache read error:', e);
        return null;
    }
}
