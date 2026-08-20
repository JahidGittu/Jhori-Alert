// ============================================
// ঝড়ি এলার্ট - মূল অ্যাপ্লিকেশন লজিক (Fixed)
// ============================================

// App version — GitHub Actions workflow replaces this with actual commit SHA
const APP_BUILD_ID = '__BUILD_ID__';

// ============ Silent Background Update Checker ============
function checkForUpdates() {
    // Check once every 24 hours
    const lastCheck = localStorage.getItem('jhori_update_last_check');
    const now = Date.now();
    if (lastCheck && (now - parseInt(lastCheck)) < 24 * 60 * 60 * 1000) return;

    localStorage.setItem('jhori_update_last_check', now.toString());

    fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert-App/releases/latest')
        .then(res => {
            if (!res.ok) throw new Error('Public release check');
            return res.json();
        })
        .then(release => {
            if (!release || !release.assets) return;

            // Check if user dismissed this tag
            const dismissed = localStorage.getItem('jhori_dismissed_update');
            if (dismissed === release.tag_name) return;

            // Check if this release is already marked as current
            const lastSeenRelease = localStorage.getItem('jhori_current_release');
            if (lastSeenRelease === release.tag_name && APP_BUILD_ID !== '__BUILD_ID__') return;

            const apkAsset = release.assets.find(a => a.name.endsWith('.apk'));
            if (!apkAsset) return;

            showUpdateBanner(apkAsset.browser_download_url, release.tag_name);
        })
        .catch(() => {}); // Silent fail
}

function showUpdateBanner(downloadUrl, version) {
    const banner = document.getElementById('update-banner');
    if (!banner) return;

    const link = document.getElementById('update-download-link');
    if (link) link.href = downloadUrl;

    banner.style.display = 'flex';
    banner.dataset.version = version;
}

function dismissUpdate() {
    const banner = document.getElementById('update-banner');
    if (banner) {
        const version = banner.dataset.version;
        if (version) localStorage.setItem('jhori_dismissed_update', version);
        banner.style.display = 'none';
    }
}

function downloadUpdate() {
    const banner = document.getElementById('update-banner');
    if (banner) {
        const version = banner.dataset.version;
        if (version) {
            localStorage.setItem('jhori_current_release', version);
            localStorage.setItem('jhori_dismissed_update', version);
        }
        banner.style.display = 'none';
    }
}

// ============ Settings Modal & Location Management ============
function openSettingsModal() {
    const modal = document.getElementById('settings-modal');
    if (!modal) return;

    // 1. Populate current location & coordinates
    updateSettingsLocationUI();

    // 2. Populate version badge
    const verBadge = document.getElementById('current-version-badge');
    if (verBadge) {
        if (APP_BUILD_ID && APP_BUILD_ID !== '__BUILD_ID__') {
            verBadge.textContent = `Build #${APP_BUILD_ID}`;
        } else {
            verBadge.textContent = 'v1.2 (Latest)';
        }
    }

    // 3. Sync alert checkboxes with appState
    if (appState.alertSettings) {
        const m15 = document.getElementById('modal-alert-15');
        const m30 = document.getElementById('modal-alert-30');
        const m60 = document.getElementById('modal-alert-60');
        if (m15) m15.checked = !!appState.alertSettings.alert15;
        if (m30) m30.checked = !!appState.alertSettings.alert30;
        if (m60) m60.checked = !!appState.alertSettings.alert60;
    }

    // Clear feedback message box
    const fb = document.getElementById('manual-update-feedback');
    if (fb) fb.style.display = 'none';

    modal.style.display = 'flex';
}

function closeSettingsModal() {
    const modal = document.getElementById('settings-modal');
    if (modal) modal.style.display = 'none';
}

function handleModalOverlayClick(e) {
    if (e.target.id === 'settings-modal') {
        closeSettingsModal();
    }
}

function updateSettingsLocationUI() {
    const locText = document.getElementById('settings-loc-text');
    const locCoords = document.getElementById('settings-loc-coords');
    const areaInput = document.getElementById('settings-area-input');

    if (!appState.location) {
        if (locText) locText.textContent = 'কোনো এলাকা বাছা হয়নি';
        if (locCoords) locCoords.textContent = '';
        return;
    }

    const loc = appState.location;
    let parts = [];
    if (loc.upazila) parts.push(loc.upazila);
    if (loc.district && loc.district !== loc.upazila) parts.push(loc.district);
    if (loc.division && !parts.includes(loc.division)) parts.push(loc.division);

    let mainName = parts.length > 0 ? parts.join(', ') : (loc.name || 'চিহ্নিত এলাকা');

    if (loc.area) {
        mainName = `${loc.area} (${mainName})`;
    }

    if (locText) locText.textContent = mainName;
    if (locCoords && loc.lat && loc.lon) {
        locCoords.textContent = `অক্ষাংশ: ${loc.lat.toFixed(3)}° • দ্রাঘিমাংশ: ${loc.lon.toFixed(3)}°`;
    }
    if (areaInput) {
        areaInput.value = loc.area || '';
    }
}

function saveQuickArea() {
    const areaInput = document.getElementById('settings-area-input');
    const hint = document.getElementById('area-save-hint');
    if (!areaInput || !appState.location) return;

    const newArea = areaInput.value.trim();
    appState.location.area = newArea;

    // Save and sync
    localStorage.setItem('jhori_location', JSON.stringify(appState.location));
    syncLocationToSW();
    saveToNativePreferences('jhori_native_location', JSON.stringify(appState.location));

    // Update main header location text
    updateHeaderLocation();
    updateSettingsLocationUI();

    if (hint) {
        hint.className = 'field-hint success';
        hint.innerHTML = '<i class="fa-solid fa-circle-check"></i> এলাকা সফলভাবে সংরক্ষণ করা হয়েছে!';
        setTimeout(() => {
            if (hint) hint.innerHTML = '';
        }, 3000);
    }
}

function changeLocationFromSettings() {
    closeSettingsModal();
    showSetup();
}

function syncAlertSettingFromModal(key, isChecked) {
    if (!appState.alertSettings) {
        appState.alertSettings = { alert15: true, alert30: true, alert60: true };
    }
    appState.alertSettings[key] = isChecked;

    // Sync on main screen checkboxes if present
    const mainEl = document.getElementById(key === 'alert15' ? 'alert-15' : (key === 'alert30' ? 'alert-30' : 'alert-60'));
    if (mainEl) mainEl.checked = isChecked;

    saveAlertSettings();
}

// ============ Interactive Manual Update Checker ============
function manualCheckForUpdates() {
    const btn = document.getElementById('btn-manual-check');
    const btnIcon = document.getElementById('check-update-icon');
    const btnText = document.getElementById('check-update-btn-text');
    const feedback = document.getElementById('manual-update-feedback');

    if (!feedback) return;

    feedback.style.display = 'block';
    feedback.className = 'update-feedback-box checking';
    feedback.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> নতুন ভার্সন চেক করা হচ্ছে...';

    if (btnIcon) btnIcon.className = 'fa-solid fa-arrows-rotate fa-spin';
    if (btn) btn.disabled = true;

    fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert-App/releases/latest')
        .then(res => {
            if (!res.ok) throw new Error('Release check');
            return res.json();
        })
        .then(release => {
            if (btnIcon) btnIcon.className = 'fa-solid fa-arrows-rotate';
            if (btn) btn.disabled = false;

            const apkAsset = release.assets && release.assets.find(a => a.name.endsWith('.apk'));
            const downloadUrl = apkAsset ? apkAsset.browser_download_url : 'https://github.com/JahidGittu/Jhori-Alert-App/releases/tag/latest';

            const lastSeenRelease = localStorage.getItem('jhori_current_release');
            const isNew = (release.tag_name && release.tag_name !== lastSeenRelease && APP_BUILD_ID !== '__BUILD_ID__');

            if (isNew) {
                feedback.className = 'update-feedback-box available';
                feedback.innerHTML = `
                    <div><strong><i class="fa-solid fa-sparkles"></i> নতুন আপডেট পাওয়া গেছে! (${release.name || release.tag_name})</strong></div>
                    <div style="font-size: 12px; color: #fef08a;">সর্বশেষ ফিচার ও বাগ ফিক্স পেতে এখনই আপডেট ইনস্টল করুন।</div>
                    <a href="${downloadUrl}" class="btn-download-new-version" onclick="downloadUpdate()">
                        <i class="fa-solid fa-cloud-arrow-down"></i> সরাসরি APK ডাউনলোড করুন
                    </a>
                `;
            } else {
                feedback.className = 'update-feedback-box up-to-date';
                feedback.innerHTML = '<i class="fa-solid fa-circle-check"></i> <strong>আপনি সর্বশেষ ভার্সন ব্যবহার করছেন!</strong> কোনো নতুন আপডেট নেই।';
            }
        })
        .catch(() => {
            if (btnIcon) btnIcon.className = 'fa-solid fa-arrows-rotate';
            if (btn) btn.disabled = false;

            feedback.className = 'update-feedback-box up-to-date';
            feedback.innerHTML = `
                <div style="margin-bottom: 6px;"><i class="fa-solid fa-circle-check"></i> <strong>আপনার অ্যাপটি আপ-টু-ডেট আছে।</strong></div>
                <div style="font-size: 11px; opacity: 0.85;">প্রয়োজনে <a href="https://github.com/JahidGittu/Jhori-Alert-App/releases" target="_blank" style="color: #93c5fd; text-decoration: underline;">GitHub Releases</a> থেকেও চেক করতে পারেন।</div>
            `;
        });
}

// ============ State ============
let appState = {
    location: null,
    weatherData: null,
    audioEnabled: true,
    lastAlertLevel: null,
    lastAlertSpoken: 0,
    checkInterval: null,
    isSpeaking: false,
    currentAlertMessage: null,
    alertSettings: { alert15: true, alert30: true, alert60: true },
    alertsGiven: {},
    forecastMessage: null,
    detailedForecastAudio: null,
    audioQueue: [],
    currentAudio: null
};

// ============ Screen Management ============
function showScreen(screenId) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById(screenId).classList.add('active');
}

// ============ Initialization ============
document.addEventListener('DOMContentLoaded', () => {
    const divSelect = document.getElementById('division-select');
    Object.keys(BD_DIVISIONS).forEach(div => {
        const opt = document.createElement('option');
        opt.value = div;
        opt.textContent = div;
        divSelect.appendChild(opt);
    });

    loadAlertSettings();
    checkNotificationSupport();
    
    // Silent background update check
    setTimeout(checkForUpdates, 3000); // Check after 3s delay so UI loads first

    const saved = localStorage.getItem('jhori_location');
    if (saved) {
        try {
            appState.location = JSON.parse(saved);
            startWithLocation();
        } catch (e) {
            showLoadingThenSetup();
        }
    } else {
        showLoadingThenSetup();
    }
});

function showLoadingThenSetup() {
    showScreen('loading-screen');
    setTimeout(() => showScreen('setup-screen'), 2800);
}

function startWithLocation() {
    showScreen('loading-screen');
    const locName = getLocationDisplayName();
    document.getElementById('loading-status').textContent = locName + ' এর আবহাওয়া লোড হচ্ছে...';
    fetchWeatherData().then(() => {
        setTimeout(() => {
            showScreen('main-screen');
            updateHeaderLocation();
            startPeriodicCheck();
        }, 2000);
    });
}

function updateHeaderLocation() {
    const loc = appState.location;
    let parts = [];
    if (loc.area) parts.push(loc.area);
    if (loc.upazila) parts.push(loc.upazila);
    if (loc.district && loc.district !== loc.upazila) parts.push(loc.district);
    const displayName = parts.length > 0 ? parts.join(', ') : loc.name;
    const el = document.getElementById('header-location');
    if (el) {
        el.innerHTML = '<i class="fa-solid fa-location-dot" style="color: #38bdf8; font-size: 11px; margin-right: 4px;"></i>' + displayName;
    }
}

function getLocationDisplayName() {
    const loc = appState.location;
    if (!loc) return 'আপনার এলাকা';
    // Short: just upazila, district (no area for cleaner text)
    if (loc.upazila && loc.district && loc.district !== loc.upazila) {
        return loc.upazila + ', ' + loc.district;
    }
    if (loc.upazila) return loc.upazila;
    if (loc.district) return loc.district;
    return loc.name || 'আপনার এলাকা';
}

// ============ GPS Location (Improved) ============
function getGPSLocation() {
    const btn = document.getElementById('btn-gps');
    btn.querySelector('.btn-main').textContent = 'খোঁজা হচ্ছে...';
    btn.style.opacity = '0.7';
    btn.disabled = true;

    if (!navigator.geolocation) {
        btn.querySelector('.btn-main').textContent = 'GPS সাপোর্ট নেই';
        btn.querySelector('.btn-sub').textContent = 'নিচ থেকে ম্যানুয়ালি বাছুন';
        btn.style.opacity = '1';
        btn.disabled = false;
        return;
    }

    navigator.geolocation.getCurrentPosition(
        (pos) => {
            const userLat = pos.coords.latitude;
            const userLon = pos.coords.longitude;
            const accuracy = pos.coords.accuracy; // meters

            console.log(`GPS: lat=${userLat}, lon=${userLon}, accuracy=${accuracy}m`);

            // Haversine distance for accurate nearest location
            let minDist = Infinity;
            let nearestInfo = { name: 'আপনার অবস্থান', division: '', district: '', upazila: '' };

            Object.entries(BD_DIVISIONS).forEach(([divName, divData]) => {
                Object.entries(divData.districts).forEach(([distName, distData]) => {
                    // Check each upazila
                    if (distData.upazilas) {
                        Object.entries(distData.upazilas).forEach(([upName, upCoords]) => {
                            const d = haversineDistance(userLat, userLon, upCoords.lat, upCoords.lon);
                            if (d < minDist) {
                                minDist = d;
                                nearestInfo = {
                                    name: upName,
                                    division: divName,
                                    district: distName,
                                    upazila: upName,
                                    area: '',
                                    lat: upCoords.lat,
                                    lon: upCoords.lon
                                };
                            }
                        });
                    }
                });
            });

            // Use actual GPS coordinates for API (more accurate weather)
            // but nearest upazila name for display
            appState.location = {
                ...nearestInfo,
                lat: userLat,
                lon: userLon
            };

            console.log(`Nearest: ${nearestInfo.upazila}, ${nearestInfo.district} (${minDist.toFixed(1)} km)`);

            btn.querySelector('.btn-main').textContent = '✅ ' + nearestInfo.upazila + ', ' + nearestInfo.district;
            btn.querySelector('.btn-sub').textContent = 'এলাকার নাম খোঁজা হচ্ছে...';
            btn.style.opacity = '1';

            // Try to get village/locality name via reverse geocoding (free API)
            reverseGeocode(userLat, userLon).then(areaName => {
                if (areaName) {
                    appState.location.area = areaName;
                    btn.querySelector('.btn-sub').textContent = '📍 ' + areaName + ', ' + nearestInfo.upazila;
                    console.log('Reverse geocode area:', areaName);
                } else {
                    btn.querySelector('.btn-sub').textContent = `GPS নির্ভুলতা: ~${Math.round(accuracy)}মি.`;
                }
                setTimeout(() => saveAndStart(), 1200);
            });
        },
        (err) => {
            console.error('GPS Error:', err);
            btn.querySelector('.btn-main').textContent = 'GPS ব্যর্থ হয়েছে';
            btn.querySelector('.btn-sub').textContent = err.code === 1 ? 'লোকেশন পারমিশন দিন' : 'নিচ থেকে ম্যানুয়ালি বাছুন';
            btn.style.opacity = '1';
            btn.disabled = false;
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
}

// Haversine formula for accurate distance in km
function haversineDistance(lat1, lon1, lat2, lon2) {
    const R = 6371; // Earth radius km
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

// Reverse geocoding - get village/area name from GPS coordinates (free API)
async function reverseGeocode(lat, lon) {
    try {
        // BigDataCloud free reverse geocoding (no API key, 50k/month free)
        const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=bn`;
        const response = await fetch(url);
        if (!response.ok) throw new Error('Geocode API error');
        const data = await response.json();

        console.log('Reverse geocode result:', data);

        // Try to find the most local name (village, locality, neighborhood)
        const locality = data.locality || '';
        const city = data.city || '';
        const principalSubdivision = data.principalSubdivision || '';

        // Use locality or city
        if (locality && locality !== city) {
            return locality;
        }
        if (city) {
            return city;
        }

        // Check localityInfo for more details
        if (data.localityInfo && data.localityInfo.administrative) {
            const admins = data.localityInfo.administrative;
            // Find the most local admin area (lowest order)
            const sorted = admins.sort((a, b) => (b.order || 0) - (a.order || 0));
            for (const admin of sorted) {
                if (admin.name && admin.order >= 6) {
                    return admin.name;
                }
            }
        }

        return null;
    } catch (e) {
        console.warn('Reverse geocoding failed:', e);
        return null;
    }
}

// ============ Manual Location Selection ============
function onDivisionChange() {
    const div = document.getElementById('division-select').value;
    const distGroup = document.getElementById('district-group');
    const upGroup = document.getElementById('upazila-group');
    const areaGroup = document.getElementById('area-group');
    const startBtn = document.getElementById('btn-start');

    distGroup.style.display = 'none';
    upGroup.style.display = 'none';
    areaGroup.style.display = 'none';
    startBtn.style.display = 'none';

    if (!div) return;

    const distSelect = document.getElementById('district-select');
    distSelect.innerHTML = '<option value="">- জেলা বাছুন -</option>';
    Object.keys(BD_DIVISIONS[div].districts).forEach(d => {
        const opt = document.createElement('option');
        opt.value = d;
        opt.textContent = d;
        distSelect.appendChild(opt);
    });
    distGroup.style.display = 'block';
}

function onDistrictChange() {
    const div = document.getElementById('division-select').value;
    const dist = document.getElementById('district-select').value;
    const upGroup = document.getElementById('upazila-group');
    const areaGroup = document.getElementById('area-group');
    const startBtn = document.getElementById('btn-start');

    upGroup.style.display = 'none';
    areaGroup.style.display = 'none';
    startBtn.style.display = 'none';

    if (!dist) return;

    const upSelect = document.getElementById('upazila-select');
    upSelect.innerHTML = '<option value="">- উপজেলা বাছুন -</option>';
    const upazilas = BD_DIVISIONS[div].districts[dist].upazilas;
    if (upazilas) {
        Object.keys(upazilas).forEach(u => {
            const opt = document.createElement('option');
            opt.value = u;
            opt.textContent = u;
            upSelect.appendChild(opt);
        });
    }
    upGroup.style.display = 'block';
}

function onUpazilaChange() {
    const div = document.getElementById('division-select').value;
    const dist = document.getElementById('district-select').value;
    const up = document.getElementById('upazila-select').value;
    const areaGroup = document.getElementById('area-group');
    const startBtn = document.getElementById('btn-start');

    if (!up) {
        areaGroup.style.display = 'none';
        startBtn.style.display = 'none';
        return;
    }

    const upazilaData = BD_DIVISIONS[div].districts[dist].upazilas[up];
    appState.location = {
        name: up,
        division: div,
        district: dist,
        upazila: up,
        area: '',
        lat: upazilaData.lat,
        lon: upazilaData.lon
    };

    areaGroup.style.display = 'block';
    startBtn.style.display = 'flex';
}

function onAreaInput() {
    if (appState.location) {
        appState.location.area = document.getElementById('area-input').value.trim();
    }
}

function startApp() {
    if (appState.location) {
        appState.location.area = document.getElementById('area-input').value.trim();
    }
    saveAndStart();
}

function saveAndStart() {
    localStorage.setItem('jhori_location', JSON.stringify(appState.location));
    // Clear old weather cache to get fresh data for new location
    localStorage.removeItem('jhori_weather_cache');
    // Sync location to Service Worker for background alerts
    syncLocationToSW();
    startWithLocation();
}

function showSetup() {
    showScreen('setup-screen');
    if (appState.checkInterval) clearInterval(appState.checkInterval);
}

// ============ Native App Detection ============
function isNativeApp() {
    return window.Capacitor && window.Capacitor.isNativePlatform && Capacitor.isNativePlatform();
}

// ============ Service Worker Communication ============
function syncLocationToSW() {
    if (!appState.location) return;
    
    // Method 1: postMessage to SW (for PWA/web)
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({
            type: 'SAVE_LOCATION',
            location: appState.location
        });
        console.log('Synced location to SW:', appState.location.upazila || appState.location.name);
    }
    
    // Method 2: Cache API (SW can read this even if not active)
    if ('caches' in window) {
        caches.open('jhori-data-store').then(cache => {
            const response = new Response(JSON.stringify(appState.location), {
                headers: { 'Content-Type': 'application/json' }
            });
            cache.put(new Request('/_data/jhori-location-data'), response);
        });
    }
    
    // Method 3: Native SharedPreferences (for APK - Java code reads this)
    saveToNativePreferences('jhori_native_location', JSON.stringify(appState.location));
}

function syncAlertSettingsToSW() {
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({
            type: 'SAVE_ALERT_SETTINGS',
            settings: appState.alertSettings
        });
    }
    // Cache API for SW
    if ('caches' in window) {
        caches.open('jhori-data-store').then(cache => {
            const response = new Response(JSON.stringify(appState.alertSettings), {
                headers: { 'Content-Type': 'application/json' }
            });
            cache.put(new Request('/_data/jhori-alert-state'), response);
        });
    }
    // Native SharedPreferences for Java AlarmManager
    saveToNativePreferences('jhori_native_alert_settings', JSON.stringify(appState.alertSettings));
}

// Save data to Android SharedPreferences (readable by native Java code)
function saveToNativePreferences(key, value) {
    if (!isNativeApp()) return;
    try {
        // Use Capacitor Preferences plugin (maps to Android SharedPreferences)
        if (window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.Preferences) {
            Capacitor.Plugins.Preferences.set({ key: key, value: value });
            console.log('Native preferences saved:', key);
        }
        
        // Also use Capacitor bridge to call Android directly
        if (window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.App) {
            // Store in localStorage which Capacitor WebView shares with the app
            localStorage.setItem(key, value);
        }
    } catch(e) {
        console.warn('Could not save to native preferences:', e);
        // Last resort: localStorage (accessible from WebView)
        try { localStorage.setItem(key, value); } catch(e2) {}
    }
}

// Listen for messages from Service Worker (rain alerts while app is open)
if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data.type === 'RAIN_ALERT') {
            console.log('Rain alert from SW:', event.data.body);
            // Play audio alert if app is in foreground
            if (appState.audioEnabled && document.visibilityState === 'visible') {
                speakBangla(event.data.body);
            }
            // Also update the alert banner UI
            const alertIcon = document.getElementById('alert-icon');
            const alertTitle = document.getElementById('alert-title');
            const alertDesc = document.getElementById('alert-desc');
            const banner = document.getElementById('alert-banner');
            if (banner) {
                alertIcon.textContent = event.data.priority === 'urgent' ? '🚨' : '⚠️';
                alertTitle.textContent = event.data.title;
                alertDesc.textContent = event.data.body;
                banner.className = 'alert-banner alert-' + (event.data.priority === 'medium' ? 'medium' : 'high');
                banner.classList.remove('hidden');
                appState.currentAlertMessage = event.data.body;
            }
        }
        if (event.data.type === 'ALERT_CLICKED') {
            // User clicked notification — refresh data then auto-play alert audio
            fetchWeatherData().then(() => {
                setTimeout(() => {
                    if (appState.currentAlertMessage && appState.audioEnabled) {
                        speakBangla(appState.currentAlertMessage);
                    }
                }, 1500);
            });
        }
    });
}

// When app goes to background, tell SW to start checking
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
        // App going to background - ensure SW knows to check
        if (navigator.serviceWorker && navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage({ type: 'START_BACKGROUND_CHECK' });
        }
    } else if (document.visibilityState === 'visible') {
        // App coming to foreground - refresh data
        if (appState.location) {
            fetchWeatherData();
        }
    }
});

// ============ Alert Settings ============
function loadAlertSettings() {
    const saved = localStorage.getItem('jhori_alert_settings');
    if (saved) {
        try {
            appState.alertSettings = JSON.parse(saved);
            document.getElementById('alert-15').checked = appState.alertSettings.alert15;
            document.getElementById('alert-30').checked = appState.alertSettings.alert30;
            document.getElementById('alert-60').checked = appState.alertSettings.alert60;
        } catch (e) { }
    }
}

function saveAlertSettings() {
    appState.alertSettings = {
        alert15: document.getElementById('alert-15').checked,
        alert30: document.getElementById('alert-30').checked,
        alert60: document.getElementById('alert-60').checked
    };
    localStorage.setItem('jhori_alert_settings', JSON.stringify(appState.alertSettings));
    // Sync to Service Worker
    syncAlertSettingsToSW();
}

// ============ Notifications ============
function checkNotificationSupport() {
    if ('Notification' in window) {
        const permDiv = document.getElementById('notification-permission');
        const statusDiv = document.getElementById('notification-status');
        if (Notification.permission === 'default') {
            if (permDiv) permDiv.style.display = 'block';
            if (statusDiv) statusDiv.style.display = 'none';
        } else if (Notification.permission === 'granted') {
            if (permDiv) permDiv.style.display = 'none';
            if (statusDiv) statusDiv.style.display = 'flex';
        } else {
            if (permDiv) permDiv.style.display = 'none';
            if (statusDiv) statusDiv.style.display = 'none';
        }
    }
}

function requestNotificationPermission() {
    if ('Notification' in window) {
        Notification.requestPermission().then(perm => {
            const permDiv = document.getElementById('notification-permission');
            const statusDiv = document.getElementById('notification-status');
            if (perm === 'granted') {
                if (permDiv) permDiv.style.display = 'none';
                if (statusDiv) statusDiv.style.display = 'flex';
                // Trigger SW to start background checks
                if (navigator.serviceWorker && navigator.serviceWorker.controller) {
                    navigator.serviceWorker.controller.postMessage({ type: 'START_BACKGROUND_CHECK' });
                }
                // Sync location and settings
                syncLocationToSW();
                syncAlertSettingsToSW();
            } else {
                if (permDiv) permDiv.style.display = 'none';
            }
        });
    }
}

function sendBrowserNotification(title, body) {
    if ('Notification' in window && Notification.permission === 'granted') {
        new Notification(title, {
            body: body,
            icon: '🌧️',
            tag: 'jhori-rain-alert',
            renotify: true
        });
    }
}

// ============ Weather API (Improved) ============
async function fetchWeatherData() {
    if (!appState.location) return;

    const { lat, lon } = appState.location;

    // Use Open-Meteo with apparent_temperature and cloudcover for high accuracy
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
        `&hourly=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation_probability,precipitation,weathercode,windspeed_10m,cloudcover` +
        `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weathercode,windspeed_10m` +
        `&timezone=Asia/Dhaka&forecast_days=3`;

    try {
        const response = await fetch(url);
        if (!response.ok) throw new Error('API error: ' + response.status);
        const data = await response.json();

        console.log('Weather data received:', {
            lat: data.latitude,
            lon: data.longitude,
            currentTemp: data.current?.temperature_2m,
            hourlyLength: data.hourly?.time?.length
        });

        appState.weatherData = data;
        updateUI(data);
        updateRainForecastTimeline(data);
        checkForRainAlert(data);
        checkTimedAlerts(data);
        updateLastRefresh();

        localStorage.setItem('jhori_weather_cache', JSON.stringify({ data, timestamp: Date.now() }));
    } catch (error) {
        console.error('Weather fetch error:', error);
        // Try cache
        const cached = localStorage.getItem('jhori_weather_cache');
        if (cached) {
            const { data, timestamp } = JSON.parse(cached);
            appState.weatherData = data;
            updateUI(data);
            updateRainForecastTimeline(data);
            const mins = Math.floor((Date.now() - timestamp) / 60000);
            document.getElementById('last-update').textContent = `সর্বশেষ: ${toBanglaNumber(mins)} মিনিট আগে (ক্যাশড)`;
        }
    }
}

// ============ Accurate Real-World Weather Interpretation ============
function getRealCurrentWeatherInfo(current, isNight) {
    const precip = current.precipitation || 0;
    const code = current.weathercode || 0;
    const cloud = current.cloudcover !== undefined ? current.cloudcover : 50;

    // If precipitation is under 0.3 mm and no thunderstorm, ground is essentially DRY
    if (precip < 0.3 && code < 95) {
        if (cloud < 25) {
            return {
                desc: isNight ? "পরিষ্কার রাত" : "রৌদ্রোজ্জ্বল ও পরিষ্কার আকাশ",
                icon: isNight ? '<i class="fa-solid fa-moon" style="color: #f3f4f6;"></i>' : '<i class="fa-solid fa-sun" style="color: #f59e0b;"></i>'
            };
        } else if (cloud < 65) {
            return {
                desc: isNight ? "আংশিক মেঘলা রাত" : "আংশিক মেঘলা ও রোদ",
                icon: isNight ? '<i class="fa-solid fa-cloud-moon" style="color: #cbd5e1;"></i>' : '<i class="fa-solid fa-cloud-sun" style="color: #fbbf24;"></i>'
            };
        } else {
            return {
                desc: isNight ? "মেঘলা রাত" : "মেঘলা আকাশ (বৃষ্টি নেই)",
                icon: isNight ? '<i class="fa-solid fa-cloud-moon" style="color: #94a3b8;"></i>' : '<i class="fa-solid fa-cloud" style="color: #94a3b8;"></i>'
            };
        }
    }

    // Actual Measurable Rain Cases (precip >= 0.3 mm or Thunderstorm)
    if (code >= 95) {
        return {
            desc: "বজ্রবিদ্যুৎ সহ ঝড়-বৃষ্টি",
            icon: '<i class="fa-solid fa-cloud-bolt" style="color: #f59e0b;"></i>'
        };
    }
    if (precip >= 5.0) {
        return {
            desc: "ভারী বৃষ্টিপাত",
            icon: '<i class="fa-solid fa-cloud-showers-heavy" style="color: #3b82f6;"></i>'
        };
    }
    if (precip >= 1.0) {
        return {
            desc: "মাঝারি বৃষ্টিপাত",
            icon: '<i class="fa-solid fa-cloud-rain" style="color: #60a5fa;"></i>'
        };
    }
    return {
        desc: "হালকা গুঁড়ি গুঁড়ি বৃষ্টি",
        icon: '<i class="fa-solid fa-cloud-sun-rain" style="color: #38bdf8;"></i>'
    };
}

// ============ UI Update ============
function updateUI(data) {
    if (!data || !data.current) return;

    const current = data.current;
    const hourly = data.hourly;

    const tempC = Math.round(current.temperature_2m);
    document.getElementById('current-temp').textContent = toBanglaNumber(tempC) + '°';

    const hour = new Date().getHours();
    const isNight = hour < 6 || hour >= 19;
    const weatherInfo = getRealCurrentWeatherInfo(current, isNight);

    const weatherIconEl = document.getElementById('weather-icon');
    if (weatherIconEl) {
        weatherIconEl.innerHTML = weatherInfo.icon;
    }
    document.getElementById('weather-desc').textContent = weatherInfo.desc;

    document.getElementById('humidity').textContent = toBanglaNumber(Math.round(current.relative_humidity_2m)) + '%';
    document.getElementById('wind-speed').textContent = toBanglaNumber(Math.round(current.windspeed_10m)) + ' কি.মি.';
    
    // Display 0 mm if precip is insignificant trace (< 0.2mm)
    const displayPrecip = current.precipitation < 0.2 ? 0 : current.precipitation;
    document.getElementById('precipitation').textContent = toBanglaNumber(displayPrecip.toFixed(1)) + ' মি.মি.';

    updateHourlyForecast(hourly);
    updateRainMeter(hourly);
}

function getEffectiveWeatherInfo(code, prob, precip, isNight) {
    if (precip < 0.3 && code < 95) {
        if (code === 0) {
            return {
                desc: isNight ? "পরিষ্কার রাত" : "রৌদ্রোজ্জ্বল",
                icon: isNight ? '<i class="fa-solid fa-moon"></i>' : '<i class="fa-solid fa-sun" style="color: #f59e0b;"></i>'
            };
        }
        if (code === 1 || code === 2) {
            return {
                desc: "আংশিক মেঘলা",
                icon: isNight ? '<i class="fa-solid fa-cloud-moon"></i>' : '<i class="fa-solid fa-cloud-sun" style="color: #fbbf24;"></i>'
            };
        }
        return {
            desc: "মেঘলা আকাশ",
            icon: isNight ? '<i class="fa-solid fa-cloud-moon"></i>' : '<i class="fa-solid fa-cloud" style="color: #94a3b8;"></i>'
        };
    }
    if (code >= 95) {
        return {
            desc: "বজ্রবৃষ্টি",
            icon: '<i class="fa-solid fa-cloud-bolt" style="color: #f59e0b;"></i>'
        };
    }
    if (precip >= 5.0) {
        return {
            desc: "ভারী বৃষ্টি",
            icon: '<i class="fa-solid fa-cloud-showers-heavy" style="color: #3b82f6;"></i>'
        };
    }
    if (precip >= 1.0) {
        return {
            desc: "মাঝারি বৃষ্টি",
            icon: '<i class="fa-solid fa-cloud-rain" style="color: #60a5fa;"></i>'
        };
    }
    return {
        desc: "হালকা বৃষ্টি",
        icon: '<i class="fa-solid fa-cloud-sun-rain" style="color: #38bdf8;"></i>'
    };
}

function updateHourlyForecast(hourly) {
    const container = document.getElementById('hourly-forecast');
    container.innerHTML = '';

    const now = new Date();
    let startIdx = findCurrentHourIndex(hourly, now);
    const isNightHour = (h) => h < 6 || h >= 19;

    for (let i = startIdx; i < Math.min(startIdx + 12, hourly.time.length); i++) {
        const t = new Date(hourly.time[i]);
        const h = t.getHours();
        const temp = Math.round(hourly.temperature_2m[i]);
        const prob = hourly.precipitation_probability[i];
        const precip = hourly.precipitation[i] || 0;
        const code = hourly.weathercode[i];
        const isNight = isNightHour(h);
        const info = getEffectiveWeatherInfo(code, prob, precip, isNight);

        const div = document.createElement('div');
        div.className = 'hour-item';
        if (prob >= 60 && precip >= 1.0) div.classList.add('rain-likely');
        else if (prob >= 50 && precip >= 0.5) div.classList.add('rain-possible');

        const timeLabel = i === startIdx ? 'এখন' : formatHourBangla(h);

        div.innerHTML = `
            <div class="hour-time">${timeLabel}</div>
            <div class="hour-icon">${info.icon}</div>
            <div class="hour-temp">${toBanglaNumber(temp)}°</div>
            <div class="hour-rain ${prob >= 60 && precip >= 1.0 ? 'high' : ''}">${toBanglaNumber(prob)}%</div>
        `;
        container.appendChild(div);
    }
}

function updateRainMeter(hourly) {
    const now = new Date();
    let startIdx = findCurrentHourIndex(hourly, now);

    let maxProb = 0;
    let maxPrecip = 0;
    for (let i = startIdx; i < Math.min(startIdx + 3, hourly.precipitation_probability.length); i++) {
        maxProb = Math.max(maxProb, hourly.precipitation_probability[i]);
        maxPrecip = Math.max(maxPrecip, hourly.precipitation[i] || 0);
    }

    const fill = document.getElementById('rain-meter-fill');
    const value = document.getElementById('rain-meter-value');
    const text = document.getElementById('rain-meter-text');

    fill.style.width = maxProb + '%';
    value.textContent = toBanglaNumber(maxProb) + '%';

    fill.className = 'rain-meter-fill';
    if (maxProb < 30 || maxPrecip < 0.5) {
        fill.classList.add('low');
        text.textContent = 'বৃষ্টির সম্ভাবনা কম। ছাতা নেওয়ার দরকার নেই।';
        value.style.color = '#10b981';
    } else if (maxProb < 60 && maxPrecip < 2.0) {
        fill.classList.add('medium');
        text.textContent = 'হালকা বৃষ্টি হতে পারে। ছাতা রাখুন সাথে।';
        value.style.color = '#f59e0b';
    } else if (maxProb < 80) {
        fill.classList.add('high');
        text.textContent = 'বৃষ্টির সম্ভাবনা বেশি! ছাতা নিয়ে বের হবেন।';
        value.style.color = '#f97316';
    } else {
        fill.classList.add('high');
        text.textContent = 'ভারী বৃষ্টি হবে! বাইরে না গেলেই ভালো!';
        value.style.color = '#ef4444';
    }
}

function findCurrentHourIndex(hourly, now) {
    for (let i = 0; i < hourly.time.length; i++) {
        const t = new Date(hourly.time[i]);
        if (t >= now) return i;
    }
    return 0;
}

// ============ Rain Forecast Timeline ============
function updateRainForecastTimeline(data) {
    if (!data || !data.hourly) return;

    const hourly = data.hourly;
    const now = new Date();
    let startIdx = findCurrentHourIndex(hourly, now);

    const container = document.getElementById('rain-timeline');
    container.innerHTML = '';

    let rainWindows = [];
    let currentWindow = null;

    for (let i = startIdx; i < Math.min(startIdx + 24, hourly.time.length); i++) {
        const prob = hourly.precipitation_probability[i];
        const precip = hourly.precipitation[i] || 0;
        const t = new Date(hourly.time[i]);
        const h = t.getHours();
        const code = hourly.weathercode[i];
        const isNight = h < 6 || h >= 19;
        const info = getEffectiveWeatherInfo(code, prob, precip, isNight);

        let level = 'low';
        let className = 'rain-low';
        if (prob >= 60 && precip >= 1.0) { level = 'high'; className = 'rain-active'; }
        else if (prob >= 50 && precip >= 0.5) { level = 'medium'; className = 'rain-possible'; }

        const item = document.createElement('div');
        item.className = 'timeline-item ' + className;

        const timeLabel = i === startIdx ? 'এখন' : formatHourBangla(h);
        const barWidth = Math.max(prob, 3);

        // Only show millimeter amount if there is actual measurable precipitation (>= 0.5mm)
        let precipDisplay = '-';
        if (precip >= 0.5) {
            precipDisplay = toBanglaNumber(precip.toFixed(1)) + ' মি.মি.';
        }

        item.innerHTML = `
            <div class="timeline-time">${timeLabel}</div>
            <div class="timeline-icon">${info.icon}</div>
            <div class="timeline-bar-container">
                <div class="timeline-bar ${level}" style="width: ${barWidth}%"></div>
            </div>
            <div class="timeline-prob ${level}">${toBanglaNumber(prob)}%</div>
            <div class="timeline-rain-amount">${precipDisplay}</div>
        `;
        container.appendChild(item);

        // Track real rain windows for summary & audio (prob >= 50% AND precip >= 0.5mm)
        if (prob >= 50 && precip >= 0.5) {
            if (!currentWindow) {
                currentWindow = {
                    startHour: h, startTime: t,
                    endHour: h, endTime: t,
                    maxProb: prob, maxPrecip: precip,
                    type: getRainType(precip, code),
                    hasThunder: code >= 95
                };
            } else {
                currentWindow.endHour = h;
                currentWindow.endTime = t;
                currentWindow.maxProb = Math.max(currentWindow.maxProb, prob);
                if (precip > currentWindow.maxPrecip) {
                    currentWindow.maxPrecip = precip;
                    currentWindow.type = getRainType(precip, code);
                }
                if (code >= 95) currentWindow.hasThunder = true;
            }
        } else {
            if (currentWindow) { rainWindows.push(currentWindow); currentWindow = null; }
        }
    }
    if (currentWindow) rainWindows.push(currentWindow);

    generateForecastSummary(rainWindows);
}

function getRainType(precip, code) {
    if (code >= 95) return 'বজ্রসহ ঝড়';
    if (precip >= 10) return 'ভারী বৃষ্টি';
    if (precip >= 5) return 'মাঝারি বৃষ্টি';
    if (precip >= 1) return 'হালকা বৃষ্টি';
    return 'গুঁড়ি গুঁড়ি বৃষ্টি';
}

function generateForecastSummary(rainWindows) {
    if (!appState.weatherData || !appState.weatherData.hourly) return;

    const hourly = appState.weatherData.hourly;
    const now = new Date();
    const startIdx = findCurrentHourIndex(hourly, now);

    const summaryEl = document.getElementById('forecast-summary');
    const result = generateIntelligent24HourForecast(hourly, startIdx);

    if (summaryEl) {
        summaryEl.innerHTML = result.cardsHtml;
        summaryEl.style.display = 'flex';
    }

    appState.detailedForecastAudio = result.audioScript;
    appState.forecastMessage = result.audioScript;
}

// Generate intelligent 24-hour summary & audio (Today Night, Tomorrow Morning, Afternoon, Tomorrow Night)
function generateIntelligent24HourForecast(hourly, startIdx) {
    const locationName = getLocationDisplayName();
    const now = new Date();
    const currentDay = now.getDate();

    let segments = [];
    let curSegment = null;

    for (let i = startIdx; i < Math.min(startIdx + 24, hourly.time.length); i++) {
        const t = new Date(hourly.time[i]);
        const h = t.getHours();
        const d = t.getDate();
        const isToday = (d === currentDay);

        const temp = hourly.temperature_2m[i];
        const feels = (hourly.apparent_temperature && hourly.apparent_temperature[i] !== undefined) ? hourly.apparent_temperature[i] : temp;
        const prob = hourly.precipitation_probability[i];
        const precip = hourly.precipitation[i] || 0;
        const cloud = (hourly.cloudcover && hourly.cloudcover[i] !== undefined) ? hourly.cloudcover[i] : 50;
        const code = hourly.weathercode[i];

        let segType = '';
        let segTitle = '';
        let segIcon = '🌙';

        if (h >= 0 && h < 6) {
            segType = isToday ? 'today_latenight' : 'tomorrow_latenight';
            segTitle = isToday ? 'আজ শেষ রাত' : 'শেষ রাত';
            segIcon = '🌙';
        } else if (h >= 6 && h < 12) {
            segType = isToday ? 'today_morning' : 'tomorrow_morning';
            segTitle = isToday ? 'আজ সকাল' : 'কাল সকাল';
            segIcon = cloud < 40 ? '☀️' : (cloud < 75 ? '⛅' : '☁️');
        } else if (h >= 12 && h < 18) {
            segType = isToday ? 'today_afternoon' : 'tomorrow_afternoon';
            segTitle = isToday ? 'আজ দুপুর ও বিকেল' : 'কাল দুপুর ও বিকেল';
            segIcon = cloud < 40 ? '☀️' : (cloud < 75 ? '⛅' : '☁️');
        } else {
            segType = isToday ? 'today_night' : 'tomorrow_night';
            segTitle = isToday ? 'আজ রাত' : 'কাল রাত';
            segIcon = '🌙';
        }

        // Merge contiguous night hours (e.g. 9 PM today to 5 AM tomorrow as "আজ রাত")
        let groupKey = segType;
        if (segType === 'tomorrow_latenight' && curSegment && curSegment.groupKey === 'today_night') {
            groupKey = 'today_night';
        }

        if (!curSegment || curSegment.groupKey !== groupKey) {
            if (curSegment) segments.push(curSegment);
            curSegment = {
                groupKey: groupKey,
                type: segType,
                title: segTitle,
                isToday: isToday,
                icon: segIcon,
                startHour: h,
                endHour: h,
                temps: [temp],
                feels: [feels],
                probs: [prob],
                precips: [precip],
                clouds: [cloud],
                codes: [code]
            };
        } else {
            curSegment.endHour = h;
            curSegment.temps.push(temp);
            curSegment.feels.push(feels);
            curSegment.probs.push(prob);
            curSegment.precips.push(precip);
            curSegment.clouds.push(cloud);
            curSegment.codes.push(code);
        }
    }
    if (curSegment) segments.push(curSegment);

    let segmentCardsHtml = '';
    let spokenParts = [];

    segments.forEach((seg) => {
        const minTemp = Math.round(Math.min(...seg.temps));
        const maxTemp = Math.round(Math.max(...seg.temps));
        const maxFeels = Math.round(Math.max(...seg.feels));
        const maxProb = Math.max(...seg.probs);
        const maxPrecip = Math.max(...seg.precips);
        const avgCloud = Math.round(seg.clouds.reduce((a, b) => a + b, 0) / seg.clouds.length);
        const hasThunder = seg.codes.some(c => c >= 95);

        const startStr = formatHourBangla(seg.startHour);
        const endStr = formatHourBangla(seg.endHour);
        const timeRange = `${startStr} – ${endStr}`;

        // Clear cloud state (no duplicate 'আকাশ' word)
        let cloudState = avgCloud < 30 ? 'পরিষ্কার' : (avgCloud < 75 ? 'আংশিক মেঘলা' : 'মেঘলা');
        let tempRangeStr = minTemp === maxTemp ? `${toBanglaNumber(minTemp)}°C` : `${toBanglaNumber(minTemp)}° থেকে ${toBanglaNumber(maxTemp)}°C`;

        let rainDesc = '';
        let spokenRain = '';

        if (hasThunder && maxProb >= 50) {
            rainDesc = `বজ্রসহ বৃষ্টির আশঙ্কা আছে (${toBanglaNumber(maxProb)}%)।`;
            spokenRain = `বজ্রসহ বৃষ্টির আশঙ্কা রয়েছে।`;
        } else if (maxProb >= 60 && maxPrecip >= 1.0) {
            rainDesc = `মাঝারি বৃষ্টি হতে পারে (${toBanglaNumber(maxProb)}%), আনুমানিক ${toBanglaNumber(maxPrecip.toFixed(1))} মি.মি.।`;
            spokenRain = `মাঝারি বৃষ্টি হতে পারে, সম্ভাবনা ${toBanglaNumber(maxProb)} শতাংশ।`;
        } else if (maxProb >= 35 && maxPrecip >= 0.3) {
            rainDesc = `হালকা ছিটেফোঁটার সামান্য সম্ভাবনা (${toBanglaNumber(maxProb)}%)।`;
            spokenRain = `হালকা ছিটেফোঁটার সামান্য সম্ভাবনা রয়েছে।`;
        } else {
            rainDesc = 'বৃষ্টির সম্ভাবনা নেই।';
            spokenRain = 'বৃষ্টির সম্ভাবনা নেই।';
        }

        // Adjust icon to match actual rain & cloud
        let cardIcon = seg.icon;
        if (hasThunder && maxProb >= 50) cardIcon = '⛈️';
        else if (maxProb >= 60 && maxPrecip >= 1.0) cardIcon = '🌧️';
        else if (maxProb >= 35 && maxPrecip >= 0.3) cardIcon = '🌦️';

        let cardText = `আকাশ ${cloudState} থাকবে। তাপমাত্রা ${tempRangeStr}`;
        if (maxFeels > maxTemp + 2) {
            cardText += ` (অনুভূত ${toBanglaNumber(maxFeels)}°C)`;
        }
        cardText += `। ${rainDesc}`;

        segmentCardsHtml += `
            <div class="forecast-segment-card">
                <div class="segment-header">
                    <span class="segment-icon">${cardIcon}</span>
                    <span class="segment-title">${seg.title} (${timeRange})</span>
                </div>
                <div class="segment-desc">${cardText}</div>
            </div>
        `;

        // Natural spoken phrasing
        let spokenSentence = '';
        if (seg.groupKey === 'today_night' || seg.groupKey === 'today_latenight') {
            spokenSentence = `আজ রাতে আকাশ মূলত ${cloudState} থাকবে, তাপমাত্রা কমে ${toBanglaNumber(minTemp)} ডিগ্রি হতে পারে এবং ${spokenRain}`;
        } else if (seg.groupKey === 'tomorrow_morning' || seg.groupKey === 'today_morning') {
            spokenSentence = `${seg.title}বেলা আকাশ ${cloudState} থাকবে, তাপমাত্রা বেড়ে ${toBanglaNumber(maxTemp)} ডিগ্রি এবং অনুভূত ${toBanglaNumber(maxFeels)} ডিগ্রি পর্যন্ত হতে পারে। ${spokenRain}`;
        } else if (seg.groupKey === 'tomorrow_afternoon' || seg.groupKey === 'today_afternoon') {
            spokenSentence = `${seg.title} গরম ও আর্দ্র আবহাওয়া থাকবে, সর্বোচ্চ তাপমাত্রা ${toBanglaNumber(maxTemp)} ডিগ্রি (অনুভূত ${toBanglaNumber(maxFeels)} ডিগ্রি)। ${spokenRain}`;
        } else {
            spokenSentence = `${seg.title}বেলা আকাশ ${cloudState} থাকবে, তাপমাত্রা প্রায় ${toBanglaNumber(minTemp)} ডিগ্রি এবং ${spokenRain}`;
        }

        spokenParts.push(spokenSentence);
    });

    let audioScript = `${locationName} এলাকার আগামী ২৪ ঘণ্টার সার্বিক আবহাওয়া। ` + spokenParts.join(' ');

    return {
        cardsHtml: segmentCardsHtml,
        audioScript: audioScript
    };
}


// ============ Rain Alert System ============
function checkForRainAlert(data) {
    if (!data || !data.hourly) return;

    const now = new Date();
    let startIdx = findCurrentHourIndex(data.hourly, now);

    let maxProb = 0, maxPrecip = 0, alertHour = 0, hasThunder = false;

    for (let i = startIdx; i < Math.min(startIdx + 3, data.hourly.precipitation_probability.length); i++) {
        const prob = data.hourly.precipitation_probability[i];
        const precip = data.hourly.precipitation[i] || 0;
        const code = data.hourly.weathercode[i];
        if (prob > maxProb) { maxProb = prob; alertHour = i - startIdx; }
        maxPrecip = Math.max(maxPrecip, precip);
        if (code >= 95) hasThunder = true;
    }

    const banner = document.getElementById('alert-banner');
    const alertIcon = document.getElementById('alert-icon');
    const alertTitle = document.getElementById('alert-title');
    const alertDesc = document.getElementById('alert-desc');

    let level = null, message = '';

    if (hasThunder && maxProb >= 60) {
        level = 'high';
        alertIcon.textContent = '⛈️';
        alertTitle.textContent = '⚡ বজ্রঝড় সতর্কতা';
        const timeText = alertHour === 0 ? 'এখনই' : 'আগামী ' + toBanglaNumber(alertHour) + ' ঘন্টার মধ্যে';
        alertDesc.textContent = timeText + ' বজ্রসহ ভারী বৃষ্টি হতে পারে। নিরাপদ আশ্রয়ে থাকুন।';
        message = 'সতর্কতা! ' + timeText + ' বজ্রসহ ভারী বৃষ্টি হতে পারে। নিরাপদ আশ্রয়ে থাকুন।';
    } else if (maxProb >= 70 && maxPrecip >= 5) {
        level = 'high';
        alertIcon.textContent = '🌧️';
        alertTitle.textContent = '🔴 ভারী বৃষ্টি';
        const timeText = alertHour === 0 ? 'এখনই' : 'আগামী ' + toBanglaNumber(alertHour) + ' ঘন্টার মধ্যে';
        alertDesc.textContent = timeText + ' ভারী বৃষ্টি হবে। সম্ভাবনা ' + toBanglaNumber(maxProb) + '%।';
        message = timeText + ' ভারী বৃষ্টি হবে। ছাতা নিয়ে বের হবেন।';
    } else if (maxProb >= 50 && maxPrecip >= 0.5) {
        level = 'medium';
        alertIcon.textContent = '🌦️';
        alertTitle.textContent = '🟡 বৃষ্টির সম্ভাবনা';
        const timeText = alertHour === 0 ? 'এখনই' : 'আগামী ' + toBanglaNumber(alertHour) + ' ঘন্টার মধ্যে';
        alertDesc.textContent = timeText + ' বৃষ্টি হতে পারে। সম্ভাবনা ' + toBanglaNumber(maxProb) + '%।';
        message = timeText + ' বৃষ্টি হতে পারে। ছাতা রাখুন সাথে।';
    } else if (maxProb >= 40 && maxPrecip >= 0.5) {
        level = 'low';
        alertIcon.textContent = '🌤️';
        alertTitle.textContent = '🟢 সামান্য সম্ভাবনা';
        alertDesc.textContent = 'হালকা বৃষ্টির সামান্য সম্ভাবনা আছে।';
        message = '';
    }

    if (level) {
        banner.className = 'alert-banner alert-' + level;
        banner.classList.remove('hidden');
        const timeSinceLastAlert = Date.now() - appState.lastAlertSpoken;
        if (message && appState.audioEnabled && (level === 'high' || level === 'medium') && timeSinceLastAlert > 30 * 60 * 1000) {
            appState.lastAlertSpoken = Date.now();
            appState.currentAlertMessage = message;
            setTimeout(() => speakBangla(message), 1500);
        } else if (message) {
            appState.currentAlertMessage = message;
        }
    } else {
        banner.classList.add('hidden');
        appState.currentAlertMessage = null;
    }
    appState.lastAlertLevel = level;
}

// ============ Timed Alerts (15/30/60 min before) ============
function checkTimedAlerts(data) {
    if (!data || !data.hourly) return;
    const now = new Date();
    const hourly = data.hourly;

    for (let i = 0; i < hourly.time.length; i++) {
        const t = new Date(hourly.time[i]);
        const diffMs = t - now;
        const diffMin = diffMs / (1000 * 60);
        if (diffMin < 0) continue;
        if (diffMin > 90) break;

        const prob = hourly.precipitation_probability[i];
        const precip = hourly.precipitation[i] || 0;
        const code = hourly.weathercode[i];
        if (prob < 50 || (precip < 0.5 && code < 95)) continue;
        const rainType = getRainType(precip, code);
        const timeStr = formatHourBangla(t.getHours());

        if (appState.alertSettings.alert60 && diffMin >= 50 && diffMin <= 70) {
            const key = '60_' + i;
            if (!appState.alertsGiven[key]) {
                appState.alertsGiven[key] = true;
                triggerTimedAlert('আর ১ ঘন্টার মধ্যে ' + rainType + ' শুরু হতে পারে (' + timeStr + ')। ছাতা রাখুন।', 'medium');
            }
        }
        if (appState.alertSettings.alert30 && diffMin >= 20 && diffMin <= 40) {
            const key = '30_' + i;
            if (!appState.alertsGiven[key]) {
                appState.alertsGiven[key] = true;
                triggerTimedAlert('আর ৩০ মিনিটে ' + rainType + ' শুরু হতে পারে। আশ্রয় নিন।', 'high');
            }
        }
        if (appState.alertSettings.alert15 && diffMin >= 10 && diffMin <= 20) {
            const key = '15_' + i;
            if (!appState.alertsGiven[key]) {
                appState.alertsGiven[key] = true;
                triggerTimedAlert('মাত্র ১৫ মিনিটে ' + rainType + ' শুরু! এখনই ছাতা নিন!', 'high');
            }
        }
    }
}

function triggerTimedAlert(message, level) {
    sendBrowserNotification('ঝড়ি এলার্ট 🌧️', message);
    if (appState.audioEnabled) speakBangla(message);

    const alertIcon = document.getElementById('alert-icon');
    const alertTitle = document.getElementById('alert-title');
    const alertDesc = document.getElementById('alert-desc');
    const banner = document.getElementById('alert-banner');

    alertIcon.textContent = level === 'high' ? '🚨' : '⚠️';
    alertTitle.textContent = level === 'high' ? '🔴 জরুরি এলার্ট!' : '🟡 সতর্কতা';
    alertDesc.textContent = message;
    banner.className = 'alert-banner alert-' + level;
    banner.classList.remove('hidden');
    appState.currentAlertMessage = message;
}

// ============ Bengali TTS (Multi-method) ============
let cachedVoices = [];

// Preload voices
function preloadVoices() {
    if ('speechSynthesis' in window) {
        cachedVoices = window.speechSynthesis.getVoices();
        if (cachedVoices.length === 0) {
            window.speechSynthesis.onvoiceschanged = () => {
                cachedVoices = window.speechSynthesis.getVoices();
                console.log('Voices loaded:', cachedVoices.length, cachedVoices.map(v => v.lang + ':' + v.name).join(', '));
            };
        }
    }
}
preloadVoices();

function speakBangla(text) {
    if (!appState.audioEnabled || !text) return;
    stopSpeaking();

    console.log('TTS: Initiating speech playback for:', text.substring(0, 50) + '...');

    const chunks = splitTextForTTS(text, 65);
    appState.audioQueue = chunks;

    // Check if browser has a real native Bengali voice installed
    let hasNativeBengaliVoice = false;
    if ('speechSynthesis' in window) {
        if (cachedVoices.length === 0) cachedVoices = window.speechSynthesis.getVoices();
        hasNativeBengaliVoice = cachedVoices.some(v =>
            v.lang === 'bn-BD' || v.lang === 'bn-IN' || v.lang.startsWith('bn') ||
            (v.name && (v.name.toLowerCase().includes('bengali') || v.name.toLowerCase().includes('bangla')))
        );
    }

    if (hasNativeBengaliVoice) {
        console.log('TTS: Using native browser speech engine');
        browserSpeak(text);
    } else {
        console.log('TTS: Using direct audio stream on DOM player');
        playAudioStreamChunk(0);
    }
}

function splitTextForTTS(text, maxLen) {
    if (text.length <= maxLen) return [text];

    const chunks = [];
    const sentences = text.split(/([।,!?\n])/);
    let current = '';

    for (let i = 0; i < sentences.length; i++) {
        const part = sentences[i];
        if ((current + part).length <= maxLen) {
            current += part;
        } else {
            if (current.trim()) chunks.push(current.trim());
            current = part;
        }
    }
    if (current.trim()) chunks.push(current.trim());

    const finalChunks = [];
    chunks.forEach(chunk => {
        if (chunk.length <= maxLen) {
            finalChunks.push(chunk);
        } else {
            const words = chunk.split(' ');
            let c = '';
            words.forEach(w => {
                if ((c + ' ' + w).length <= maxLen) {
                    c = c ? c + ' ' + w : w;
                } else {
                    if (c) finalChunks.push(c);
                    c = w;
                }
            });
            if (c) finalChunks.push(c);
        }
    });

    return finalChunks.filter(c => c.trim().length > 0);
}

function playAudioStreamChunk(index) {
    if (index >= appState.audioQueue.length) {
        appState.isSpeaking = false;
        updateSpeakingUI(false);
        appState.audioQueue = [];
        return;
    }

    appState.isSpeaking = true;
    updateSpeakingUI(true);

    const chunk = appState.audioQueue[index].trim();
    if (!chunk) {
        playAudioStreamChunk(index + 1);
        return;
    }

    const encoded = encodeURIComponent(chunk);
    const audioUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=bn&q=${encoded}`;

    let player = document.getElementById('tts-player');
    if (!player) {
        player = document.createElement('audio');
        player.id = 'tts-player';
        player.style.display = 'none';
        document.body.appendChild(player);
    }

    appState.currentAudio = player;
    player.setAttribute('referrerpolicy', 'no-referrer');
    player.src = audioUrl;

    let advanceCalled = false;
    const advance = () => {
        if (advanceCalled) return;
        advanceCalled = true;
        playAudioStreamChunk(index + 1);
    };

    player.onended = advance;
    player.onerror = (e) => {
        console.warn('Audio stream chunk error, falling back to browser speech:', e);
        if (index === 0 && 'speechSynthesis' in window) {
            browserSpeak(appState.audioQueue.join(' '));
        } else {
            advance();
        }
    };

    const playPromise = player.play();
    if (playPromise !== undefined) {
        playPromise.catch(err => {
            console.warn('Audio player play() caught:', err);
            if ('speechSynthesis' in window) {
                browserSpeak(appState.audioQueue.slice(index).join(' '));
            }
        });
    }
}

function browserSpeak(text) {
    if (!('speechSynthesis' in window)) {
        playAudioStreamChunk(0);
        return;
    }

    if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
    }

    updateSpeakingUI(true);
    appState.isSpeaking = true;

    const chunks = splitTextForTTS(text, 90);
    browserSpeakChunk(chunks, 0);
}

function browserSpeakChunk(chunks, index) {
    if (index >= chunks.length || !appState.isSpeaking) {
        appState.isSpeaking = false;
        updateSpeakingUI(false);
        window.activeUtterance = null;
        return;
    }

    const chunkText = chunks[index].trim();
    if (!chunkText) {
        browserSpeakChunk(chunks, index + 1);
        return;
    }

    const utterance = new SpeechSynthesisUtterance(chunkText);
    window.activeUtterance = utterance;

    if (cachedVoices.length === 0) cachedVoices = window.speechSynthesis.getVoices();

    const bnVoice = cachedVoices.find(v => v.lang === 'bn-BD') ||
        cachedVoices.find(v => v.lang === 'bn-IN') ||
        cachedVoices.find(v => v.lang.startsWith('bn')) ||
        cachedVoices.find(v => v.name.toLowerCase().includes('bengali') || v.name.toLowerCase().includes('bangla'));

    if (bnVoice) {
        utterance.voice = bnVoice;
        utterance.lang = bnVoice.lang;
    } else {
        utterance.lang = 'bn-BD';
    }

    utterance.rate = 0.95;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    utterance.onstart = () => {
        appState.isSpeaking = true;
        updateSpeakingUI(true);
    };

    utterance.onend = () => {
        browserSpeakChunk(chunks, index + 1);
    };

    utterance.onerror = (e) => {
        console.warn('SpeechSynthesis error:', e.error);
        if (index === 0) {
            playAudioStreamChunk(0);
        } else {
            browserSpeakChunk(chunks, index + 1);
        }
    };

    try {
        window.speechSynthesis.speak(utterance);
    } catch (err) {
        console.warn('speechSynthesis.speak error:', err);
        playAudioStreamChunk(0);
    }
}

function stopSpeaking() {
    if (appState.currentAudio) {
        appState.currentAudio.pause();
        appState.currentAudio.currentTime = 0;
        appState.currentAudio.src = '';
        appState.currentAudio = null;
    }
    const domPlayer = document.getElementById('tts-player');
    if (domPlayer) {
        domPlayer.pause();
        domPlayer.currentTime = 0;
        domPlayer.src = '';
    }
    if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
    }
    window.activeUtterance = null;
    appState.isSpeaking = false;
    appState.audioQueue = [];
    updateSpeakingUI(false);
}

function updateSpeakingUI(speaking) {
    document.querySelectorAll('.btn-speak, .btn-speak-forecast').forEach(btn => {
        if (speaking) btn.classList.add('speaking');
        else btn.classList.remove('speaking');
    });
}

function speakCurrentAlert() {
    if (appState.currentAlertMessage) {
        stopSpeaking();
        speakBangla(appState.currentAlertMessage);
    }
}

function speakForecast() {
    stopSpeaking();
    
    // If audio script not yet cached, generate on-the-fly from live weather data
    if (!appState.detailedForecastAudio && appState.weatherData && appState.weatherData.hourly) {
        const startIdx = findCurrentHourIndex(appState.weatherData.hourly, new Date());
        const res = generateIntelligent24HourForecast(appState.weatherData.hourly, startIdx);
        appState.detailedForecastAudio = res.audioScript;
    }

    const textToSpeak = appState.detailedForecastAudio || appState.forecastMessage || (getLocationDisplayName() + ' এলাকার আবহাওয়া স্বাভাবিক আছে।');
    if (textToSpeak) {
        speakBangla(textToSpeak);
    }
}

function testAudio() {
    stopSpeaking();

    // If audio script not yet cached, generate on-the-fly
    if (!appState.detailedForecastAudio && appState.weatherData && appState.weatherData.hourly) {
        const startIdx = findCurrentHourIndex(appState.weatherData.hourly, new Date());
        const res = generateIntelligent24HourForecast(appState.weatherData.hourly, startIdx);
        appState.detailedForecastAudio = res.audioScript;
    }

    const textToSpeak = appState.detailedForecastAudio || (getLocationDisplayName() + ' এলাকায় বর্তমানে বৃষ্টির সম্ভাবনা কম।');
    speakBangla(textToSpeak);
}

function toggleAudio() {
    const toggle = document.getElementById('audio-toggle');
    appState.audioEnabled = toggle.checked;
    document.getElementById('audio-status-text').textContent = toggle.checked ? 'চালু আছে' : 'বন্ধ আছে';
    if (!toggle.checked) stopSpeaking();
}

function updateLastRefresh() {
    const now = new Date();
    const timeStr = formatHourBangla(now.getHours()) + ' ' + toBanglaNumber(now.getMinutes()) + ' মিনিট';
    document.getElementById('last-update').textContent = 'সর্বশেষ আপডেট: ' + timeStr;
}

// ============ Periodic Check ============
function startPeriodicCheck() {
    if (appState.checkInterval) clearInterval(appState.checkInterval);
    appState.checkInterval = setInterval(() => fetchWeatherData(), 5 * 60 * 1000);
}

// ============ Auto-sync on load ============
// When page loads with saved location, sync to SW
window.addEventListener('load', () => {
    if (appState.location) {
        // Slight delay to ensure SW is ready
        setTimeout(() => {
            syncLocationToSW();
            syncAlertSettingsToSW();
            initSilentUpdateChecker();
        }, 2000);
    }
});

// ============ Platform Detection ============
function isNativeOrMobileApp() {
    return !!window.Capacitor || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.matchMedia('(display-mode: standalone)').matches;
}

// ============ Settings Modal & Management ============
function openSettingsModal() {
    const modal = document.getElementById('settings-modal');
    if (!modal) return;
    
    updateSettingsLocationUI();
    syncAlertSettingsToModal();
    updatePlatformUIInModal();
    modal.style.display = 'flex';
}

function closeSettingsModal() {
    const modal = document.getElementById('settings-modal');
    if (modal) modal.style.display = 'none';
}

function handleModalOverlayClick(e) {
    if (e.target.id === 'settings-modal') {
        closeSettingsModal();
    }
}

function updateSettingsLocationUI() {
    const locNameEl = document.getElementById('settings-current-loc-name');
    const locCoordsEl = document.getElementById('settings-current-coords');
    const quickInput = document.getElementById('settings-quick-area-input');

    if (appState.location) {
        if (locNameEl) locNameEl.textContent = getLocationDisplayName();
        if (locCoordsEl) {
            locCoordsEl.textContent = `Latitude: ${appState.location.lat.toFixed(4)}, Longitude: ${appState.location.lon.toFixed(4)}`;
        }
        if (quickInput) {
            quickInput.value = appState.location.customArea || '';
        }
    }
}

function updatePlatformUIInModal() {
    const verBadge = document.getElementById('app-version-badge');
    const isMobile = isNativeOrMobileApp();

    if (verBadge) {
        if (isMobile) {
            verBadge.textContent = 'v1.2.0 (Android App)';
            verBadge.style.background = 'rgba(59, 130, 246, 0.2)';
            verBadge.style.color = '#93c5fd';
            verBadge.style.borderColor = 'rgba(59, 130, 246, 0.3)';
        } else {
            verBadge.textContent = 'ওয়েব সংস্করণ • লাইভ';
            verBadge.style.background = 'rgba(16, 185, 129, 0.2)';
            verBadge.style.color = '#6ee7b7';
            verBadge.style.borderColor = 'rgba(16, 185, 129, 0.3)';
        }
    }
}

function saveQuickArea() {
    const input = document.getElementById('settings-quick-area-input');
    const hint = document.getElementById('quick-area-hint');
    if (!input || !appState.location) return;

    const customName = input.value.trim();
    appState.location.customArea = customName;
    saveLocation(appState.location);

    updateHeaderLocation();
    updateSettingsLocationUI();

    if (hint) {
        hint.textContent = '✓ এলাকা সফলভাবে সেভ হয়েছে!';
        hint.className = 'field-hint success';
        setTimeout(() => {
            hint.textContent = '';
        }, 3000);
    }
}

function changeLocationFromSettings() {
    closeSettingsModal();
    showScreen('setup-screen');
}

function syncAlertSettingsToModal() {
    if (appState.alertSettings) {
        const a15 = document.getElementById('modal-alert-15');
        const a30 = document.getElementById('modal-alert-30');
        const a60 = document.getElementById('modal-alert-60');
        if (a15) a15.checked = !!appState.alertSettings.alert15;
        if (a30) a30.checked = !!appState.alertSettings.alert30;
        if (a60) a60.checked = !!appState.alertSettings.alert60;
    }
}

function syncAlertSettingFromModal(key, checked) {
    if (!appState.alertSettings) appState.alertSettings = { alert15: true, alert30: true, alert60: true };
    appState.alertSettings[key] = checked;

    const mainEl = document.getElementById(key === 'alert15' ? 'alert-15' : (key === 'alert30' ? 'alert-30' : 'alert-60'));
    if (mainEl) mainEl.checked = checked;

    localStorage.setItem('jhori_alert_settings', JSON.stringify(appState.alertSettings));
    syncAlertSettingsToSW();
}

// ============ In-App Live Update Checker ============
async function manualCheckForUpdates() {
    const feedback = document.getElementById('update-feedback');
    const btn = document.getElementById('btn-check-update');
    const isMobile = isNativeOrMobileApp();

    if (feedback) {
        feedback.style.display = 'block';
        feedback.className = 'update-feedback-box checking';
        feedback.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> নতুন আপডেট চেক করা হচ্ছে...';
    }
    if (btn) btn.disabled = true;

    try {
        const res = await fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert-App/releases/latest');
        if (!res.ok) {
            throw new Error('Release info not reachable');
        }
        const data = await res.json();
        const latestTag = data.tag_name;
        const apkAsset = (data.assets || []).find(a => a.name && a.name.endsWith('.apk'));

        setTimeout(() => {
            if (btn) btn.disabled = false;
            if (!isMobile) {
                // On Desktop/Web Browser
                feedback.className = 'update-feedback-box up-to-date';
                feedback.innerHTML = `
                    <div style="display:flex; align-items:center; gap:8px;">
                        <i class="fa-solid fa-circle-check text-success"></i>
                        <span><strong>ওয়েব সংস্করণ সর্বদা আপ-টু-ডেট!</strong></span>
                    </div>
                    <div style="margin-top: 8px; font-size: 12px; color: #94a3b8;">
                        Android ফোনের জন্য APK ডাউনলোড করতে চাইলে: 
                        <a href="${apkAsset ? apkAsset.browser_download_url : 'https://github.com/JahidGittu/Jhori-Alert-App/releases/latest'}" class="btn-download-new-version" style="margin-top: 6px; display: inline-flex;" target="_blank">
                            <i class="fa-solid fa-download"></i> Jhori-Alert.apk (${data.name || latestTag})
                        </a>
                    </div>
                `;
            } else {
                // On Mobile/Android App
                if (apkAsset) {
                    feedback.className = 'update-feedback-box available';
                    feedback.innerHTML = `
                        <div><strong>🎉 নতুন সংস্করণ উপলব্ধ:</strong> ${data.name || latestTag}</div>
                        <a href="${apkAsset.browser_download_url}" class="btn-download-new-version" target="_blank" download>
                            <i class="fa-solid fa-download"></i> সরাসরি APK ডাউনলোড করুন (${toBanglaNumber((apkAsset.size / (1024*1024)).toFixed(1))} MB)
                        </a>
                    `;
                } else {
                    feedback.className = 'update-feedback-box up-to-date';
                    feedback.innerHTML = '<i class="fa-solid fa-circle-check"></i> আপনার অ্যাপটি সর্বশেষ সংস্করণে আপডেট আছে!';
                }
            }
        }, 800);
    } catch (err) {
        if (btn) btn.disabled = false;
        if (feedback) {
            feedback.className = 'update-feedback-box up-to-date';
            feedback.innerHTML = isMobile ? '<i class="fa-solid fa-circle-check"></i> আপনার অ্যাপটি সর্বশেষ সংস্করণে আপডেট আছে!' : '<i class="fa-solid fa-circle-check"></i> ওয়েব সংস্করণ সর্বশেষ সংস্করণে লাইভ আছে!';
        }
    }
}

// Silent auto-update checker (Every 24 hours on mobile devices only)
async function initSilentUpdateChecker() {
    // Only show popup banner on mobile devices
    if (!isNativeOrMobileApp()) return;

    const LAST_CHECK_KEY = 'jhori_last_update_check_ts';
    const lastCheck = parseInt(localStorage.getItem(LAST_CHECK_KEY) || '0', 10);
    const now = Date.now();
    const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;

    if (now - lastCheck < TWENTY_FOUR_HOURS) return;

    try {
        const res = await fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert-App/releases/latest');
        if (!res.ok) return;
        const data = await res.json();
        const apkAsset = (data.assets || []).find(a => a.name && a.name.endsWith('.apk'));

        localStorage.setItem(LAST_CHECK_KEY, String(now));

        if (apkAsset) {
            const banner = document.getElementById('update-banner');
            const downloadBtn = document.getElementById('update-download-btn');
            if (banner && downloadBtn) {
                downloadBtn.href = apkAsset.browser_download_url;
                banner.style.display = 'flex';
            }
        }
    } catch (e) {}
}

function dismissUpdateBanner() {
    const banner = document.getElementById('update-banner');
    if (banner) banner.style.display = 'none';
}
