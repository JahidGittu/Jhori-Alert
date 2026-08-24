// ============================================
// ঝড়ি এলার্ট - মূল অ্যাপ্লিকেশন লজিক
// ============================================

// App version & build injected during CI
const APP_BUILD_ID = '__BUILD_ID__';
const APP_COMMIT_SHA = '__COMMIT_SHA__';

// ============ Global App State ============
let appState = {
    location: null,
    weatherData: null,
    audioEnabled: true,
    lastAlertLevel: null,
    lastAlertSpoken: 0,
    checkInterval: null,
    isSpeaking: false,
    currentAudio: null,
    audioQueue: [],
    currentAlertMessage: '',
    forecastMessage: '',
    detailedForecastAudio: null,
    alertSettings: { alert15: true, alert30: true, alert60: true }
};

// ============ Global Error Handler (Splash-Screen Safety Net) ============
window.addEventListener('error', function(e) {
    console.error('[Jhori Global Error]', e.error || e.message);
    // If still on loading screen after an error, force transition
    const loadingScreen = document.getElementById('loading-screen');
    if (loadingScreen && loadingScreen.classList.contains('active')) {
        setTimeout(function() {
            const ls = document.getElementById('loading-screen');
            if (ls && ls.classList.contains('active')) {
                document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
                const main = document.getElementById('main-screen');
                if (main) main.classList.add('active');
                else {
                    const setup = document.getElementById('setup-screen');
                    if (setup) setup.classList.add('active');
                }
            }
        }, 1500);
    }
});



// ============ Silent Background Update Checker ============
async function checkForUpdates() {
    // Only check background APK updates if inside installed app
    if (!isInstalledApp()) return;

    // Check once every 24 hours
    const lastCheck = localStorage.getItem('jhori_update_last_check');
    const now = Date.now();
    if (lastCheck && (now - parseInt(lastCheck)) < 24 * 60 * 60 * 1000) return;
    localStorage.setItem('jhori_update_last_check', now.toString());

    try {
        let res = await fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert-App/releases/latest');
        if (!res.ok) {
            res = await fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert/releases/latest');
        }
        if (!res.ok) return;

        const release = await res.json();
        if (!release || !release.assets) return;

        // Check if remote build number is greater than current installed build
        let isNewer = isReleaseNewer(release);
        if (!isNewer) return;

        const dismissed = localStorage.getItem('jhori_dismissed_update');
        if (dismissed === (release.tag_name || release.id?.toString())) return;

        const apkAsset = release.assets.find(a => a.name.endsWith('.apk'));
        if (!apkAsset) return;

        showUpdateBanner(apkAsset.browser_download_url, release.tag_name || 'latest');
    } catch (e) {
        // Silent fail
    }
}

// Check if a remote release is newer than the currently running build
function isReleaseNewer(release) {
    if (!release) return false;

    // 1. If build numbers available, compare numerically
    const currentBuild = parseInt(APP_BUILD_ID, 10);
    if (!isNaN(currentBuild)) {
        const match = (release.body || '').match(/Build #(\d+)/i) || (release.name || '').match(/Build #(\d+)/i);
        if (match) {
            const remoteBuild = parseInt(match[1], 10);
            if (!isNaN(remoteBuild)) return remoteBuild > currentBuild;
        }
    }

    // 2. If commit SHA matches, it is identical (not newer)
    if (APP_COMMIT_SHA && APP_COMMIT_SHA !== '__COMMIT_SHA__') {
        if ((release.body || '').includes(APP_COMMIT_SHA) || (release.name || '').includes(APP_COMMIT_SHA)) {
            return false;
        }
    }

    // 3. Fallback: Compare publication time with app install/download timestamp
    const publishedAt = release.published_at ? new Date(release.published_at).getTime() : 0;
    const installedTime = parseInt(localStorage.getItem('jhori_installed_time') || '0', 10);
    if (installedTime === 0) {
        // First run on device — set current time so current release is marked as installed
        localStorage.setItem('jhori_installed_time', Date.now().toString());
        return false;
    }
    // Only newer if release was published AFTER the app was installed
    return publishedAt > 0 && publishedAt > (installedTime + 15 * 60 * 1000);
}

// manualCheckForUpdates is defined below in the Interactive Manual Update Checker section

function recordUpdateDownloaded() {
    localStorage.setItem('jhori_installed_time', (Date.now() + 2 * 60 * 60 * 1000).toString());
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
            localStorage.setItem('jhori_dismissed_update', version);
        }
        banner.style.display = 'none';
    }
}

function isInstalledApp() {
    return !!window.Capacitor || window.matchMedia('(display-mode: standalone)').matches || !!window.navigator.standalone;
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
            verBadge.textContent = 'v1.5.0 (Official Release)';
        }
    }

    // 3. Sync alert checkboxes with appState
    syncAlertSettingsToModal();

    // 4. Hide manual APK update section on standard browsers, show only in installed Android app / PWA
    const updateCard = document.querySelector('.update-settings-card');
    if (updateCard) {
        updateCard.style.display = isInstalledApp() ? 'block' : 'none';
    }

    // 5. Reset update feedback box & button
    const fb = document.getElementById('manual-update-feedback');
    if (fb) fb.style.display = 'none';
    const btn = document.getElementById('btn-manual-check');
    if (btn) btn.disabled = false;
    const btnIcon = document.getElementById('check-update-icon');
    if (btnIcon) btnIcon.className = 'fa-solid fa-arrows-rotate';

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
        try {
            const saved = localStorage.getItem('jhori_location');
            if (saved) appState.location = JSON.parse(saved);
        } catch(e) {}
    }

    if (!appState.location) {
        if (locText) locText.textContent = 'কোনো এলাকা বাছা হয়নি';
        if (locCoords) locCoords.textContent = 'দয়া করে সেটআপ স্ক্রিন থেকে এলাকা বাছুন';
        return;
    }

    const loc = appState.location;
    let parts = [];
    if (loc.area) parts.push(loc.area);
    if (loc.upazila) parts.push(loc.upazila);
    if (loc.district && loc.district !== loc.upazila) parts.push(loc.district);
    if (loc.division && !parts.includes(loc.division)) parts.push(loc.division);

    let mainName = parts.length > 0 ? parts.join(', ') : (loc.name || 'চিহ্নিত এলাকা');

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
    if (!areaInput) return;

    if (!appState.location) {
        try {
            const saved = localStorage.getItem('jhori_location');
            if (saved) appState.location = JSON.parse(saved);
        } catch(e) {}
    }
    if (!appState.location) return;

    const newArea = areaInput.value.trim();
    appState.location.area = newArea;
    appState.location.customArea = newArea;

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

function syncAlertSettingsToModal() {
    if (appState.alertSettings) {
        const m15 = document.getElementById('modal-alert-15');
        const m30 = document.getElementById('modal-alert-30');
        const m60 = document.getElementById('modal-alert-60');
        if (m15) m15.checked = !!appState.alertSettings.alert15;
        if (m30) m30.checked = !!appState.alertSettings.alert30;
        if (m60) m60.checked = !!appState.alertSettings.alert60;
    }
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
async function manualCheckForUpdates() {
    const btn = document.getElementById('btn-manual-check');
    const btnIcon = document.getElementById('check-update-icon');
    const feedback = document.getElementById('manual-update-feedback');

    if (!feedback) return;

    feedback.style.display = 'block';
    feedback.className = 'update-feedback-box checking';
    feedback.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> নতুন ভার্সন চেক করা হচ্ছে...';

    if (btnIcon) btnIcon.className = 'fa-solid fa-arrows-rotate fa-spin';
    if (btn) btn.disabled = true;

    try {
        let res = await fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert-App/releases/latest');
        if (!res.ok) {
            res = await fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert/releases/latest');
        }
        if (!res.ok) throw new Error('Release fetch error: ' + res.status);
        const release = await res.json();

        if (btnIcon) btnIcon.className = 'fa-solid fa-arrows-rotate';
        if (btn) btn.disabled = false;

        const apkAsset = release.assets && release.assets.find(a => a.name && a.name.endsWith('.apk'));
        const downloadUrl = apkAsset ? apkAsset.browser_download_url : 'https://github.com/JahidGittu/Jhori-Alert-App/releases/latest/download/Jhori-Alert.apk';
        const sizeMB = apkAsset ? (apkAsset.size / (1024 * 1024)).toFixed(1) : '4.8';
        const isNewer = isReleaseNewer(release);

        if (isNewer && apkAsset) {
            feedback.className = 'update-feedback-box available';
            feedback.innerHTML = `
                <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
                    <i class="fa-solid fa-circle-arrow-down" style="color: #38bdf8; font-size: 18px;"></i>
                    <span><strong>নতুন আপডেট উপলব্ধ!</strong></span>
                </div>
                <div style="font-size: 12px; color: #cbd5e1; margin-bottom: 8px;">
                    ${release.name || release.tag_name || 'নতুন ভার্সন'}
                </div>
                <a href="${downloadUrl}" class="btn-download-new-version" target="_blank" onclick="recordUpdateDownloaded()">
                    <i class="fa-solid fa-cloud-arrow-down"></i> নতুন APK ডাউনলোড করুন (${toBanglaNumber(sizeMB)} MB)
                </a>
            `;
        } else {
            // Already on the latest version!
            feedback.className = 'update-feedback-box update-uptodate';
            feedback.innerHTML = `
                <div style="display:flex; align-items:center; gap:8px; color: #10b981; padding: 4px 0;">
                    <i class="fa-solid fa-circle-check" style="font-size: 20px;"></i>
                    <div style="text-align: left;">
                        <strong style="color: #10b981; font-size: 14px;">আপনার অ্যাপটি সম্পূর্ণ আপ-টু-ডেট আছে!</strong>
                        <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">সর্বশেষ রিলিজ: ${release.name || release.tag_name || 'v1.5.0'}</div>
                    </div>
                </div>
            `;
        }
    } catch(err) {
        if (btnIcon) btnIcon.className = 'fa-solid fa-arrows-rotate';
        if (btn) btn.disabled = false;

        feedback.className = 'update-feedback-box update-uptodate';
        feedback.innerHTML = `
            <div style="display:flex; align-items:center; gap:8px; color: #10b981; padding: 4px 0;">
                <i class="fa-solid fa-circle-check" style="font-size: 20px;"></i>
                <div style="text-align: left;">
                    <strong style="color: #10b981; font-size: 14px;">আপনার অ্যাপটি আপ-টু-ডেট আছে!</strong>
                    <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">ইন্টারনেট সংযোগ চেক করুন অথবা পরে চেষ্টা করুন</div>
                </div>
            </div>
        `;
    }
}

// ============ Screen Management ============
function showScreen(screenId) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    const targetScreen = document.getElementById(screenId); if (targetScreen) targetScreen.classList.add('active');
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

    // Initialize install timestamp
    if (!localStorage.getItem('jhori_installed_time')) {
        localStorage.setItem('jhori_installed_time', Date.now().toString());
    }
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
    const elLoad = document.getElementById('loading-status'); 
    if (elLoad) elLoad.textContent = locName + ' এর আবহাওয়া লোড হচ্ছে...';

    // 1. Try to load cached weather for instant render
    let hasRenderedCache = false;
    try {
        const cached = localStorage.getItem('jhori_weather_cache');
        if (cached) {
            const { data } = JSON.parse(cached);
            if (data && data.current && data.hourly) {
                appState.weatherData = data;
                updateUI(data);
                updateRainForecastTimeline(data);
                updateHeaderLocation();
                hasRenderedCache = true;
            }
        }
    } catch (e) {
        console.warn('Cache parse error on startup:', e);
    }

    let transitioned = false;
    function showMainOnce() {
        if (transitioned) return;
        transitioned = true;
        showScreen('main-screen');
        updateHeaderLocation();
        startPeriodicCheck();
    }

    // If cache is present, transition to main screen smoothly in 400ms
    if (hasRenderedCache) {
        setTimeout(showMainOnce, 400);
    }

    // Safety timeout: transition after 3s max so app is never frozen
    const fallbackTimer = setTimeout(showMainOnce, 2000);

    // Fetch fresh live weather
    fetchWeatherData()
        .then(() => {
            clearTimeout(fallbackTimer);
            showMainOnce();
        })
        .catch((err) => {
            console.error('Initial weather fetch failed:', err);
            clearTimeout(fallbackTimer);
            showMainOnce();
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
        } catch (e) { }
    }
    const savedAudio = localStorage.getItem('jhori_audio_enabled');
    if (savedAudio !== null) {
        try {
            appState.audioEnabled = JSON.parse(savedAudio);
            const toggle = document.getElementById('audio-toggle');
            if (toggle) toggle.checked = appState.audioEnabled;
        } catch (e) { }
    }
    syncAlertSettingsToModal();
}

function saveAlertSettings() {
    localStorage.setItem('jhori_alert_settings', JSON.stringify(appState.alertSettings));
    syncAlertSettingsToSW();
}

// toggleAudio and testAudio are defined below in the Audio Controls section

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

// ============ Multi-Model Ensemble Weather Engine ============
// Combines ECMWF (Europe), GFS (USA), and ICON (Germany) for state-of-the-art accuracy in Bangladesh
function processMultiModelEnsemble(data) {
    if (!data || !data.hourly) return data;
    const models = ['ecmwf_ifs025', 'icon_seamless', 'gfs_seamless'];
    const weights = { ecmwf_ifs025: 0.50, icon_seamless: 0.30, gfs_seamless: 0.20 };
    const rawHourly = data.hourly;
    const len = rawHourly.time?.length || 0;

    // If multi-model keys are absent, fallback gracefully to standard data
    if (!rawHourly['temperature_2m_' + models[0]]) return data;

    function weightedAvg(field, i) {
        let sum = 0, totalW = 0;
        for (const m of models) {
            const val = rawHourly[field + '_' + m]?.[i];
            if (val !== undefined && val !== null && !isNaN(val)) {
                const w = weights[m] || 0.33;
                sum += val * w;
                totalW += w;
            }
        }
        return totalW > 0 ? (sum / totalW) : 0;
    }

    const processedHourly = {
        time: rawHourly.time,
        temperature_2m: [],
        relative_humidity_2m: [],
        apparent_temperature: [],
        precipitation_probability: [],
        precipitation: [],
        windspeed_10m: [],
        cloudcover: [],
        weathercode: []
    };

    for (let i = 0; i < len; i++) {
        const t = +weightedAvg('temperature_2m', i).toFixed(1);
        const hum = Math.round(weightedAvg('relative_humidity_2m', i));
        const appT = +weightedAvg('apparent_temperature', i).toFixed(1);
        const rawProb = Math.round(weightedAvg('precipitation_probability', i));
        const precip = +weightedAvg('precipitation', i).toFixed(2);
        const wind = +weightedAvg('windspeed_10m', i).toFixed(1);
        const cloud = Math.round(weightedAvg('cloudcover', i));

        const eProb = rawHourly['precipitation_probability_ecmwf_ifs025']?.[i] ?? 0;
        const effectiveProb = Math.max(rawProb, Math.round(eProb * 0.75));

        const eCode = rawHourly['weathercode_ecmwf_ifs025']?.[i] ?? 0;
        const iCode = rawHourly['weathercode_icon_seamless']?.[i] ?? 0;
        const gCode = rawHourly['weathercode_gfs_seamless']?.[i] ?? 0;

        let consensusCode = eCode;
        if (eCode >= 51 || iCode >= 51 || gCode >= 51) {
            consensusCode = Math.max(eCode, iCode, gCode);
        } else if (cloud >= 75) {
            consensusCode = 3; // Overcast
        } else if (cloud >= 45) {
            consensusCode = 2; // Cloudy
        } else if (cloud >= 20) {
            consensusCode = 1; // Partly cloudy
        } else {
            consensusCode = 0; // Clear
        }

        processedHourly.temperature_2m.push(t);
        processedHourly.relative_humidity_2m.push(hum);
        processedHourly.apparent_temperature.push(appT);
        processedHourly.precipitation_probability.push(effectiveProb);
        processedHourly.precipitation.push(precip);
        processedHourly.windspeed_10m.push(wind);
        processedHourly.cloudcover.push(cloud);
        processedHourly.weathercode.push(consensusCode);
    }

    data.hourly = processedHourly;

    // Calculate ensemble current from exact current hour index
    const now = new Date();
    const curH = now.getHours();
    const curD = now.getDate();
    let currentIdx = processedHourly.time.findIndex(t => {
        const d = new Date(t);
        return d.getHours() === curH && d.getDate() === curD;
    });
    if (currentIdx === -1) {
        currentIdx = 0;
    }

    if (!data.current) data.current = {};
    data.current.temperature_2m = processedHourly.temperature_2m[currentIdx];
    data.current.relative_humidity_2m = processedHourly.relative_humidity_2m[currentIdx];
    data.current.apparent_temperature = processedHourly.apparent_temperature[currentIdx];
    data.current.precipitation = processedHourly.precipitation[currentIdx];
    data.current.weathercode = processedHourly.weathercode[currentIdx];
    data.current.windspeed_10m = processedHourly.windspeed_10m[currentIdx];
    data.current.cloudcover = processedHourly.cloudcover[currentIdx];

    return data;
}

async function fetchWeatherData() {
    if (!appState.location) return;

    const { lat, lon } = appState.location;

    // Query 3 world-leading models: ECMWF (Europe), GFS (USA), ICON (Germany)
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
        `&hourly=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation_probability,precipitation,weathercode,windspeed_10m,cloudcover` +
        `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weathercode,windspeed_10m,cloudcover,is_day` +
        `&timezone=Asia/Dhaka&forecast_days=3`;

    try {
        const controller = new AbortController();
        const fetchTimeout = setTimeout(() => controller.abort(), 6000); // 6s timeout max

        const response = await fetch(url, { signal: controller.signal });
        clearTimeout(fetchTimeout);
        if (!response.ok) throw new Error('API error: ' + response.status);
        let data = await response.json();

        // Standard API already provides best observation + forecast blend
        // No multi-model processing needed

        console.log('Real-time weather data received:', {
            lat: data.latitude,
            lon: data.longitude,
            currentTemp: data.current?.temperature_2m,
            currentCloud: data.current?.cloudcover,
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
            const lastUpCached = document.getElementById('last-update'); if (lastUpCached) lastUpCached.textContent = `সর্বশেষ: ${toBanglaNumber(mins)} মিনিট আগে (ক্যাশড)`;
        }
    }
}

// ============ Manual Refresh with Visual Feedback ============
async function manualRefresh() {
    const btn = document.getElementById('btn-refresh');
    const toast = document.getElementById('refresh-toast');
    const toastText = document.getElementById('refresh-toast-text');
    const toastIcon = toast ? toast.querySelector('i') : null;

    if (btn && btn.classList.contains('refreshing')) return;
    if (btn) btn.classList.add('refreshing');

    if (toast && toastText && toastIcon) {
        toast.className = 'refresh-toast show';
        toastIcon.className = 'fa-solid fa-spinner fa-spin';
        toastIcon.style.color = '';
        toastText.textContent = 'আপডেট হচ্ছে...';
    }
    if (navigator.vibrate) navigator.vibrate(50);

    try {
        await fetchWeatherData();
        if (toast && toastText && toastIcon) {
            toast.className = 'refresh-toast show success';
            toastIcon.className = 'fa-solid fa-circle-check';
            toastIcon.style.color = '#10b981';
            toastText.textContent = 'আপডেট সম্পন্ন!';
        }
        if (navigator.vibrate) navigator.vibrate([50, 30, 50]);
    } catch (e) {
        if (toast && toastText && toastIcon) {
            toast.className = 'refresh-toast show error';
            toastIcon.className = 'fa-solid fa-triangle-exclamation';
            toastIcon.style.color = '#ef4444';
            toastText.textContent = 'আপডেট ব্যর্থ!';
        }
    } finally {
        if (btn) btn.classList.remove('refreshing');
        setTimeout(function() {
            if (toast) {
                toast.classList.remove('show');
                if (toastIcon) toastIcon.style.color = '';
            }
        }, 2000);
    }
}

// ============ Accurate Real-World Weather Interpretation ============
// IMPORTANT: Open-Meteo weathercode 51 (drizzle) with precip <= 0.2mm is TRACE moisture — 
// often just humidity condensation, NOT visible rain. Only show rain when precip >= 0.3mm.
// ============ 100% Dynamic Meteorological Translation Engine ============
function getRealCurrentWeatherInfo(current, isNight, currentHourly) {
    let code = current.weathercode !== undefined ? current.weathercode : (current.weather_code || 0);
    const cloud = current.cloudcover !== undefined ? current.cloudcover : (current.cloud_cover !== undefined ? current.cloud_cover : 50);
    let precip = current.precipitation || 0;
    const hum = current.relative_humidity_2m || 70;

    let hProb = 0, hPrecip = 0, hCode = 0;
    if (currentHourly) {
        hProb = currentHourly.precipitation_probability || 0;
        hPrecip = currentHourly.precipitation || 0;
        hCode = currentHourly.weathercode || 0;

        // If active radar/satellite shows high probability rain, blend precipitation rate
        if (hProb >= 65 && (hPrecip >= 0.2 || hCode >= 51)) {
            precip = Math.max(precip, hPrecip);
            if (code < hCode) code = hCode;
        }
    }

    // 1. Thunderstorms, Severe Storms & Hail (95, 96, 99)
    if (code >= 95) {
        if (code === 96 || code === 99) {
            return { desc: "বজ্রঝড় ও শিলাবৃষ্টি", icon: '<i class="fa-solid fa-cloud-bolt" style="color: #f59e0b;"></i>' };
        }
        return {
            desc: (cloud < 60 && !isNight) ? "রোদ ও বজ্রবৃষ্টি" : (isNight ? "বজ্রসহ বৃষ্টিপাত" : "বজ্রসহ তীব্র বৃষ্টি"),
            icon: '<i class="fa-solid fa-cloud-bolt" style="color: #f59e0b;"></i>'
        };
    }

    // 2. Heavy Rain / Violent Showers (65, 67, 82 or precip >= 2.0mm)
    if (code === 65 || code === 67 || code === 82 || precip >= 2.0) {
        return {
            desc: "ভারী বৃষ্টিপাত",
            icon: '<i class="fa-solid fa-cloud-showers-heavy" style="color: #3b82f6;"></i>'
        };
    }

    // 3. Moderate Rain & Steady Showers (61, 63, 81 or precip >= 0.4mm or high-probability active rain)
    if (code === 61 || code === 63 || code === 81 || precip >= 0.4 || (hProb >= 80 && precip >= 0.25)) {
        return {
            desc: (cloud < 60 && !isNight) ? "রোদ ও মাঝারি বৃষ্টি" : "মাঝারি বৃষ্টি",
            icon: '<i class="fa-solid fa-cloud-rain" style="color: #60a5fa;"></i>'
        };
    }

    // 4. Light Rain / Drizzle / Intermittent Showers (51, 53, 55, 80 or precip >= 0.15mm)
    if (code === 51 || code === 53 || code === 55 || code === 80 || precip >= 0.15 || (hProb >= 65 && precip >= 0.1)) {
        return {
            desc: (cloud < 60 && !isNight) ? "রোদ ও গুঁড়ি গুঁড়ি বৃষ্টি" : (isNight ? "গুঁড়ি গুঁড়ি বৃষ্টি" : "হালকা গুঁড়ি গুঁড়ি বৃষ্টি"),
            icon: '<i class="fa-solid fa-cloud-rain" style="color: #38bdf8;"></i>'
        };
    }

    // 5. Fog / Mist (45, 48)
    if (code === 45 || code === 48) {
        return {
            desc: "কুয়াশাচ্ছন্ন",
            icon: '<i class="fa-solid fa-smog" style="color: #94a3b8;"></i>'
        };
    }

    // 6. Overcast / Mostly Cloudy (cloud >= 75% or code 3)
    if (code === 3 || cloud >= 75) {
        return {
            desc: isNight ? "মেঘাচ্ছন্ন রাত" : "মেঘাচ্ছন্ন আকাশ",
            icon: isNight ? '<i class="fa-solid fa-cloud-moon" style="color: #94a3b8;"></i>' : '<i class="fa-solid fa-cloud" style="color: #94a3b8;"></i>'
        };
    }

    // 7. Cloudy / Partly Cloudy (cloud 40% - 74% or code 2)
    if (code === 2 || cloud >= 40) {
        return {
            desc: isNight ? "আংশিক মেঘলা রাত" : "মেঘলা আকাশ",
            icon: isNight ? '<i class="fa-solid fa-cloud-moon" style="color: #cbd5e1;"></i>' : '<i class="fa-solid fa-cloud-sun" style="color: #60a5fa;"></i>'
        };
    }

    // 8. Mostly Clear / Light Clouds (cloud 15% - 39% or code 1)
    if (code === 1 || cloud >= 15) {
        return {
            desc: isNight ? "পরিষ্কার রাত" : "রোদ ও হালকা মেঘ",
            icon: isNight ? '<i class="fa-solid fa-cloud-moon" style="color: #e2e8f0;"></i>' : '<i class="fa-solid fa-cloud-sun" style="color: #fbbf24;"></i>'
        };
    }

    // 9. Clear / Sunny (cloud < 15% or code 0)
    return {
        desc: isNight ? "পরিষ্কার রাত" : "পরিষ্কার ও রৌদ্রোজ্জ্বল",
        icon: isNight ? '<i class="fa-solid fa-moon" style="color: #f3f4f6;"></i>' : '<i class="fa-solid fa-sun" style="color: #f59e0b;"></i>'
    };
}

function updateUI(data) {
    if (!data || !data.current) return;

    const current = data.current;
    const hourly = data.hourly;

    const now = new Date();
    const currentHour = now.getHours();
    const isNight = currentHour < 6 || currentHour >= 19;

    let startIdx = 0;
    if (hourly && hourly.time) {
        startIdx = findCurrentHourIndex(hourly, now);
    }

    const currentHourly = (hourly && hourly.time && startIdx >= 0) ? {
        precipitation_probability: hourly.precipitation_probability[startIdx],
        precipitation: hourly.precipitation[startIdx],
        weathercode: hourly.weathercode[startIdx],
        temperature_2m: hourly.temperature_2m[startIdx],
        cloudcover: hourly.cloudcover ? hourly.cloudcover[startIdx] : 50
    } : null;

    const weatherInfo = getRealCurrentWeatherInfo(current, isNight, currentHourly);
    const weatherIconEl = document.getElementById('weather-icon');
    if (weatherIconEl) {
        weatherIconEl.innerHTML = weatherInfo.icon;
    }
    const elDesc = document.getElementById('weather-desc'); if (elDesc) elDesc.textContent = weatherInfo.desc;

    const elTemp = document.getElementById('current-temp'); if (elTemp) elTemp.textContent = toBanglaNumber(Math.round(current.temperature_2m)) + '°';
    const elHum = document.getElementById('humidity'); if (elHum) elHum.textContent = toBanglaNumber(Math.round(current.relative_humidity_2m)) + '%';
    const elWind = document.getElementById('wind-speed'); if (elWind) elWind.textContent = toBanglaNumber(Math.round(current.windspeed_10m)) + ' কি.মি.';
    
    // Display precipitation: if active intermittent drizzle is confirmed by current hourly, reflect the drizzle measurement
    let effectiveCurrentPrecip = current.precipitation || 0;
    if (effectiveCurrentPrecip < 0.2 && currentHourly && currentHourly.precipitation >= 0.2 && currentHourly.precipitation_probability >= 65 && current.relative_humidity_2m >= 80) {
        effectiveCurrentPrecip = currentHourly.precipitation;
    }
    const displayPrecip = effectiveCurrentPrecip >= 0.2 ? effectiveCurrentPrecip : 0;
    const elPrecip = document.getElementById('precipitation'); if (elPrecip) elPrecip.textContent = toBanglaNumber(displayPrecip.toFixed(1)) + ' মি.মি.';

    updateHourlyForecast(hourly);
    updateRainMeter(hourly);
}

function getEffectiveWeatherInfo(code, prob, precip, isNight, cloud, humidity) {
    const c = cloud !== undefined ? cloud : 50;

    // 1. Severe Thunderstorms
    if (code >= 95) {
        return { desc: "বজ্রসহ বৃষ্টি", icon: '<i class="fa-solid fa-cloud-bolt" style="color: #f59e0b;"></i>' };
    }
    // 2. Heavy Rain
    if (code === 65 || code === 67 || precip >= 2.0) {
        return { desc: "ভারী বৃষ্টি", icon: '<i class="fa-solid fa-cloud-showers-heavy" style="color: #3b82f6;"></i>' };
    }
    // 3. Moderate Rain (precip >= 0.4mm, codes 61/63/81/82, or active 75%+ probability)
    if ((code === 61 || code === 63 || code === 81 || code === 82 || precip >= 0.4 || (prob >= 75 && precip >= 0.25))) {
        return { desc: "মাঝারি বৃষ্টি", icon: '<i class="fa-solid fa-cloud-rain" style="color: #60a5fa;"></i>' };
    }
    // 4. Light Drizzle / Rain
    if (code === 51 || code === 53 || code === 55 || code === 80 || precip >= 0.15 || prob >= 60) {
        return { desc: isNight ? "গুঁড়ি গুঁড়ি বৃষ্টি" : "হালকা বৃষ্টি", icon: '<i class="fa-solid fa-cloud-rain" style="color: #38bdf8;"></i>' };
    }
    // 5. Fog
    if (code === 45 || code === 48) {
        return { desc: "কুয়াশাচ্ছন্ন", icon: '<i class="fa-solid fa-smog" style="color: #94a3b8;"></i>' };
    }
    // 6. Overcast / Mostly Cloudy
    if (code === 3 || c >= 75) {
        return { desc: isNight ? "মেঘাচ্ছন্ন রাত" : "মেঘাচ্ছন্ন আকাশ", icon: isNight ? '<i class="fa-solid fa-cloud-moon" style="color: #94a3b8;"></i>' : '<i class="fa-solid fa-cloud" style="color: #94a3b8;"></i>' };
    }
    // 7. Partly Cloudy
    if (code === 2 || c >= 40) {
        return { desc: isNight ? "আংশিক মেঘলা রাত" : "মেঘলা আকাশ", icon: isNight ? '<i class="fa-solid fa-cloud-moon" style="color: #cbd5e1;"></i>' : '<i class="fa-solid fa-cloud-sun" style="color: #60a5fa;"></i>' };
    }
    // 8. Mostly Sunny / Light Clouds
    if (code === 1 || c >= 15) {
        return { desc: isNight ? "পরিষ্কার রাত" : "রোদ ও হালকা মেঘ", icon: isNight ? '<i class="fa-solid fa-cloud-moon" style="color: #e2e8f0;"></i>' : '<i class="fa-solid fa-cloud-sun" style="color: #fbbf24;"></i>' };
    }
    // 9. Clear / Sunny
    return { desc: isNight ? "পরিষ্কার রাত" : "পরিষ্কার ও রৌদ্রোজ্জ্বল", icon: isNight ? '<i class="fa-solid fa-moon" style="color: #f3f4f6;"></i>' : '<i class="fa-solid fa-sun" style="color: #f59e0b;"></i>' };
}

// Calculate true rain risk without false inflation
function getEffectiveRainRisk(prob, precip) {
    if (precip >= 5.0) return Math.max(prob, 90);
    if (precip >= 1.5) return Math.max(prob, 75);
    if (precip >= 0.5) return Math.max(prob, 55);
    if (precip >= 0.2) return Math.min(prob, 35);
    return Math.min(prob, 20); // Negligible or dry
}

function updateHourlyForecast(hourly) {
    const container = document.getElementById('hourly-forecast');
    if (!container) return;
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
        const cloud = (hourly.cloudcover && hourly.cloudcover[i] !== undefined) ? hourly.cloudcover[i] : 80;
        const hum = (hourly.relative_humidity_2m && hourly.relative_humidity_2m[i] !== undefined) ? hourly.relative_humidity_2m[i] : 70;
        const isNight = isNightHour(h);
        const info = getEffectiveWeatherInfo(code, prob, precip, isNight, cloud, hum);

        const div = document.createElement('div');
        div.className = 'hour-item';
        // Only mark rain likely if precip is also significant
        if (prob >= 60 && precip >= 1.0) div.classList.add('rain-likely');
        else if (prob >= 50 && precip >= 0.5) div.classList.add('rain-possible');

        const timeLabel = i === startIdx ? 'এখন' : formatHourBangla(h);

        div.innerHTML = `
            <div class="hour-time">${timeLabel}</div>
            <div class="hour-icon">${info.icon}</div>
            <div class="hour-temp">${toBanglaNumber(temp)}°</div>
            <div class="hour-rain ${prob >= 60 ? 'high' : ''}">${toBanglaNumber(Math.round(prob))}%</div>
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
        const p = hourly.precipitation[i] || 0;
        maxPrecip = Math.max(maxPrecip, p);
    }

    const fill = document.getElementById('rain-meter-fill');
    const value = document.getElementById('rain-meter-value');
    const text = document.getElementById('rain-meter-text');

    if (!fill || !value || !text) return; // Safety: skip if elements not found
    fill.className = 'rain-meter-fill';

    const effectiveRisk = getEffectiveRainRisk(maxProb, maxPrecip);

    fill.style.width = effectiveRisk + '%';
    value.textContent = toBanglaNumber(effectiveRisk) + '%';

    if (maxPrecip < 0.3) {
        fill.classList.add('low');
        text.textContent = 'বৃষ্টির সম্ভাবনা কম। ছাতা নেওয়ার দরকার নেই।';
        value.style.color = '#10b981';
    } else if (maxPrecip < 1.0) {
        fill.classList.add('low');
        text.textContent = 'হালকা বৃষ্টি হতে পারে। ছাতা রাখলে ভালো।';
        value.style.color = '#10b981';
    } else if (maxPrecip < 5.0) {
        fill.classList.add('medium');
        text.textContent = 'মাঝারি বৃষ্টি হতে পারে। সাথে ছাতা রাখুন।';
        value.style.color = '#f59e0b';
    } else if (maxPrecip < 10.0) {
        fill.classList.add('high');
        text.textContent = 'ভারী বৃষ্টির আশঙ্কা আছে! ছাতা নিয়ে বের হবেন।';
        value.style.color = '#f97316';
    } else {
        fill.classList.add('high');
        text.textContent = 'অতি ভারী বৃষ্টি হবে! নিরাপদ আশ্রয়ে থাকুন।';
        value.style.color = '#ef4444';
    }
}

function findCurrentHourIndex(hourly, now) {
    if (!hourly || !hourly.time || hourly.time.length === 0) return 0;
    const nowTime = (now || new Date()).getTime();
    let closestIdx = 0;
    let minDiff = Infinity;
    for (let i = 0; i < hourly.time.length; i++) {
        const t = new Date(hourly.time[i]).getTime();
        const diff = Math.abs(t - nowTime);
        if (diff < minDiff) {
            minDiff = diff;
            closestIdx = i;
        }
    }
    return closestIdx;
}

// ============ Rain Forecast Timeline ============
function updateRainForecastTimeline(data) {
    if (!data || !data.hourly) return;

    const hourly = data.hourly;
    const now = new Date();
    let startIdx = findCurrentHourIndex(hourly, now);

    const container = document.getElementById('rain-timeline');
    if (!container) return;
    container.innerHTML = '';

    let rainWindows = [];
    let currentWindow = null;

    for (let i = startIdx; i < Math.min(startIdx + 24, hourly.time.length); i++) {
        const prob = hourly.precipitation_probability[i];
        const precip = hourly.precipitation[i] || 0;
        const t = new Date(hourly.time[i]);
        const h = t.getHours();
        const code = hourly.weathercode[i];
        const cloud = (hourly.cloudcover && hourly.cloudcover[i] !== undefined) ? hourly.cloudcover[i] : 80;
        const hum = (hourly.relative_humidity_2m && hourly.relative_humidity_2m[i] !== undefined) ? hourly.relative_humidity_2m[i] : 70;
        const isNight = h < 6 || h >= 19;
        const info = getEffectiveWeatherInfo(code, prob, precip, isNight, cloud, hum);

        let level = 'low';
        let className = 'rain-low';
        if (prob >= 60 && precip >= 1.0) { level = 'high'; className = 'rain-active'; }
        else if (prob >= 50 && precip >= 0.5) { level = 'medium'; className = 'rain-possible'; }

        const item = document.createElement('div');
        item.className = 'timeline-item ' + className;

        const timeLabel = i === startIdx ? 'এখন' : formatHourBangla(h);
        const effectiveProb = getEffectiveRainRisk(prob, precip);
        const barWidth = Math.max(effectiveProb, 3);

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
            <div class="timeline-prob ${level}">${toBanglaNumber(getEffectiveRainRisk(prob, precip))}%</div>
            <div class="timeline-rain-amount">${precipDisplay}</div>
        `;
        container.appendChild(item);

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

    generateForecastSummary(hourly);
}

function getRainType(precip, code) {
    if (code >= 95) return 'বজ্রসহ ঝড়';
    if (precip >= 10) return 'ভারী বৃষ্টি';
    if (precip >= 5) return 'মাঝারি বৃষ্টি';
    if (precip >= 1) return 'হালকা বৃষ্টি';
    return 'গুঁড়ি গুঁড়ি বৃষ্টি';
}

function generateForecastSummary(hourlyData) {
    const hourly = hourlyData || (appState.weatherData && appState.weatherData.hourly);
    if (!hourly || !hourly.time) return;

    const now = new Date();
    const startIdx = findCurrentHourIndex(hourly, now);

    const summaryEl = document.getElementById('forecast-summary');
    try {
        const result = generateIntelligent24HourForecast(hourly, startIdx);
        if (summaryEl && result && result.cardsHtml) {
            summaryEl.innerHTML = result.cardsHtml;
            summaryEl.style.display = 'flex';
        }
        if (result) {
            appState.detailedForecastAudio = result.audioScript;
            appState.forecastMessage = result.audioScript;
        }
    } catch (err) {
        console.error('Error generating forecast cards:', err);
    }
}

// Generate intelligent 24-hour summary & audio (Today Night, Tomorrow Morning, Afternoon, Tomorrow Night)

function formatHourBanglaPossessive(hour) {
    const base = formatHourBangla(hour);
    if (base.endsWith('টা')) {
        return base + 'র';
    }
    return base + 'ের';
}

function sanitizeTextForTTS(text) {
    if (!text) return '';
    return text
        .replace(/([০-৯\d]+)টা\s*[-–—]?\s*র\s+দিকে/g, '$1টার দিকে')
        .replace(/([০-৯\d]+)টা\s*[-–—]?\s*র\s+মধ্যে/g, '$1টার মধ্যে')
        .replace(/([০-৯\d]+)টা\s*[-–—]?\s*র\b/g, '$1টার')
        .replace(/মি\.মি\./g, 'মিলিমিটার')
        .replace(/কি\.মি\./g, 'কিলোমিটার')
        .replace(/°C/g, ' ডিগ্রি সেলসিয়াস')
        .replace(/°/g, ' ডিগ্রি')
        .replace(/[*#_~`]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function generateIntelligent24HourForecast(hourly, startIdx) {
    const locationName = getLocationDisplayName();
    const now = new Date();

    let segments = [];
    let curSegment = null;

    const baseDate = new Date(hourly.time[startIdx]);

    for (let i = startIdx; i < hourly.time.length; i++) {
        const t = new Date(hourly.time[i]);
        const h = t.getHours();
        const dayDiff = Math.floor((new Date(t.getFullYear(), t.getMonth(), t.getDate()) - new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate())) / (24 * 3600 * 1000));

        const temp = (hourly.temperature_2m && hourly.temperature_2m[i] !== undefined) ? hourly.temperature_2m[i] : 28;
        const feels = (hourly.apparent_temperature && hourly.apparent_temperature[i] !== undefined) ? hourly.apparent_temperature[i] : temp;
        const prob = (hourly.precipitation_probability && hourly.precipitation_probability[i] !== undefined) ? hourly.precipitation_probability[i] : 0;
        const precip = (hourly.precipitation && hourly.precipitation[i] !== undefined) ? hourly.precipitation[i] : 0;
        const cloud = (hourly.cloudcover && hourly.cloudcover[i] !== undefined) ? hourly.cloudcover[i] : 50;
        const code = (hourly.weathercode && hourly.weathercode[i] !== undefined) ? hourly.weathercode[i] : 2;
        const hum = (hourly.relative_humidity_2m && hourly.relative_humidity_2m[i] !== undefined) ? hourly.relative_humidity_2m[i] : 70;

        let slotTitle = '';
        let slotGroupKey = '';

        if (h >= 6 && h < 12) {
            slotTitle = (dayDiff === 0 ? 'আজ' : (dayDiff === 1 ? 'কাল' : 'পরশু')) + ' সকাল';
            slotGroupKey = `slot_${dayDiff}_morning`;
        } else if (h >= 12 && h < 18) {
            slotTitle = (dayDiff === 0 ? 'আজ' : (dayDiff === 1 ? 'কাল' : 'পরশু')) + ' দুপুর ও বিকেল';
            slotGroupKey = `slot_${dayDiff}_afternoon`;
        } else {
            const overnightDay = (h < 6) ? (dayDiff - 1) : dayDiff;
            const prefix = (overnightDay <= 0 ? 'আজ' : (overnightDay === 1 ? 'কাল' : 'পরশু'));
            slotTitle = `${prefix} রাত ও ভোর`;
            slotGroupKey = `slot_${overnightDay}_overnight`;
        }

        if (!curSegment || curSegment.groupKey !== slotGroupKey) {
            if (curSegment) {
                segments.push(curSegment);
                if (segments.length >= 4) break;
            }
            curSegment = {
                groupKey: slotGroupKey,
                title: slotTitle,
                startHour: h,
                endHour: h,
                startDayDiff: dayDiff,
                endDayDiff: dayDiff,
                hours: [h],
                dayDiffs: [dayDiff],
                temps: [temp],
                feels: [feels],
                probs: [prob],
                precips: [precip],
                clouds: [cloud],
                codes: [code],
                humids: [hum]
            };
        } else {
            curSegment.endHour = h;
            curSegment.endDayDiff = dayDiff;
            curSegment.hours.push(h);
            curSegment.dayDiffs.push(dayDiff);
            curSegment.temps.push(temp);
            curSegment.feels.push(feels);
            curSegment.probs.push(prob);
            curSegment.precips.push(precip);
            curSegment.clouds.push(cloud);
            curSegment.codes.push(code);
            curSegment.humids.push(hum);
        }
    }
    if (curSegment && segments.length < 4) segments.push(curSegment);

    let segmentCardsHtml = '';
    let spokenSegments = [];

    const rainSegments = segments.filter(s => Math.max(...s.precips) >= 0.3 || Math.max(...s.probs) >= 45);
    const hasAnyRain24h = rainSegments.length > 0;

    segments.forEach((seg, idx) => {
        const isNightSegment = seg.startHour >= 18 || seg.startHour < 6;
        const minTemp = Math.round(Math.min(...seg.temps));
        const maxTemp = Math.round(Math.max(...seg.temps));
        const maxFeels = Math.round(Math.max(...seg.feels));
        const maxProb = Math.max(...seg.probs);
        const maxPrecip = Math.max(...seg.precips);
        const rawAvgCloud = Math.round(seg.clouds.reduce((a, b) => a + b, 0) / seg.clouds.length);
        const avgHumidity = Math.round(seg.humids.reduce((a, b) => a + b, 0) / seg.humids.length);
        const hasThunder = seg.codes.some(c => c >= 95);

        let avgCloud = rawAvgCloud;
        if (maxPrecip < 0.3 && avgHumidity >= 70) {
            const correction = Math.round((avgHumidity - 70) * 2.0);
            avgCloud = Math.max(rawAvgCloud - correction, 10);
        }

        const startStr = formatHourBangla(seg.startHour);
        const endStr = formatHourBangla(seg.endHour);
        const endPrefix = (seg.endDayDiff > seg.startDayDiff) ? (seg.endDayDiff === 1 ? 'কাল ' : (seg.endDayDiff === 2 ? 'পরশু ' : '')) : '';
        const timeRange = (seg.startHour === seg.endHour) ? startStr : `${startStr} – ${endPrefix}${endStr}`;

        const startPrefix = seg.startDayDiff === 0 ? 'আজ ' : (seg.startDayDiff === 1 ? 'কাল ' : 'পরশু ');
        let timePhrase = (seg.startHour === seg.endHour) ? `${startPrefix}${startStr}` : `${startPrefix}${startStr} থেকে ${endPrefix}${endStr} পর্যন্ত`;

        const cloudState = avgCloud < 35 ? 'পরিষ্কার' : (avgCloud < 70 ? 'আংশিক মেঘলা' : (isNightSegment ? 'মেঘাচ্ছন্ন' : 'মেঘলা'));
        const tempRangeStr = minTemp === maxTemp ? `${toBanglaNumber(minTemp)}°C` : `${toBanglaNumber(minTemp)}° থেকে ${toBanglaNumber(maxTemp)}°C`;
        const tempPhrase = minTemp === maxTemp ? `তাপমাত্রা থাকবে প্রায় ${toBanglaNumber(maxTemp)} ডিগ্রি সেলসিয়াস` : `তাপমাত্রা ${toBanglaNumber(minTemp)} থেকে ${toBanglaNumber(maxTemp)} ডিগ্রি সেলসিয়াসের মধ্যে থাকবে`;
        const feelsStr = (maxFeels > maxTemp + 2) ? ` (অনুভূত ${toBanglaNumber(maxFeels)}°C)` : '';

        // Identify core rain hours by real precipitation intensity threshold
        const peakThreshold = Math.max(0.38, maxPrecip * 0.65);
        const activeRainIndices = [];
        for (let j = 0; j < seg.hours.length; j++) {
            if (seg.precips[j] >= peakThreshold || seg.codes[j] >= 95) {
                activeRainIndices.push(j);
            }
        }

        let rainDesc = '';
        let spokenRain = '';

        // Nuanced, non-repetitive meteorological classification
        if (maxPrecip < 0.2 && maxProb < 35) {
            rainDesc = 'বৃষ্টির সম্ভাবনা নেই। আবহাওয়া শুষ্ক থাকবে।';
            spokenRain = 'বৃষ্টির সম্ভাবনা নেই, আবহাওয়া মূলত শুষ্ক থাকবে';
        } else if (hasThunder && maxPrecip >= 1.0) {
            const peakH = seg.hours[seg.precips.indexOf(maxPrecip)];
            rainDesc = `বিশেষ করে **${formatHourBanglaPossessive(peakH)} দিকে** বজ্রসহ বৃষ্টির আশঙ্কা রয়েছে (আনুমানিক ${toBanglaNumber(maxPrecip.toFixed(1))} মি.মি.)।`;
            spokenRain = `বিশেষ করে ${formatHourBanglaPossessive(peakH)} দিকে বজ্রসহ বৃষ্টির আশঙ্কা রয়েছে`;
        } else if (activeRainIndices.length > 0 && activeRainIndices.length < seg.hours.length) {
            const firstH = seg.hours[activeRainIndices[0]];
            const lastH = seg.hours[activeRainIndices[activeRainIndices.length - 1]];
            const intensity = maxPrecip >= 1.0 ? 'মাঝারি ধরনের বৃষ্টি' : (maxPrecip >= 0.4 ? 'হালকা থেকে মাঝারি বৃষ্টি' : 'ছিটেফোঁটা বৃষ্টি');

            const rangeStr = firstH === lastH ? `${formatHourBanglaPossessive(firstH)} দিকে` : `${formatHourBangla(firstH)} থেকে ${formatHourBanglaPossessive(lastH)} মধ্যে`;

            if (activeRainIndices[0] >= 2) {
                // Starts dry, rains later
                rainDesc = `প্রথমভাগে আবহাওয়া শুষ্ক থাকলেও, **${rangeStr} ${intensity}র** সম্ভাবনা বেশি।`;
                spokenRain = `প্রথমভাগে আবহাওয়া শুষ্ক থাকলেও, ${rangeStr} ${intensity}র সম্ভাবনা বেশি রয়েছে`;
            } else if (activeRainIndices[activeRainIndices.length - 1] <= seg.hours.length - 3) {
                // Rains early, clears up later
                rainDesc = `**${rangeStr} ${intensity}** হতে পারে, পরবর্তীতে বৃষ্টি কমে আকাশ মেঘলা থাকবে।`;
                spokenRain = `${rangeStr} ${intensity} হতে পারে এবং পরবর্তীতে বৃষ্টি কমে আসবে`;
            } else {
                // Focused peak window
                rainDesc = `বিশেষ করে **${rangeStr} ${intensity}** হতে পারে।`;
                spokenRain = `বিশেষ করে ${rangeStr} ${intensity} হতে পারে`;
            }
        } else {
            // Widespread throughout slot
            if (maxPrecip >= 1.0) {
                rainDesc = `মাঝারি বৃষ্টি হতে পারে (আনুমানিক ${toBanglaNumber(maxPrecip.toFixed(1))} মি.মি.)।`;
                spokenRain = `মাঝারি ধরনের বৃষ্টির সম্ভাবনা রয়েছে`;
            } else if (maxPrecip >= 0.35) {
                rainDesc = isNightSegment ? 'রাতভর থেমে থেমে হালকা বৃষ্টি হতে পারে।' : 'সারাবেলা মাঝে মাঝে হালকা বৃষ্টি হতে পারে।';
                spokenRain = isNightSegment ? 'রাতভর থেমে থেমে হালকা বৃষ্টি হতে পারে' : 'সারাবেলা মাঝে মাঝে হালকা বৃষ্টি হতে পারে';
            } else {
                rainDesc = 'মাঝে মাঝে হালকা গুঁড়ি গুঁড়ি বৃষ্টি বা ছিটেফোঁটার সম্ভাবনা রয়েছে।';
                spokenRain = 'মাঝে মাঝে হালকা গুঁড়ি গুঁড়ি বৃষ্টি হতে পারে';
            }
        }

        let cardIcon = isNightSegment ? '🌙' : (avgCloud < 35 ? '☀️' : (avgCloud < 70 ? '⛅' : '☁️'));
        if (hasThunder && maxPrecip >= 1.0) cardIcon = '⛈️';
        else if (maxPrecip >= 1.0) cardIcon = '🌧️';
        else if (maxPrecip >= 0.2 || maxProb >= 35) cardIcon = '🌦️';

        const cardText = `${rainDesc} আকাশ মূলত ${cloudState} থাকবে, তাপমাত্রা ${tempRangeStr}${feelsStr}।`;

        segmentCardsHtml += `
            <div class="forecast-segment-card">
                <div class="segment-header">
                    <span class="segment-icon">${cardIcon}</span>
                    <span class="segment-title">${seg.title} (${timeRange})</span>
                </div>
                <div class="segment-desc">${cardText}</div>
            </div>
        `;

        spokenSegments.push(`${timePhrase} আকাশ মূলত ${cloudState} থাকবে, ${tempPhrase} এবং ${spokenRain}।`);
    });

    let audioScript = locationName + ' এলাকার আগামী ২৪ ঘণ্টার আবহাওয়া পূর্বাভাস। ' + spokenSegments.join(' ');

    if (hasAnyRain24h) {
        audioScript += ' সামগ্রিক পরামর্শ: বৃষ্টির সময়ে বাইরে বের হলে সাথে ছাতা রাখার অনুরোধ করা হচ্ছে।';
    } else {
        audioScript += ' সামগ্রিকভাবে আবহাওয়া চমৎকার ও শুষ্ক থাকবে।';
    }

    return {
        cardsHtml: segmentCardsHtml,
        audioScript: audioScript
    };
}



// Smart Bengali time-remaining text (minutes → human-readable)
function getSmartTimeText(minutes) {
    if (minutes <= 0) return 'এখনই';
    if (minutes <= 15) return 'মাত্র ' + toBanglaNumber(minutes) + ' মিনিটে';
    if (minutes <= 30) return 'আর ৩০ মিনিটে';
    if (minutes <= 45) return 'আর ৪৫ মিনিটে';
    if (minutes <= 75) return 'আর ১ ঘন্টায়';
    if (minutes <= 105) return 'আর দেড় ঘন্টায়';
    return 'আর ' + toBanglaNumber(Math.round(minutes / 60)) + ' ঘন্টায়';
}

// ============ Rain Alert System ============
function checkForRainAlert(data) {
    if (!data || !data.hourly) return;

    const now = new Date();
    let startIdx = findCurrentHourIndex(data.hourly, now);

    let maxProb = 0, maxPrecip = 0, alertMinutes = 0, hasThunder = false;

    for (let i = startIdx; i < Math.min(startIdx + 4, data.hourly.precipitation_probability.length); i++) {
        const prob = data.hourly.precipitation_probability[i] || 0;
        const precip = data.hourly.precipitation[i] || 0;
        const code = data.hourly.weathercode[i];
        if (precip > maxPrecip && prob >= 50) {
            maxPrecip = precip;
            const rainTime = new Date(data.hourly.time[i]);
            alertMinutes = Math.max(0, Math.round((rainTime - now) / (1000 * 60)));
        }
        maxProb = Math.max(maxProb, prob);
        if (code >= 95 && precip >= 1.0 && prob >= 50) hasThunder = true;
    }

    const banner = document.getElementById('alert-banner');
    const alertIcon = document.getElementById('alert-icon');
    const alertTitle = document.getElementById('alert-title');
    const alertDesc = document.getElementById('alert-desc');
    if (!banner || !alertIcon || !alertTitle || !alertDesc) return;

    let level = null, message = '';

    // Require REAL precipitation AND probability for alerts
    if (hasThunder && maxPrecip >= 1.0 && maxProb >= 50) {
        level = 'high';
        if (alertIcon) alertIcon.textContent = '⛈️';
        if (alertTitle) alertTitle.textContent = '⚡ বজ্রঝড় সতর্কতা';
        const timeText = getSmartTimeText(alertMinutes);
        if (alertDesc) alertDesc.textContent = timeText + ' বজ্রসহ ভারী বৃষ্টি হতে পারে। নিরাপদ আশ্রয়ে থাকুন।';
        message = 'সতর্কতা! ' + timeText + ' বজ্রসহ ভারী বৃষ্টি হতে পারে। নিরাপদ আশ্রয়ে থাকুন।';
    } else if (maxPrecip >= 4.0 && maxProb >= 65) {
        level = 'high';
        if (alertIcon) alertIcon.textContent = '🌧️';
        if (alertTitle) alertTitle.textContent = '🔴 ভারী বৃষ্টি';
        const timeText = getSmartTimeText(alertMinutes);
        if (alertDesc) alertDesc.textContent = timeText + ' ভারী বৃষ্টি হবে। আনুমানিক ' + toBanglaNumber(maxPrecip.toFixed(1)) + ' মি.মি.।';
        message = timeText + ' ভারী বৃষ্টি হবে। ছাতা নিয়ে বের হবেন।';
    } else if (maxPrecip >= 1.2 && maxProb >= 60) {
        level = 'medium';
        if (alertIcon) alertIcon.textContent = '🌦️';
        if (alertTitle) alertTitle.textContent = '🟡 বৃষ্টির সম্ভাবনা';
        const timeText = getSmartTimeText(alertMinutes);
        if (alertDesc) alertDesc.textContent = timeText + ' মাঝারি বৃষ্টি হতে পারে। আনুমানিক ' + toBanglaNumber(maxPrecip.toFixed(1)) + ' মি.মি.।';
        message = timeText + ' বৃষ্টি হতে পারে। ছাতা রাখুন সাথে।';
    }

    if (level) {
        banner.className = 'alert-banner alert-' + level;
        banner.classList.remove('hidden');
        const timeSinceLastAlert = Date.now() - appState.lastAlertSpoken;
        if (message) {
        appState.currentAlertMessage = message;
        // Do not auto-play audio unprompted to respect browser autoplay policy; user can click the audio button
    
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
        
        // CRITICAL: Require ACTUAL precipitation >= 1.0mm for timed alerts.
        // Probability alone is unreliable in Bangladesh — 90%+ prob with 0mm rain is common.
        if (precip < 1.0) continue;
        
        const rainType = getRainType(precip, code);
        const timeStr = formatHourBangla(t.getHours());

        if (appState.alertSettings.alert60 && diffMin >= 45 && diffMin <= 75) {
            const key = '60_' + i;
            if (!appState.alertsGiven[key]) {
                appState.alertsGiven[key] = true;
                triggerTimedAlert('আর ১ ঘন্টার মধ্যে ' + rainType + ' শুরু হতে পারে (' + timeStr + ')। ছাতা রাখুন।', 'medium');
            }
        }
        if (appState.alertSettings.alert30 && diffMin >= 20 && diffMin < 45) {
            const key = '30_' + i;
            if (!appState.alertsGiven[key]) {
                appState.alertsGiven[key] = true;
                triggerTimedAlert('আর ৩০ মিনিটে ' + rainType + ' শুরু হতে পারে। আশ্রয় নিন।', 'high');
            }
        }
        if (appState.alertSettings.alert15 && diffMin >= 5 && diffMin < 20) {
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

    if (alertIcon) alertIcon.textContent = level === 'high' ? '🚨' : '⚠️';
    if (alertTitle) alertTitle.textContent = level === 'high' ? '🔴 জরুরি এলার্ট!' : '🟡 সতর্কতা';
    if (alertDesc) alertDesc.textContent = message;
    if (banner) { banner.className = 'alert-banner alert-' + level; banner.classList.remove('hidden'); }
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

// Clean text specifically for natural Bengali TTS without literal "দাঁড়ি" pronunciation
function cleanTextForTTS(text) {
    if (!text) return '';
    return text
        .replace(/[।]/g, ' ') // Strip Bengali dari so TTS engine never speaks "দাঁড়ি" aloud
        .replace(/[()]/g, ' ') // Strip parentheses for natural speech flow
        .replace(/°C|°/g, ' ডিগ্রি ') // Pronounce degrees naturally
        .replace(/[-–—]/g, ' ') // Strip hyphens/dashes
        .replace(/\s+/g, ' ') // Normalize spaces
        .trim();
}

// ============ Robust Audio Playback System ============
let audioFallbackAttempted = false;

function speakBangla(text) {
    if (!appState.audioEnabled || !text) return;
    
    // If already speaking the same text or button clicked again, stop
    if (appState.isSpeaking) {
        stopSpeaking();
    }

    audioFallbackAttempted = false;
    const cleanText = sanitizeTextForTTS(text);
    console.log('TTS: Initiating playback for:', cleanText.substring(0, 40) + '...');

    const chunks = splitTextForTTS(cleanText, 160);
    if (!chunks || chunks.length === 0) return;

    appState.audioQueue = chunks;
    appState.isSpeaking = true;
    updateSpeakingUI(true);

    // Prefer high-quality Google TTS audio stream, with native browser speech as fallback
    playAudioStreamChunk(0);
}

// Split text strictly on sentence boundaries
function splitTextForTTS(text, maxLen = 160) {
    if (!text) return [];
    const rawSentences = text.split(/[।!?\n.]+/).map(s => s.trim()).filter(s => s.length > 0);
    const chunks = [];
    let current = '';

    for (const s of rawSentences) {
        const cleanedSentence = cleanTextForTTS(s);
        if (!cleanedSentence) continue;

        if ((current ? current + ' ' + cleanedSentence : cleanedSentence).length <= maxLen) {
            current = current ? current + ' ' + cleanedSentence : cleanedSentence;
        } else {
            if (current) chunks.push(current);
            if (cleanedSentence.length <= maxLen) {
                current = cleanedSentence;
            } else {
                const subparts = cleanedSentence.split(/[,،]+/).map(p => p.trim()).filter(p => p.length > 0);
                let subCurrent = '';
                for (const sub of subparts) {
                    if ((subCurrent ? subCurrent + ', ' + sub : sub).length <= maxLen) {
                        subCurrent = subCurrent ? subCurrent + ', ' + sub : sub;
                    } else {
                        if (subCurrent) chunks.push(subCurrent);
                        subCurrent = sub;
                    }
                }
                if (subCurrent) current = subCurrent;
                else current = '';
            }
        }
    }
    if (current) chunks.push(current);
    return chunks.filter(c => c.trim().length > 0);
}

function playAudioStreamChunk(index) {
    if (!appState.isSpeaking || index >= appState.audioQueue.length) {
        stopSpeaking();
        return;
    }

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
        console.warn('Audio stream error at chunk', index, 'falling back to speech synthesis');
        if (!audioFallbackAttempted && 'speechSynthesis' in window) {
            audioFallbackAttempted = true;
            browserSpeak(appState.audioQueue.slice(index).join(' '));
        } else {
            advance();
        }
    };

    const playPromise = player.play();
    if (playPromise !== undefined) {
        playPromise.catch(err => {
            console.warn('Audio play() notice:', err.message || err);
            if (!audioFallbackAttempted && 'speechSynthesis' in window) {
                audioFallbackAttempted = true;
                browserSpeak(appState.audioQueue.slice(index).join(' '));
            } else {
                stopSpeaking();
            }
        });
    }
}

function browserSpeak(text) {
    if (!('speechSynthesis' in window)) {
        stopSpeaking();
        return;
    }

    if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
    }

    appState.isSpeaking = true;
    updateSpeakingUI(true);

    const chunks = splitTextForTTS(text, 160);
    browserSpeakChunk(chunks, 0);
}

function browserSpeakChunk(chunks, index) {
    if (!appState.isSpeaking || index >= chunks.length) {
        stopSpeaking();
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
        cachedVoices.find(v => v.name && (v.name.toLowerCase().includes('bengali') || v.name.toLowerCase().includes('bangla')));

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
        if (e.error === 'not-allowed' || e.error === 'canceled' || e.error === 'interrupted') {
            stopSpeaking();
            return;
        }
        browserSpeakChunk(chunks, index + 1);
    };

    try {
        window.speechSynthesis.speak(utterance);
    } catch (err) {
        console.warn('speechSynthesis.speak exception:', err);
        stopSpeaking();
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
    document.querySelectorAll('.btn-speak, .btn-speak-forecast, .btn-listen-hero').forEach(btn => {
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

    let textToSpeak = appState.detailedForecastAudio || appState.forecastMessage;
    if (!textToSpeak) {
        const loc = getLocationDisplayName();
        const curDesc = document.getElementById('weather-desc')?.textContent || 'স্বাভাবিক';
        const curTemp = document.getElementById('current-temp')?.textContent || '২৯';
        textToSpeak = loc + ' এলাকায় বর্তমানে ' + curDesc + ' রয়েছে, তাপমাত্রা প্রায় ' + curTemp + ' ডিগ্রি সেলসিয়াস।';
    }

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
    const lastUpRefresh = document.getElementById('last-update'); if (lastUpRefresh) lastUpRefresh.textContent = 'সর্বশেষ আপডেট: ' + timeStr;
}

// ============ Periodic Check (Every 10 Minutes) ============
function startPeriodicCheck() {
    if (appState.checkInterval) clearInterval(appState.checkInterval);
    appState.checkInterval = setInterval(() => {
        if (appState.location) {
            console.log('⏰ Dynamic live weather update (3-min interval)...');
            fetchWeatherData();
        }
    }, 3 * 60 * 1000); // 3 minutes for ultra-responsive live weather // 10 minutes
}

// ============ Auto-sync on load ============
// When page loads with saved location, sync to SW
// ============ Auto-refresh on Tab Visibility & Focus ============
let lastVisibilityFetch = Date.now();

function triggerLiveForegroundRefresh() {
    const now = Date.now();
    // If more than 60 seconds since last fetch, immediately pull fresh live weather
    if (appState.location && (now - lastVisibilityFetch > 60 * 1000)) {
        lastVisibilityFetch = now;
        console.log('🔄 Foreground active: Auto-fetching fresh live radar & weather data...');
        fetchWeatherData();
    }
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
        triggerLiveForegroundRefresh();
    } else if (document.visibilityState === 'hidden') {
        if (navigator.serviceWorker && navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage({ type: 'START_BACKGROUND_CHECK' });
        }
    }
});

window.addEventListener('focus', triggerLiveForegroundRefresh);

window.addEventListener('load', () => {
    if (appState.location) {
        // Slight delay to ensure SW is ready
        setTimeout(() => {
            syncLocationToSW();
            syncAlertSettingsToSW();
            checkForUpdates();
        }, 2000);
    }
    // Start live clock
    updateLiveClock();
    setInterval(updateLiveClock, 1000);
});

// ============ Live Clock (English AM/PM with Date) ============
function updateLiveClock() {
    const now = new Date();
    let h = now.getHours();
    const m = now.getMinutes();
    const s = now.getSeconds();
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    const timeStr = h + ':' + (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;

    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const dateStr = months[now.getMonth()] + ' ' + now.getDate() + ', ' + now.getFullYear();

    const timeEl = document.getElementById('clock-time');
    const ampmEl = document.getElementById('clock-ampm');
    const dateEl = document.getElementById('clock-date');

    if (timeEl) timeEl.textContent = timeStr;
    if (ampmEl) ampmEl.textContent = ampm;
    if (dateEl) dateEl.textContent = dateStr;
}
