// ============================================
// ঝড়ি এলার্ট (Jhori Alert) v2.6.4
// এন্টারপ্রাইজ সর্ব-ঋতু ইউনিফাইড ওয়েদার ইঞ্জিন, ৫-মডেল কনসেনসাস, নেটিভ GPS ও প্রাকৃতিক বাংলা ভয়েস
// ============================================

// CI বিল্ডের সময় ইনজেক্ট করা মেটাডেটা
const APP_VERSION = typeof JHORI_APP_VERSION !== 'undefined' ? JHORI_APP_VERSION : '2.6.4';
const APP_BUILD_ID = '__BUILD_ID__';
const APP_COMMIT_SHA = '__COMMIT_SHA__';

const WEATHER_POLL_INTERVAL_MS = 5 * 60 * 1000; // ৫ মিনিট (Open-Meteo ১৫-মিনিট স্লটের সাথে সামঞ্জস্যপূর্ণ)
const FOREGROUND_REFRESH_COOLDOWN_MS = 2 * 60 * 1000; // ২ মিনিট কুলডাউন
const CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000; // সর্বোচ্চ ৬ ঘণ্টা পুরনো ক্যাশ স্টার্টআপে দেখানো যাবে

// ============ Global App State ============
let appState = {
    location: null,
    weatherData: null,
    audioEnabled: true,
    alertsGiven: {},
    lastAlertLevel: null,
    lastAlertSpoken: 0,
    lastFetchTime: 0,
    activeFetchPromise: null,
    checkInterval: null,
    isSpeaking: false,
    currentAudio: null,
    audioQueue: [],
    currentAlertMessage: '',
    forecastMessage: '',
    detailedForecastAudio: null,
    alertSettings: { alert15: true, alert30: true, alert60: true }
};

// ============ Fallback Helpers (যদি data.js লোড না হয়) ============
function safeNumber(val, fallback = null) {
    if (typeof safeNum === 'function') return safeNum(val, fallback);
    if (val === null || val === undefined || val === '') return fallback;
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
}

function safeEscapeHtml(str) {
    if (typeof escapeHtml === 'function') return escapeHtml(str);
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function safeParseDhakaISO(isoStr) {
    if (typeof parseDhakaISO === 'function') return parseDhakaISO(isoStr);
    if (!isoStr || typeof isoStr !== 'string') return NaN;
    const hasOffset = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(isoStr);
    return Date.parse(hasOffset ? isoStr : `${isoStr}+06:00`);
}

function safeGetDhakaParts(ms) {
    if (typeof getDhakaParts === 'function') return getDhakaParts(ms);
    const d = new Date((typeof ms === 'number' ? ms : Date.now()) + 6 * 3600000);
    return {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth(),
        day: d.getUTCDate(),
        hour: d.getUTCHours(),
        minute: d.getUTCMinutes(),
        second: d.getUTCSeconds(),
        daySerial: Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 86400000),
        dateKey: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
    };
}

// ============ Global Error Handler (Splash-Screen Safety Net) ============
window.addEventListener('error', function(e) {
    console.error('[Jhori Global Error]', e.error || e.message);
    const loadingScreen = document.getElementById('loading-screen');
    if (loadingScreen && loadingScreen.classList.contains('active')) {
        setTimeout(function() {
            const ls = document.getElementById('loading-screen');
            if (ls && ls.classList.contains('active')) {
                document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
                const target = appState.location
                    ? document.getElementById('main-screen')
                    : document.getElementById('setup-screen');
                if (target) target.classList.add('active');
            }
        }, 1200);
    }
});

// ============================================================
// একক কেন্দ্রীয় মেটিওরোলজি ইঞ্জিন (Single Source of Truth)
// Hero, Rain Meter, Hourly, Timeline, 4-Slot Cards, Alert Banner ও Timed Alerts
// সবাই ঠিক এই একটি ইঞ্জিনের একই WMO ও মি.মি./ঘণ্টা মানদণ্ড ব্যবহার করে।
// ============================================================

const WEATHER_CONSENSUS_MODELS = [
    'ecmwf_ifs025',
    'gfs_seamless',
    'icon_seamless',
    'ukmo_seamless',
    'gem_seamless'
];

function calcMedian(sortedNums) {
    if (!sortedNums || sortedNums.length === 0) return null;
    const mid = Math.floor(sortedNums.length / 2);
    return sortedNums.length % 2 === 1
        ? sortedNums[mid]
        : (sortedNums[mid - 1] + sortedNums[mid]) / 2;
}

function calcTrimmedMean(nums) {
    if (!nums || nums.length === 0) return null;
    const sorted = [...nums].sort((a, b) => a - b);
    if (sorted.length >= 4) {
        const inner = sorted.slice(1, -1);
        return inner.reduce((a, b) => a + b, 0) / inner.length;
    }
    return calcMedian(sorted);
}

function detectWeatherModels(section) {
    if (!section || typeof section !== 'object') return [];
    const found = WEATHER_CONSENSUS_MODELS.filter(m => Array.isArray(section[`precipitation_${m}`]));
    if (found.length > 0) return found;
    return Object.keys(section)
        .filter(k => k.startsWith('precipitation_') && !k.startsWith('precipitation_probability') && !k.startsWith('precipitation_sum'))
        .map(k => k.slice('precipitation_'.length));
}

function computeConsensusPrecipAndCode({ ratesMmH, probs, codes, cloud, hasFogCount }) {
    const validRates = ratesMmH.filter(v => v !== null && v >= 0);
    const sortedRates = [...validRates].sort((a, b) => a - b);
    const medianRate = calcMedian(sortedRates) ?? 0;
    const trimmedRate = calcTrimmedMean(sortedRates) ?? 0;

    const rainCount = validRates.filter(v => v >= 0.4).length;
    const modRainCount = validRates.filter(v => v >= 1.5).length;
    const drizzleCount = validRates.filter(v => v >= 0.1).length;

    let rateMmH = medianRate;
    if (rainCount >= 3) {
        rateMmH = Math.max(medianRate, trimmedRate);
    } else if (modRainCount >= 2 && sortedRates.length >= 2) {
        const secondHigh = sortedRates[sortedRates.length - 2];
        rateMmH = Math.max(trimmedRate, secondHigh * 0.65);
    } else if (rainCount === 2) {
        rateMmH = Math.max(medianRate, trimmedRate * 0.85);
    } else if (drizzleCount >= 3) {
        rateMmH = medianRate;
    }
    rateMmH = Number(Math.max(0, rateMmH).toFixed(2));

    let prob = null;
    const validProbs = (probs || []).filter(v => v !== null && v >= 0);
    if (validProbs.length > 0) {
        prob = Math.round(Math.min(100, Math.max(0, calcTrimmedMean(validProbs))));
    }

    const validCodes = (codes || []).filter(c => c !== null);
    const thunderCodes = validCodes.filter(c => c >= 95);
    const sleetCodes = validCodes.filter(c => c === 66 || (c >= 71 && c <= 77) || c === 85 || c === 86);
    const showerDominant = validCodes.filter(c => c >= 80 && c <= 82).length >= 2;

    let code = 0;
    const allowThunder = thunderCodes.length >= 2 ||
        (thunderCodes.length === 1 && rateMmH >= 1.5 && (prob === null || prob >= 55));

    if (allowThunder) {
        const hailCodes = thunderCodes.filter(c => c === 96 || c === 99);
        code = (hailCodes.length >= 2 || (hailCodes.length === 1 && rateMmH >= 5.0)) ? hailCodes[0] : 95;
    } else if (sleetCodes.length >= 2 && rateMmH >= 0.1) {
        code = sleetCodes[0];
    } else if (rateMmH >= 0.1 && (prob === null || prob >= 25 || rainCount >= 2 || rateMmH >= 0.4)) {
        if (rateMmH >= 5.0) code = showerDominant ? 82 : 65;
        else if (rateMmH >= 1.5) code = showerDominant ? 81 : 63;
        else if (rateMmH >= 0.4) code = showerDominant ? 80 : 61;
        else code = rateMmH >= 0.25 ? 53 : 51;
    } else if (hasFogCount >= 2) {
        code = validCodes.filter(c => c === 48).length >= 2 ? 48 : 45;
    } else {
        const cCloud = cloud !== null ? cloud : 50;
        if (cCloud < 15) code = 0;
        else if (cCloud < 45) code = 1;
        else if (cCloud < 75) code = 2;
        else code = 3;
    }

    return { rateMmH, prob, code };
}

function normalizeWeatherPayload(raw) {
    if (!raw || typeof raw !== 'object') return raw;
    const data = raw;
    if (data._consensusNormalized) return data;

    // ১. মাল্টি-মডেল কনসেনসাস (ECMWF + NOAA GFS + DWD ICON + UKMO + CMC GEM)
    const hourlyModels = detectWeatherModels(data.hourly);
    if (hourlyModels.length >= 2 && data.hourly && Array.isArray(data.hourly.time)) {
        const h = data.hourly;
        const len = h.time.length;
        const collect = (field, idx) => hourlyModels
            .map(m => safeNumber(h[`${field}_${m}`]?.[idx], null))
            .filter(v => v !== null);

        const outTemp = new Array(len);
        const outApparent = new Array(len);
        const outHumidity = new Array(len);
        const outDew = new Array(len);
        const outVis = new Array(len);
        const outCloud = new Array(len);
        const outWind = new Array(len);
        const outGust = new Array(len);
        const outPrecip = new Array(len);
        const outProb = new Array(len);
        const outCode = new Array(len);
        const outIsDay = new Array(len);

        for (let i = 0; i < len; i++) {
            const temps = collect('temperature_2m', i);
            const apps = collect('apparent_temperature', i);
            const hums = collect('relative_humidity_2m', i);
            const dews = collect('dew_point_2m', i);
            const viss = collect('visibility', i);
            const clouds = collect('cloud_cover', i);
            const winds = collect('wind_speed_10m', i);
            const gusts = collect('wind_gusts_10m', i);
            const isDays = collect('is_day', i);

            outTemp[i] = temps.length ? Number(calcTrimmedMean(temps).toFixed(1)) : null;
            outApparent[i] = apps.length ? Number(calcTrimmedMean(apps).toFixed(1)) : outTemp[i];
            outHumidity[i] = hums.length ? Math.round(calcTrimmedMean(hums)) : null;
            outDew[i] = dews.length ? Number(calcTrimmedMean(dews).toFixed(1)) : null;
            outVis[i] = viss.length ? Math.round(calcTrimmedMean(viss)) : null;
            outCloud[i] = clouds.length ? Math.round(calcTrimmedMean(clouds)) : 50;

            const sortedW = [...winds].sort((a, b) => a - b);
            const sortedG = [...gusts].sort((a, b) => a - b);
            const galeWCount = sortedW.filter(v => v >= 45).length;
            const galeGCount = sortedG.filter(v => v >= 62).length;
            outWind[i] = sortedW.length
                ? Number((galeWCount >= 2 ? sortedW[sortedW.length - 2] : calcTrimmedMean(sortedW)).toFixed(1))
                : 0;
            outGust[i] = sortedG.length
                ? Number((galeGCount >= 2 ? sortedG[sortedG.length - 2] : calcTrimmedMean(sortedG)).toFixed(1))
                : 0;

            outIsDay[i] = isDays.length
                ? (isDays.filter(v => v === 1).length >= Math.ceil(isDays.length / 2) ? 1 : 0)
                : null;

            const rates = hourlyModels.map(m => Math.max(0, safeNumber(h[`precipitation_${m}`]?.[i], 0)));
            const probs = hourlyModels.map(m => safeNumber(h[`precipitation_probability_${m}`]?.[i], null));
            const codes = hourlyModels.map(m => safeNumber(h[`weather_code_${m}`]?.[i] ?? h[`weathercode_${m}`]?.[i], null));
            const fogCount = codes.filter(c => c === 45 || c === 48).length;

            const cons = computeConsensusPrecipAndCode({
                ratesMmH: rates,
                probs,
                codes,
                cloud: outCloud[i],
                hasFogCount: fogCount
            });
            outPrecip[i] = cons.rateMmH;
            outProb[i] = cons.prob ?? 0;
            outCode[i] = cons.code;
        }

        h.temperature_2m = outTemp;
        h.apparent_temperature = outApparent;
        h.relative_humidity_2m = outHumidity;
        h.dew_point_2m = outDew;
        h.visibility = outVis;
        h.cloud_cover = outCloud;
        h.wind_speed_10m = outWind;
        h.wind_gusts_10m = outGust;
        h.precipitation = outPrecip;
        h.precipitation_probability = outProb;
        h.weather_code = outCode;
        if (outIsDay.some(v => v !== null)) h.is_day = outIsDay;

        // ঘণ্টা অনুযায়ী কনসেনসাস মেটা ম্যাপ (minutely_15 কনসেনসাসের জন্য)
        const hourCloudMap = new Map();
        const hourProbMap = new Map();
        for (let i = 0; i < len; i++) {
            const key = String(h.time[i]).slice(0, 13);
            hourCloudMap.set(key, outCloud[i]);
            hourProbMap.set(key, outProb[i]);
        }

        const m15Models = detectWeatherModels(data.minutely_15);
        if (m15Models.length >= 2 && data.minutely_15 && Array.isArray(data.minutely_15.time)) {
            const m15 = data.minutely_15;
            const mLen = m15.time.length;
            const mPrecip = new Array(mLen);
            const mCode = new Array(mLen);

            for (let i = 0; i < mLen; i++) {
                const hk = String(m15.time[i]).slice(0, 13);
                const hCloud = hourCloudMap.has(hk) ? hourCloudMap.get(hk) : 50;
                const hProb = hourProbMap.has(hk) ? hourProbMap.get(hk) : null;
                const ratesMmH = m15Models.map(m => Math.max(0, safeNumber(m15[`precipitation_${m}`]?.[i], 0)) * 4);
                const codes = m15Models.map(m => safeNumber(m15[`weather_code_${m}`]?.[i] ?? m15[`weathercode_${m}`]?.[i], null));
                const fogCount = codes.filter(c => c === 45 || c === 48).length;

                const cons = computeConsensusPrecipAndCode({
                    ratesMmH,
                    probs: hProb !== null ? [hProb] : [],
                    codes,
                    cloud: hCloud,
                    hasFogCount: fogCount
                });
                mPrecip[i] = Number((cons.rateMmH / 4).toFixed(2));
                mCode[i] = cons.code;
            }
            m15.precipitation = mPrecip;
            m15.weather_code = mCode;
        }

        // daily sunrise/sunset নর্মালাইজ
        if (data.daily && (!Array.isArray(data.daily.sunrise) || !Array.isArray(data.daily.sunset))) {
            const srKey = Object.keys(data.daily).find(k => k.startsWith('sunrise_'));
            const ssKey = Object.keys(data.daily).find(k => k.startsWith('sunset_'));
            if (srKey) data.daily.sunrise = data.daily[srKey];
            if (ssKey) data.daily.sunset = data.daily[ssKey];
        }

        // current স্ন্যাপশটকে কনসেনসাস ডেটার সাথে সিঙ্ক করা (যাতে ১টি মডেলের ভুয়া ঝড় বা কোল্ড-পুল না আসে)
        if (data.current && typeof data.current.time === 'string') {
            const c = data.current;
            const curMs = safeParseDhakaISO(c.time);
            const hIdx = findCurrentHourIndex(h, isNaN(curMs) ? Date.now() : curMs);
            if (hIdx >= 0) {
                const nextIdx = Math.min(len - 1, hIdx + 1);
                const curParts = !isNaN(curMs) ? safeGetDhakaParts(curMs) : { minute: 0 };
                const frac = Math.min(1, Math.max(0, (curParts.minute || 0) / 60));
                const lerp = (arr) => {
                    const a = safeNumber(arr?.[hIdx], null);
                    const b = safeNumber(arr?.[nextIdx], a);
                    return (a !== null && b !== null) ? (a + (b - a) * frac) : a;
                };

                const consTemp = lerp(h.temperature_2m);
                const consApp = lerp(h.apparent_temperature);
                const consHum = lerp(h.relative_humidity_2m);
                const consDew = lerp(h.dew_point_2m);
                const consCloud = lerp(h.cloud_cover);
                const consWind = lerp(h.wind_speed_10m);
                const consGust = lerp(h.wind_gusts_10m);

                if (consTemp !== null) c.temperature_2m = Number(consTemp.toFixed(1));
                if (consApp !== null) c.apparent_temperature = Number(consApp.toFixed(1));
                if (consHum !== null) c.relative_humidity_2m = Math.round(consHum);
                if (consDew !== null) c.dew_point_2m = Number(consDew.toFixed(1));
                if (consCloud !== null) c.cloud_cover = Math.round(consCloud);
                if (consWind !== null) c.wind_speed_10m = Number(consWind.toFixed(1));
                if (consGust !== null) c.wind_gusts_10m = Number(consGust.toFixed(1));
                if (h.is_day && h.is_day[hIdx] !== undefined && h.is_day[hIdx] !== null) {
                    c.is_day = h.is_day[hIdx];
                }

                let m15Idx = -1;
                if (data.minutely_15 && Array.isArray(data.minutely_15.time)) {
                    m15Idx = data.minutely_15.time.indexOf(c.time);
                    if (m15Idx < 0 && !isNaN(curMs)) {
                        for (let mi = 0; mi < data.minutely_15.time.length; mi++) {
                            const tMs = safeParseDhakaISO(data.minutely_15.time[mi]);
                            if (!isNaN(tMs) && tMs <= curMs) m15Idx = mi;
                            else if (tMs > curMs) break;
                        }
                    }
                }

                if (m15Idx >= 0) {
                    c.interval = 900;
                    c.precipitation = safeNumber(data.minutely_15.precipitation?.[m15Idx], 0);
                    c.weather_code = safeNumber(data.minutely_15.weather_code?.[m15Idx], h.weather_code[hIdx]);
                } else {
                    const intervalSec = safeNumber(c.interval, 900) || 900;
                    c.precipitation = Number((safeNumber(h.precipitation?.[hIdx], 0) * (intervalSec / 3600)).toFixed(2));
                    c.weather_code = safeNumber(h.weather_code?.[hIdx], 0);
                }
            }
        }
        data._consensusNormalized = true;
    }

    if (data.current) {
        const c = data.current;
        if (c.weather_code === undefined && c.weathercode !== undefined) c.weather_code = c.weathercode;
        if (c.wind_speed_10m === undefined && c.windspeed_10m !== undefined) c.wind_speed_10m = c.windspeed_10m;
        if (c.cloud_cover === undefined && c.cloudcover !== undefined) c.cloud_cover = c.cloudcover;
    }

    if (data.hourly) {
        const h = data.hourly;
        if (!h.weather_code && h.weathercode) h.weather_code = h.weathercode;
        if (!h.wind_speed_10m && h.windspeed_10m) h.wind_speed_10m = h.windspeed_10m;
        if (!h.cloud_cover && h.cloudcover) h.cloud_cover = h.cloudcover;
    }

    if (data.minutely_15) {
        const m = data.minutely_15;
        if (!m.weather_code && m.weathercode) m.weather_code = m.weathercode;
    }

    return data;
}

// বর্তমান সময়ের সঠিক ফ্লোর-আওয়ার ইনডেক্স (কখনোই :৩১ মিনিটে পরের ঘণ্টায় জাম্প করে না!)
function findCurrentHourIndex(hourly, nowInput) {
    if (!hourly || !Array.isArray(hourly.time) || hourly.time.length === 0) return -1;
    const nowMs = nowInput instanceof Date ? nowInput.getTime() : (typeof nowInput === 'number' ? nowInput : Date.now());

    const firstMs = safeParseDhakaISO(hourly.time[0]);
    const lastMs = safeParseDhakaISO(hourly.time[hourly.time.length - 1]);
    if (isNaN(firstMs) || isNaN(lastMs)) return 0;

    // ক্যাশ যদি ২ ঘণ্টার বেশি পুরনো হয়ে যায় (সব টাইমস্ট্যাম্প অতীত)
    if (nowMs > lastMs + 2 * 3600000) return -1;
    if (nowMs < firstMs) return 0;

    let idx = 0;
    for (let i = 0; i < hourly.time.length; i++) {
        const tMs = safeParseDhakaISO(hourly.time[i]);
        if (tMs <= nowMs) {
            idx = i;
        } else {
            break;
        }
    }
    return idx;
}

function isNightAtHour(hourly, idx, dhakaHour) {
    if (hourly && Array.isArray(hourly.is_day) && hourly.is_day[idx] !== undefined && hourly.is_day[idx] !== null) {
        return hourly.is_day[idx] === 0;
    }
    return dhakaHour < 6 || dhakaHour >= 18;
}

// জ্যোতির্বৈজ্ঞানিক সূর্যোদয়/সূর্যাস্ত ভিত্তিক ভোর-সকাল, উচ্চ-রোদ ও বিকেল নির্ণয় (৩৬৫ দিন ও ৬৪ জেলার জন্য নিখুঁত)
function getSolarContext(data, tMs, isNight, fallbackHour) {
    if (isNight) {
        return { isEarlyMorning: false, isLateAfternoon: false, isHighSun: false };
    }
    const parts = safeGetDhakaParts(tMs);
    const daily = data && data.daily;
    if (daily && Array.isArray(daily.sunrise) && Array.isArray(daily.sunset)) {
        let dayIdx = Array.isArray(daily.time) ? daily.time.indexOf(parts.dateKey) : -1;
        if (dayIdx < 0) {
            dayIdx = daily.sunrise.findIndex(s => typeof s === 'string' && s.startsWith(parts.dateKey));
        }
        if (dayIdx >= 0) {
            const srMs = safeParseDhakaISO(daily.sunrise[dayIdx]);
            const ssMs = safeParseDhakaISO(daily.sunset[dayIdx]);
            if (!isNaN(srMs) && !isNaN(ssMs)) {
                const minsSinceSunrise = (tMs - srMs) / 60000;
                const minsUntilSunset = (ssMs - tMs) / 60000;
                const isEarlyMorning = minsSinceSunrise >= -15 && minsSinceSunrise < 75;
                const isLateAfternoon = minsUntilSunset >= -15 && minsUntilSunset < 65;
                return {
                    isEarlyMorning,
                    isLateAfternoon,
                    isHighSun: !isEarlyMorning && !isLateAfternoon
                };
            }
        }
    }
    const h = fallbackHour !== null && fallbackHour !== undefined ? fallbackHour : parts.hour;
    const isEarlyMorning = h < 8;
    const isLateAfternoon = h >= 16;
    return { isEarlyMorning, isLateAfternoon, isHighSun: !isEarlyMorning && !isLateAfternoon };
}

/**
 * সার্বজনীন কেন্দ্রীয় আবহাওয়া শ্রেণিবিন্যাস (WMO 0-99 + মি.মি./ঘণ্টা + দমকা বাতাস + METAR কুয়াশা + সূর্যোদয়/সূর্যাস্ত)
 * বাংলাদেশের ৬ ঋতু ও ৫ বিপদের (বজ্রঝড়, ঘূর্ণিঝড়/কালবৈশাখী, ভারী বৃষ্টি, তাপপ্রবাহ, শৈত্যপ্রবাহ/ঘন কুয়াশা) একক ইঞ্জিন।
 */
function classifyWeather({
    code = 0,
    precipMmH = 0,
    prob = undefined,
    cloud = 50,
    isNight = false,
    temp = null,
    dewPoint = null,
    humidity = null,
    visibility = null,
    windSpeed = null,
    windGust = null,
    hour = null,
    solar = null
}) {
    const cCode = safeNumber(code, 0);
    const rate = Math.max(0, safeNumber(precipMmH, 0));
    const cProbRaw = safeNumber(prob, null);
    const cProb = cProbRaw === null ? null : Math.round(cProbRaw);
    const cCloud = Math.min(100, Math.max(0, safeNumber(cloud, 50)));
    const cTemp = safeNumber(temp, null);
    const cDew = safeNumber(dewPoint, null);
    const cHum = safeNumber(humidity, null);
    const cVis = safeNumber(visibility, null);
    const cWind = safeNumber(windSpeed, 0);
    const cGust = safeNumber(windGust, 0);
    const cHour = safeNumber(hour, null);
    const dewSpread = (cTemp !== null && cDew !== null) ? (cTemp - cDew) : null;

    const isEarlyMorning = solar ? solar.isEarlyMorning : (!isNight && cHour !== null && cHour < 8);
    const isLateAfternoon = solar ? solar.isLateAfternoon : (!isNight && cHour !== null && cHour >= 16);
    const isHighSun = solar ? solar.isHighSun : (!isNight && !isEarlyMorning && !isLateAfternoon);

    // ১. বজ্রঝড় ও শিলাবৃষ্টি (WMO 96, 99)
    if (cCode === 96 || cCode === 99) {
        return {
            tier: 'thunderstorm_hail',
            severity: 5,
            isRaining: true,
            fogLevel: 0,
            desc: 'বজ্রঝড় ও শিলাবৃষ্টি',
            shortDesc: 'বজ্র ও শিলাবৃষ্টি',
            alertLabel: 'বজ্রসহ শিলাবৃষ্টি',
            icon: '<i class="fa-solid fa-cloud-bolt" style="color: #f59e0b;"></i>',
            emoji: '⛈️',
            color: '#ef4444'
        };
    }

    // ২. বজ্রসহ ঝড়বৃষ্টি (WMO 95)
    if (cCode >= 95) {
        return {
            tier: 'thunderstorm',
            severity: 5,
            isRaining: true,
            fogLevel: 0,
            desc: 'বজ্রসহ ঝড়বৃষ্টি',
            shortDesc: 'বজ্রসহ বৃষ্টি',
            alertLabel: 'বজ্রসহ ঝড়বৃষ্টি',
            icon: '<i class="fa-solid fa-cloud-bolt" style="color: #f59e0b;"></i>',
            emoji: '⛈️',
            color: '#ef4444'
        };
    }

    // ২.৫ ঘূর্ণিঝড় / তীব্র কালবৈশাখী ঝড়ো হাওয়া (বৃষ্টি কম থাকলেও জীবনরক্ষাকারী সতর্কতা!)
    if (cWind >= 60 || cGust >= 80) {
        return {
            tier: 'severe_gale',
            severity: 5,
            isRaining: rate >= 0.4,
            fogLevel: 0,
            desc: rate >= 1.5 ? 'ঘূর্ণিঝড় ও ভারী বৃষ্টি' : 'তীব্র ঝড়ো হাওয়া / ঘূর্ণিঝড়',
            shortDesc: 'তীব্র ঝড়ো হাওয়া',
            alertLabel: 'তীব্র ঝড়ো হাওয়া',
            icon: '<i class="fa-solid fa-wind" style="color: #ef4444;"></i>',
            emoji: '🌪️',
            color: '#ef4444'
        };
    }

    // ৩. অতি ভারী বৃষ্টিপাত (>= ১০.০ মি.মি./ঘণ্টা)
    if (rate >= 10.0) {
        return {
            tier: 'very_heavy_rain',
            severity: 4,
            isRaining: true,
            fogLevel: 0,
            desc: 'অতি ভারী বৃষ্টিপাত',
            shortDesc: 'অতি ভারী বৃষ্টি',
            alertLabel: 'অতি ভারী বৃষ্টি',
            icon: '<i class="fa-solid fa-cloud-showers-heavy" style="color: #ef4444;"></i>',
            emoji: '🌧️',
            color: '#ef4444'
        };
    }

    // ৪. ভারী বৃষ্টিপাত বা প্রবল দমকা বাতাস (WMO 65, 67, 82 বা >= ৫.০ মি.মি./ঘণ্টা বা ঝড়ো হাওয়া ৪৫+/৬২+)
    if (cCode === 65 || cCode === 67 || cCode === 82 || rate >= 5.0) {
        return {
            tier: 'heavy_rain',
            severity: 4,
            isRaining: true,
            fogLevel: 0,
            desc: 'ভারী বৃষ্টিপাত',
            shortDesc: 'ভারী বৃষ্টি',
            alertLabel: 'ভারী বৃষ্টি',
            icon: '<i class="fa-solid fa-cloud-showers-heavy" style="color: #3b82f6;"></i>',
            emoji: '🌧️',
            color: '#f97316'
        };
    }

    if (cWind >= 45 || cGust >= 62) {
        return {
            tier: 'gale',
            severity: 4,
            isRaining: rate >= 0.4,
            fogLevel: 0,
            desc: rate >= 0.4 ? 'ঝড়ো হাওয়া ও বৃষ্টি' : 'দমকা ও ঝড়ো হাওয়া',
            shortDesc: 'ঝড়ো হাওয়া',
            alertLabel: 'দমকা ঝড়ো হাওয়া',
            icon: '<i class="fa-solid fa-wind" style="color: #f97316;"></i>',
            emoji: '💨',
            color: '#f97316'
        };
    }

    // ৪.৫ বিরল হিম-বৃষ্টি / তুষারপাত (WMO 66, 71-77, 85-86 — সব WMO 0-99 কোড সম্পূর্ণ কভার)
    if (cCode === 66 || (cCode >= 71 && cCode <= 77) || cCode === 85 || cCode === 86) {
        const isHeavySnow = cCode === 75 || cCode === 86;
        return {
            tier: 'sleet_snow',
            severity: isHeavySnow ? 4 : 3,
            isRaining: true,
            fogLevel: 0,
            desc: cCode === 66 ? 'হিম-বৃষ্টি ও শিলা' : (isHeavySnow ? 'ভারী তুষারপাত' : 'হালকা তুষার / হিম-ঝাপটা'),
            shortDesc: cCode === 66 ? 'হিম-বৃষ্টি' : 'তুষারপাত',
            alertLabel: cCode === 66 ? 'হিম-বৃষ্টি' : 'তুষারপাত',
            icon: '<i class="fa-solid fa-snowflake" style="color: #38bdf8;"></i>',
            emoji: '🌨️',
            color: '#38bdf8'
        };
    }

    // ৫. মাঝারি বৃষ্টিপাত (WMO 63, 81 বা >= ১.৫ মি.মি./ঘণ্টা)
    if (cCode === 63 || cCode === 81 || rate >= 1.5) {
        return {
            tier: 'moderate_rain',
            severity: 3,
            isRaining: true,
            fogLevel: 0,
            desc: (cCloud < 55 && isHighSun) ? 'রোদ ও মাঝারি বৃষ্টি' : 'মাঝারি বৃষ্টিপাত',
            shortDesc: 'মাঝারি বৃষ্টি',
            alertLabel: 'মাঝারি বৃষ্টি',
            icon: '<i class="fa-solid fa-cloud-rain" style="color: #60a5fa;"></i>',
            emoji: '🌧️',
            color: '#f59e0b'
        };
    }

    // ৬. হালকা বৃষ্টি (WMO 61, 80 বা >= ০.৪ মি.মি./ঘণ্টা)
    if (cCode === 61 || cCode === 80 || rate >= 0.4) {
        return {
            tier: 'light_rain',
            severity: 2,
            isRaining: true,
            fogLevel: 0,
            desc: (cCloud < 55 && isHighSun) ? 'রোদ ও হালকা বৃষ্টি' : 'হালকা বৃষ্টি',
            shortDesc: 'হালকা বৃষ্টি',
            alertLabel: 'হালকা বৃষ্টি',
            icon: '<i class="fa-solid fa-cloud-rain" style="color: #38bdf8;"></i>',
            emoji: '🌦️',
            color: '#38bdf8'
        };
    }

    // ৭. গুঁড়ি গুঁড়ি বৃষ্টি (সম্ভাবনা >= ২০% বা নিশ্চিত হার >= ০.৫ মি.মি./ঘণ্টা না হলে ০%–১৮% সম্ভাবনায় মিথ্যা বৃষ্টি দেখানো হবে না)
    const drizzleAllowed = (cProb === null || cProb >= 20 || rate >= 0.5);
    if (drizzleAllowed && ((cCode >= 51 && cCode <= 57) || rate >= 0.3 || rate >= 0.1)) {
        return {
            tier: 'drizzle',
            severity: 1,
            isRaining: true,
            fogLevel: 0,
            desc: (cCloud < 55 && isHighSun) ? 'রোদ ও গুঁড়ি গুঁড়ি বৃষ্টি' : 'গুঁড়ি গুঁড়ি বৃষ্টি',
            shortDesc: 'গুঁড়ি বৃষ্টি',
            alertLabel: 'গুঁড়ি গুঁড়ি বৃষ্টি',
            icon: '<i class="fa-solid fa-cloud-rain" style="color: #38bdf8;"></i>',
            emoji: '🌦️',
            color: '#38bdf8'
        };
    }

    // ৮. ঘন কুয়াশা ও শীত/হেমন্তের ভোরের কুয়াশা-ধোঁয়াশা (METAR visibility + dew-point + তাপমাত্রা গার্ড)
    // গ্রীষ্ম/বর্ষার ২৬–৩৮°C আর্দ্রতা বা ধূলিঝড়ে কখনোই মিথ্যা "কুয়াশা" ট্রিগার হবে না!
    if (cCode === 48 || (cVis !== null && cVis < 1000 && (cHum === null || cHum >= 88) && (cTemp === null || cTemp <= 24))) {
        return {
            tier: 'fog',
            severity: 0,
            isRaining: false,
            fogLevel: 2,
            desc: 'ঘন কুয়াশা',
            shortDesc: 'ঘন কুয়াশা',
            alertLabel: 'ঘন কুয়াশা',
            icon: '<i class="fa-solid fa-smog" style="color: #94a3b8;"></i>',
            emoji: '🌫️',
            color: '#94a3b8'
        };
    }

    if (cCode === 45 || (cVis !== null && cVis < 2500 && cHum !== null && cHum >= 90 && cTemp !== null && cTemp <= 23 && (dewSpread === null || dewSpread <= 1.8))) {
        return {
            tier: 'fog',
            severity: 0,
            isRaining: false,
            fogLevel: 2,
            desc: (!isNight && cHour !== null && cHour < 9) ? 'কুয়াশাচ্ছন্ন সকাল' : (isNight ? 'কুয়াশাচ্ছন্ন রাত' : 'কুয়াশাচ্ছন্ন'),
            shortDesc: 'কুয়াশা',
            alertLabel: 'কুয়াশা',
            icon: '<i class="fa-solid fa-smog" style="color: #94a3b8;"></i>',
            emoji: '🌫️',
            color: '#94a3b8'
        };
    }

    // বাংলাদেশের শীত/হেমন্ত/বসন্তের ভোর/সকাল/রাতে কুয়াশা-ধোঁয়াশা (strict temp <= 23°C গার্ড — গ্রীষ্ম ও বর্ষায় ১০০% নিষ্ক্রিয়)
    const isCoolEnoughForMist = cTemp !== null && cTemp <= 23;
    const isRadiationMist = isCoolEnoughForMist && cVis !== null && cVis < 6000 && cHum !== null && cHum >= 90 && (dewSpread === null || dewSpread <= 1.8) && (cHour === null || cHour < 10 || cHour >= 21);
    const isWinterDawnHaze = cTemp !== null && cTemp <= 22 && cVis !== null && cVis < 6000 && cHum !== null && cHum >= 82 && cHour !== null && (cHour < 9 || cHour >= 22);
    if (isRadiationMist || isWinterDawnHaze) {
        const mistDesc = isNight
            ? ((cHour !== null && cHour >= 4 && cHour < 7) ? 'হালকা কুয়াশাচ্ছন্ন ভোর' : 'হালকা কুয়াশাচ্ছন্ন রাত')
            : ((cHour !== null && cHour < 9) ? 'হালকা কুয়াশাচ্ছন্ন সকাল' : 'হালকা কুয়াশাচ্ছন্ন');
        return {
            tier: 'mist',
            severity: 0,
            isRaining: false,
            fogLevel: 1,
            desc: mistDesc,
            shortDesc: 'হালকা কুয়াশা',
            alertLabel: 'হালকা কুয়াশা',
            icon: '<i class="fa-solid fa-smog" style="color: #cbd5e1;"></i>',
            emoji: '🌫️',
            color: '#cbd5e1'
        };
    }

    // ৯. ঘন মেঘলা / মেঘাচ্ছন্ন (WMO 3, অথবা WMO >= 2 হলে মেঘ >= ৭৫% — WMO 0/1 পাতলা হাই-সিরাস মেঘ কখনোই "মেঘাচ্ছন্ন" নয়!)
    if (cCode === 3 || (cCode >= 2 && cCloud >= 75)) {
        return {
            tier: 'overcast',
            severity: 0,
            isRaining: false,
            fogLevel: 0,
            desc: isNight ? 'মেঘাচ্ছন্ন রাত' : 'মেঘাচ্ছন্ন আকাশ',
            shortDesc: 'মেঘাচ্ছন্ন',
            alertLabel: 'মেঘাচ্ছন্ন',
            icon: isNight
                ? '<i class="fa-solid fa-cloud-moon" style="color: #94a3b8;"></i>'
                : '<i class="fa-solid fa-cloud" style="color: #94a3b8;"></i>',
            emoji: '☁️',
            color: '#94a3b8'
        };
    }

    // ১০. আংশিক মেঘলা (WMO 2, অথবা WMO 1-এ ঘন মেঘ >= ৬৫% — WMO 0 স্বচ্ছ আকাশ কখনোই আংশিক মেঘলা নয়)
    if (cCode === 2 || (cCode === 1 && cCloud >= 65)) {
        return {
            tier: 'partly_cloudy',
            severity: 0,
            isRaining: false,
            fogLevel: 0,
            desc: isNight ? 'আংশিক মেঘলা রাত' : 'আংশিক মেঘলা',
            shortDesc: 'আংশিক মেঘলা',
            alertLabel: 'আংশিক মেঘলা',
            icon: isNight
                ? '<i class="fa-solid fa-cloud-moon" style="color: #cbd5e1;"></i>'
                : '<i class="fa-solid fa-cloud-sun" style="color: #60a5fa;"></i>',
            emoji: isNight ? '☁️' : '⛅',
            color: '#60a5fa'
        };
    }

    // ১১. প্রায় পরিষ্কার / হালকা মেঘ (WMO 1, অথবা WMO 0-এ হালকা উঁচু মেঘ >= ৪৫%)
    if (cCode === 1 || cCloud >= 45) {
        const mostlyClearDesc = isNight
            ? 'প্রায় পরিষ্কার রাত'
            : (isHighSun ? 'রোদ ও হালকা মেঘ' : 'প্রায় পরিষ্কার আকাশ');
        return {
            tier: 'mostly_clear',
            severity: 0,
            isRaining: false,
            fogLevel: 0,
            desc: mostlyClearDesc,
            shortDesc: isNight ? 'পরিষ্কার রাত' : 'হালকা মেঘ',
            alertLabel: 'হালকা মেঘ',
            icon: isNight
                ? '<i class="fa-solid fa-cloud-moon" style="color: #e2e8f0;"></i>'
                : '<i class="fa-solid fa-cloud-sun" style="color: #fbbf24;"></i>',
            emoji: isNight ? '🌙' : '🌤️',
            color: '#fbbf24'
        };
    }

    // ১২. পরিষ্কার আকাশ — সূর্যোদয়/সূর্যাস্ত-সাপেক্ষ প্রাকৃতিক বাংলা বিবরণ
    let clearDesc = 'পরিষ্কার ও রৌদ্রোজ্জ্বল';
    if (isNight) {
        clearDesc = 'পরিষ্কার রাত';
    } else if (isEarlyMorning) {
        clearDesc = 'পরিষ্কার সকাল';
    } else if (isLateAfternoon) {
        clearDesc = 'পরিষ্কার বিকেল';
    }

    return {
        tier: 'clear',
        severity: 0,
        isRaining: false,
        fogLevel: 0,
        desc: clearDesc,
        shortDesc: isNight ? 'পরিষ্কার রাত' : 'পরিষ্কার',
        alertLabel: 'পরিষ্কার',
        icon: isNight
            ? '<i class="fa-solid fa-moon" style="color: #f3f4f6;"></i>'
            : '<i class="fa-solid fa-sun" style="color: #f59e0b;"></i>',
        emoji: isNight ? '🌙' : '☀️',
        color: '#10b981'
    };
}

// বর্তমান সময়ের সঠিক স্ন্যাপশট (safeNum + wind_gusts_10m + জ্যোতির্বৈজ্ঞানিক সূর্য-সাপেক্ষ সময়কাল)
function getCurrentWeatherSnapshot(data, nowMs = Date.now()) {
    const current = data.current || {};
    const hourly = data.hourly || {};
    const startIdx = Math.max(0, findCurrentHourIndex(hourly, nowMs));
    const nowParts = safeGetDhakaParts(nowMs);

    const isNight = (current.is_day !== undefined && current.is_day !== null)
        ? current.is_day === 0
        : isNightAtHour(hourly, startIdx, nowParts.hour);

    const intervalSec = safeNumber(current.interval, 900) || 900;
    const rawCurrentPrecip = Math.max(0, safeNumber(current.precipitation, 0));
    const currentRateMmH = rawCurrentPrecip * (3600 / intervalSec);

    const hPrecip = Math.max(0, safeNumber(hourly.precipitation?.[startIdx], 0));
    const hProb = Math.round(safeNumber(hourly.precipitation_probability?.[startIdx], 0));
    const hCode = safeNumber(hourly.weather_code?.[startIdx], 0);

    let effectiveCode = safeNumber(current.weather_code, 0);
    let effectiveRateMmH = currentRateMmH;

    if (effectiveRateMmH < 0.1 && hCode >= 51 && hPrecip >= 0.2 && hProb >= 65) {
        effectiveRateMmH = hPrecip;
        if (effectiveCode < hCode) effectiveCode = hCode;
    } else if (effectiveRateMmH >= 0.1 && hPrecip > 0) {
        effectiveRateMmH = Math.max(currentRateMmH, hPrecip);
    }

    const cloud = safeNumber(current.cloud_cover, safeNumber(hourly.cloud_cover?.[startIdx], 50));
    const tempVal = safeNumber(current.temperature_2m, safeNumber(hourly.temperature_2m?.[startIdx], null));
    const feelsVal = safeNumber(current.apparent_temperature, safeNumber(hourly.apparent_temperature?.[startIdx], tempVal));
    const humidityVal = safeNumber(current.relative_humidity_2m, safeNumber(hourly.relative_humidity_2m?.[startIdx], null));
    const dewPointVal = safeNumber(current.dew_point_2m, safeNumber(hourly.dew_point_2m?.[startIdx], null));
    const visibilityVal = safeNumber(hourly.visibility?.[startIdx], null);
    const windSpeedVal = safeNumber(current.wind_speed_10m, safeNumber(hourly.wind_speed_10m?.[startIdx], 0));
    const windGustVal = safeNumber(current.wind_gusts_10m, safeNumber(hourly.wind_gusts_10m?.[startIdx], 0));
    const solar = getSolarContext(data, nowMs, isNight, nowParts.hour);

    const info = classifyWeather({
        code: effectiveCode,
        precipMmH: effectiveRateMmH,
        prob: hProb,
        cloud,
        isNight,
        temp: tempVal,
        dewPoint: dewPointVal,
        humidity: humidityVal,
        visibility: visibilityVal,
        windSpeed: windSpeedVal,
        windGust: windGustVal,
        hour: nowParts.hour,
        solar
    });

    return {
        startIdx,
        isNight,
        code: effectiveCode,
        precipRateMmH: effectiveRateMmH,
        hourlyPrecip: hPrecip,
        hourlyProb: hProb,
        cloud,
        temp: tempVal,
        feelsLike: feelsVal,
        humidity: humidityVal,
        dewPoint: dewPointVal,
        visibility: visibilityVal,
        windSpeed: windSpeedVal,
        windGust: windGustVal,
        solar,
        info
    };
}

// এলার্টের যোগ্য বৃষ্টি বা ঝড় কিনা (app.js, sw.js ও Android Java — তিন জায়গায় ১:১ সামঞ্জস্য)
function isAlertWorthyRain(step) {
    if (!step) return false;
    const prob = safeNumber(step.prob, 0);
    return (step.code >= 95 && (prob >= 30 || step.precipMmH >= 0.5)) ||
        (step.precipMmH >= 0.8 && prob >= 45) ||
        (step.precipMmH >= 1.5 && prob >= 30) ||
        step.precipMmH >= 2.5;
}

function isAlertWorthyWind(step) {
    if (!step) return false;
    return (safeNumber(step.windSpeed, 0) >= 45) || (safeNumber(step.windGust, 0) >= 62);
}

// আগামী N মিনিটের স্লট (minutely_15 + hourly বজ্রঝড়/বৃষ্টি/বাতাস নিরাপদ মার্জ — কখনোই hourly বজ্রঝড় ড্রপ করে না!)
function getUpcomingRainSteps(data, nowMs = Date.now(), maxMinutesAhead = 240) {
    const steps = [];
    const hourly = data && data.hourly;
    if (!hourly || !Array.isArray(hourly.time)) return steps;

    // ঘণ্টা অনুযায়ী সম্পূর্ণ মেটাডেটা ম্যাপ (yyyy-MM-ddTHH)
    const hourMetaMap = new Map();
    for (let i = 0; i < hourly.time.length; i++) {
        const key = String(hourly.time[i]).slice(0, 13);
        hourMetaMap.set(key, {
            prob: Math.round(safeNumber(hourly.precipitation_probability?.[i], 0)),
            precip: Math.max(0, safeNumber(hourly.precipitation?.[i], 0)),
            code: safeNumber(hourly.weather_code?.[i], 0),
            windSpeed: safeNumber(hourly.wind_speed_10m?.[i], 0),
            windGust: safeNumber(hourly.wind_gusts_10m?.[i], 0),
            temp: safeNumber(hourly.temperature_2m?.[i], null),
            feelsLike: safeNumber(hourly.apparent_temperature?.[i], null),
            visibility: safeNumber(hourly.visibility?.[i], null)
        });
    }

    const m15 = data.minutely_15;
    if (m15 && Array.isArray(m15.time) && m15.time.length > 0 && Array.isArray(m15.precipitation)) {
        for (let i = 0; i < m15.time.length; i++) {
            const tMs = safeParseDhakaISO(m15.time[i]);
            if (isNaN(tMs)) continue;
            const diffMin = (tMs - nowMs) / 60000;
            if (diffMin < 0) continue;
            if (diffMin > maxMinutesAhead) break;

            const hourKey = String(m15.time[i]).slice(0, 13);
            const hMeta = hourMetaMap.get(hourKey) || { prob: 0, precip: 0, code: 0, windSpeed: 0, windGust: 0 };

            const raw15 = Math.max(0, safeNumber(m15.precipitation[i], 0));
            const m15RateMmH = raw15 * 4;
            const m15Code = safeNumber(m15.weather_code?.[i], 0);

            // hourly-র বজ্রঝড় বা ভারী বৃষ্টি কখনোই minutely_15 ইন্টারপোলেশনে হারিয়ে যাবে না
            const code = Math.max(m15Code, hMeta.code >= 95 ? hMeta.code : 0);
            const precipMmH = (hMeta.code >= 95 || hMeta.precip >= 1.5)
                ? Math.max(m15RateMmH, hMeta.precip)
                : m15RateMmH;
            const prob = hMeta.prob || (precipMmH >= 0.4 ? 70 : 0);
            const parts = safeGetDhakaParts(tMs);
            const info = classifyWeather({
                code,
                precipMmH,
                prob,
                cloud: 80,
                windSpeed: hMeta.windSpeed,
                windGust: hMeta.windGust,
                isNight: parts.hour < 6 || parts.hour >= 18
            });

            steps.push({
                index: i,
                timeMs: tMs,
                dateKey: parts.dateKey,
                hour: parts.hour,
                minute: parts.minute,
                diffMin,
                precipMmH,
                prob,
                code,
                windSpeed: hMeta.windSpeed,
                windGust: hMeta.windGust,
                info,
                source: 'minutely_15'
            });
        }
        if (steps.length > 0) return steps;
    }

    // Hourly ফলব্যাক
    for (let i = 0; i < hourly.time.length; i++) {
        const tMs = safeParseDhakaISO(hourly.time[i]);
        if (isNaN(tMs)) continue;
        const diffMin = (tMs - nowMs) / 60000;
        if (diffMin < 0) continue;
        if (diffMin > maxMinutesAhead) break;

        const precipMmH = Math.max(0, safeNumber(hourly.precipitation?.[i], 0));
        const prob = Math.round(safeNumber(hourly.precipitation_probability?.[i], 0));
        const code = safeNumber(hourly.weather_code?.[i], 0);
        const windSpeed = safeNumber(hourly.wind_speed_10m?.[i], 0);
        const windGust = safeNumber(hourly.wind_gusts_10m?.[i], 0);
        const parts = safeGetDhakaParts(tMs);
        const info = classifyWeather({
            code,
            precipMmH,
            prob,
            cloud: safeNumber(hourly.cloud_cover?.[i], 80),
            windSpeed,
            windGust,
            isNight: isNightAtHour(hourly, i, parts.hour)
        });

        steps.push({
            index: i,
            timeMs: tMs,
            dateKey: parts.dateKey,
            hour: parts.hour,
            minute: 0,
            diffMin,
            precipMmH,
            prob,
            code,
            windSpeed,
            windGust,
            info,
            source: 'hourly'
        });
    }
    return steps;
}

function getRainType(precipMmH, code, windSpeed = 0, windGust = 0) {
    return classifyWeather({ code, precipMmH, windSpeed, windGust, cloud: 90, isNight: false }).alertLabel;
}

// ============ Silent Background Update Checker ============
function getReleaseIdentifier(release) {
    if (!release) return '';
    const match = (release.body || '').match(/Build #(\d+)/i) || (release.name || '').match(/Build #(\d+)/i);
    if (match) return `build_${match[1]}`;
    if (release.published_at) return `pub_${release.published_at}`;
    return release.id ? `id_${release.id}` : '';
}

async function checkForUpdates() {
    if (!isInstalledApp()) return;

    const lastCheck = parseInt(localStorage.getItem('jhori_update_last_check') || '0', 10);
    const now = Date.now();
    // প্রতি ৬ ঘণ্টায় নীরব আপডেট চেক (হটফিক্স দ্রুত পৌঁছানোর জন্য)
    if (lastCheck && (now - lastCheck) < 6 * 60 * 60 * 1000) return;

    try {
        let res = await fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert-App/releases/latest', { cache: 'no-store' });
        if (!res.ok) {
            res = await fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert/releases/latest', { cache: 'no-store' });
        }
        if (!res.ok) return;

        // সফল ফেচের পরেই কুলডাউন সেভ করা হবে
        localStorage.setItem('jhori_update_last_check', now.toString());

        const release = await res.json();
        if (!release || !Array.isArray(release.assets)) return;

        if (!isReleaseNewer(release)) return;

        const releaseKey = getReleaseIdentifier(release);
        const dismissed = localStorage.getItem('jhori_dismissed_update');
        if (releaseKey && dismissed === releaseKey) return;

        const apkAsset = release.assets.find(a => a.name && a.name.endsWith('.apk'));
        if (!apkAsset) return;

        showUpdateBanner(apkAsset.browser_download_url, releaseKey || release.name || APP_VERSION);
    } catch (e) {
        // নীরব ফেল — পরের লঞ্চে আবার চেষ্টা হবে
    }
}

function isReleaseNewer(release) {
    if (!release) return false;

    const currentBuild = parseInt(APP_BUILD_ID, 10);
    if (!isNaN(currentBuild)) {
        const match = (release.body || '').match(/Build #(\d+)/i) || (release.name || '').match(/Build #(\d+)/i);
        if (match) {
            const remoteBuild = parseInt(match[1], 10);
            if (!isNaN(remoteBuild)) return remoteBuild > currentBuild;
        }
    }

    if (APP_COMMIT_SHA && APP_COMMIT_SHA !== '__COMMIT_SHA__') {
        if ((release.body || '').includes(APP_COMMIT_SHA) || (release.name || '').includes(APP_COMMIT_SHA)) {
            return false;
        }
    }

    const apkAsset = Array.isArray(release.assets)
        ? release.assets.find(a => a && a.name && a.name.endsWith('.apk'))
        : null;
    // PATCH করা 'latest' রিলিজে published_at স্থির থাকে, কিন্তু apkAsset.updated_at প্রতি আপলোডে বদলায়!
    const releaseTimestamp = (apkAsset && apkAsset.updated_at) || release.published_at;
    const publishedAt = releaseTimestamp ? new Date(releaseTimestamp).getTime() : 0;
    const installedTime = parseInt(localStorage.getItem('jhori_installed_time') || '0', 10);
    if (installedTime === 0) {
        localStorage.setItem('jhori_installed_time', Date.now().toString());
        return false;
    }
    return publishedAt > 0 && publishedAt > (installedTime + 15 * 60 * 1000);
}

function recordUpdateDownloaded(releaseKey) {
    localStorage.setItem('jhori_installed_time', (Date.now() + 2 * 60 * 60 * 1000).toString());
    if (releaseKey) localStorage.setItem('jhori_dismissed_update', releaseKey);
}

function showUpdateBanner(downloadUrl, releaseKey) {
    const banner = document.getElementById('update-banner');
    if (!banner) return;

    const link = document.getElementById('update-download-link');
    if (link) link.href = downloadUrl;

    banner.style.display = 'flex';
    banner.dataset.version = releaseKey;
}

function dismissUpdate() {
    const banner = document.getElementById('update-banner');
    if (banner) {
        const releaseKey = banner.dataset.version;
        if (releaseKey) localStorage.setItem('jhori_dismissed_update', releaseKey);
        banner.style.display = 'none';
    }
}

function downloadUpdate() {
    const banner = document.getElementById('update-banner');
    if (banner) {
        const releaseKey = banner.dataset.version;
        recordUpdateDownloaded(releaseKey);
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

    updateSettingsLocationUI();

    const verBadge = document.getElementById('current-version-badge');
    if (verBadge) {
        if (APP_BUILD_ID && APP_BUILD_ID !== '__BUILD_ID__') {
            verBadge.textContent = `v${APP_VERSION} (Build #${APP_BUILD_ID})`;
        } else {
            verBadge.textContent = `v${APP_VERSION}`;
        }
    }

    syncAlertSettingsToModal();
    checkNotificationSupport();

    const audioToggle = document.getElementById('audio-toggle');
    if (audioToggle) audioToggle.checked = !!appState.audioEnabled;
    const audioStatusText = document.getElementById('audio-status-text');
    if (audioStatusText) audioStatusText.textContent = appState.audioEnabled ? 'চালু আছে' : 'বন্ধ আছে';

    const updateCard = document.querySelector('.update-settings-card');
    if (updateCard) {
        updateCard.style.display = isInstalledApp() ? 'block' : 'none';
    }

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
        } catch (e) {}
    }

    if (!appState.location) {
        if (locText) locText.textContent = 'কোনো এলাকা বাছা হয়নি';
        if (locCoords) locCoords.textContent = 'দয়া করে সেটআপ স্ক্রিন থেকে এলাকা বাছুন';
        return;
    }

    const loc = appState.location;
    const parts = [];
    if (loc.area) parts.push(loc.area);
    if (loc.upazila && !parts.includes(loc.upazila)) parts.push(loc.upazila);
    if (loc.district && loc.district !== loc.upazila && !parts.includes(loc.district)) parts.push(loc.district);
    if (loc.division && !parts.includes(loc.division)) parts.push(loc.division);

    const mainName = parts.length > 0 ? parts.join(', ') : (loc.name || 'চিহ্নিত এলাকা');

    if (locText) locText.textContent = mainName;
    if (locCoords && typeof loc.lat === 'number' && typeof loc.lon === 'number') {
        locCoords.textContent = `অক্ষাংশ: ${toBanglaNumber(loc.lat.toFixed(3))}° • দ্রাঘিমাংশ: ${toBanglaNumber(loc.lon.toFixed(3))}°`;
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
        } catch (e) {}
    }
    if (!appState.location) return;

    const newArea = areaInput.value.trim();
    appState.location.area = newArea;
    appState.location.customArea = newArea;

    localStorage.setItem('jhori_location', JSON.stringify(appState.location));
    syncLocationToSW();

    updateHeaderLocation();
    updateSettingsLocationUI();

    // এলাকার নাম পরিবর্তনের সাথে সাথে ফোরকাস্ট কার্ড ও অডিও স্ক্রিপ্ট রি-সিঙ্ক
    if (appState.weatherData && appState.weatherData.hourly) {
        generateForecastSummary(appState.weatherData);
    }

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
    appState.alertSettings[key] = !!isChecked;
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
        let res = await fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert-App/releases/latest', { cache: 'no-store' });
        if (!res.ok) {
            res = await fetch('https://api.github.com/repos/JahidGittu/Jhori-Alert/releases/latest', { cache: 'no-store' });
        }
        if (!res.ok) throw new Error('Release fetch error: ' + res.status);
        const release = await res.json();

        if (btnIcon) btnIcon.className = 'fa-solid fa-arrows-rotate';
        if (btn) btn.disabled = false;

        const apkAsset = release.assets && release.assets.find(a => a.name && a.name.endsWith('.apk'));
        const downloadUrl = apkAsset
            ? apkAsset.browser_download_url
            : 'https://github.com/JahidGittu/Jhori-Alert-App/releases/latest';
        const sizeMB = apkAsset ? (apkAsset.size / (1024 * 1024)).toFixed(1) : '4.8';
        const isNewer = isReleaseNewer(release);
        const safeReleaseName = safeEscapeHtml(release.name || release.tag_name || `v${APP_VERSION}`);
        const releaseKey = safeEscapeHtml(getReleaseIdentifier(release));

        if (isNewer && apkAsset) {
            feedback.className = 'update-feedback-box available';
            feedback.innerHTML = `
                <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
                    <i class="fa-solid fa-circle-arrow-down" style="color: #38bdf8; font-size: 18px;"></i>
                    <span><strong>নতুন আপডেট উপলব্ধ!</strong></span>
                </div>
                <div style="font-size: 12px; color: #cbd5e1; margin-bottom: 8px;">
                    ${safeReleaseName}
                </div>
                <a href="${safeEscapeHtml(downloadUrl)}" class="btn-download-new-version" target="_blank" rel="noopener noreferrer" onclick="recordUpdateDownloaded('${releaseKey}')">
                    <i class="fa-solid fa-cloud-arrow-down"></i> নতুন APK ডাউনলোড করুন (${toBanglaNumber(sizeMB)} MB)
                </a>
            `;
        } else {
            feedback.className = 'update-feedback-box up-to-date';
            feedback.innerHTML = `
                <div style="display:flex; align-items:center; gap:8px; color: #10b981; padding: 4px 0;">
                    <i class="fa-solid fa-circle-check" style="font-size: 20px;"></i>
                    <div style="text-align: left;">
                        <strong style="color: #10b981; font-size: 14px;">আপনার অ্যাপটি সম্পূর্ণ আপ-টু-ডেট আছে!</strong>
                        <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">সর্বশেষ রিলিজ: ${safeReleaseName}</div>
                    </div>
                </div>
            `;
        }
    } catch (err) {
        if (btnIcon) btnIcon.className = 'fa-solid fa-arrows-rotate';
        if (btn) btn.disabled = false;

        // সৎ এরর মেসেজ — অফলাইন বা API ব্যর্থ হলে মিথ্যা "আপ-টু-ডেট" দেখানো হবে না
        feedback.className = 'update-feedback-box error';
        feedback.innerHTML = `
            <div style="display:flex; align-items:center; gap:8px; color: #f87171; padding: 4px 0;">
                <i class="fa-solid fa-circle-exclamation" style="font-size: 20px;"></i>
                <div style="text-align: left;">
                    <strong style="color: #fca5a5; font-size: 14px;">আপডেট যাচাই করা যায়নি</strong>
                    <div style="font-size: 11px; color: #cbd5e1; margin-top: 2px;">ইন্টারনেট সংযোগ যাচাই করে কিছুক্ষণ পর আবার চেষ্টা করুন।</div>
                </div>
            </div>
        `;
    }
}

// ============ Screen Management ============
function showScreen(screenId) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    const targetScreen = document.getElementById(screenId);
    if (targetScreen) targetScreen.classList.add('active');
}

// ============ Initialization ============
document.addEventListener('DOMContentLoaded', () => {
    const divSelect = document.getElementById('division-select');
    if (divSelect && typeof BD_DIVISIONS !== 'undefined') {
        Object.keys(BD_DIVISIONS).forEach(div => {
            const opt = document.createElement('option');
            opt.value = div;
            opt.textContent = div;
            divSelect.appendChild(opt);
        });
    }

    if (!localStorage.getItem('jhori_installed_time')) {
        localStorage.setItem('jhori_installed_time', Date.now().toString());
    }
    loadAlertSettings();
    checkNotificationSupport();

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
    setTimeout(() => showScreen('setup-screen'), 1500);
}

function isCacheValidForLocation(cachedObj, loc) {
    if (!cachedObj || !cachedObj.data || !cachedObj.data.current || !cachedObj.data.hourly) return false;
    // স্কিমা আপগ্রেডের পর পুরনো ভার্সনের ক্যাশ বাদ দেওয়া (যাতে wind_gusts/visibility মিসিং না থাকে)
    if (cachedObj.version && cachedObj.version !== APP_VERSION) return false;
    const age = Date.now() - (safeNumber(cachedObj.timestamp, 0));
    if (age < 0 || age > CACHE_MAX_AGE_MS) return false;
    if (loc && typeof cachedObj.lat === 'number' && typeof cachedObj.lon === 'number') {
        if (Math.abs(cachedObj.lat - loc.lat) > 0.05 || Math.abs(cachedObj.lon - loc.lon) > 0.05) {
            return false;
        }
    }
    const normalized = normalizeWeatherPayload(cachedObj.data);
    return findCurrentHourIndex(normalized.hourly, Date.now()) >= 0;
}

function startWithLocation() {
    showScreen('loading-screen');
    const locName = getLocationDisplayName();
    const elLoad = document.getElementById('loading-status');
    if (elLoad) elLoad.textContent = locName + ' এর আবহাওয়া লোড হচ্ছে...';

    // ১. কেবল তাজা (<= ৬ ঘণ্টা) ও একই লোকেশনের ক্যাশ থাকলে তাৎক্ষণিক রেন্ডার
    let hasRenderedCache = false;
    try {
        const cachedRaw = localStorage.getItem('jhori_weather_cache');
        if (cachedRaw) {
            const parsed = JSON.parse(cachedRaw);
            if (isCacheValidForLocation(parsed, appState.location)) {
                const data = normalizeWeatherPayload(parsed.data);
                appState.weatherData = data;
                updateUI(data);
                updateRainForecastTimeline(data);
                checkForRainAlert(data);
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

    if (hasRenderedCache) {
        setTimeout(showMainOnce, 350);
    }

    const fallbackTimer = setTimeout(showMainOnce, 2500);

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
    if (!loc) return;
    const parts = [];
    if (loc.area) parts.push(loc.area);
    if (loc.upazila && !parts.includes(loc.upazila)) parts.push(loc.upazila);
    if (loc.district && loc.district !== loc.upazila && !parts.includes(loc.district)) parts.push(loc.district);
    const displayName = parts.length > 0 ? parts.join(', ') : (loc.name || 'আপনার এলাকা');

    const el = document.getElementById('header-location');
    if (el) {
        el.innerHTML = '';
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-location-dot';
        icon.style.cssText = 'color: #38bdf8; font-size: 11px; margin-right: 4px;';
        el.appendChild(icon);
        el.appendChild(document.createTextNode(displayName));
    }
}

function getLocationDisplayName() {
    const loc = appState.location;
    if (!loc) return 'আপনার এলাকা';
    if (loc.area && loc.upazila && loc.area !== loc.upazila) {
        return loc.area + ', ' + loc.upazila;
    }
    if (loc.upazila && loc.district && loc.district !== loc.upazila) {
        return loc.upazila + ', ' + loc.district;
    }
    if (loc.upazila) return loc.upazila;
    if (loc.district) return loc.district;
    return loc.name || 'আপনার এলাকা';
}

// ============ Smart Hybrid Auto-Location (GPS + Bangladesh Network Fallback) ============
function findNearestBangladeshUpazila(lat, lon) {
    let minDist = Infinity;
    let nearestInfo = { name: 'আপনার অবস্থান', division: '', district: '', upazila: '', area: '' };

    if (typeof BD_DIVISIONS !== 'undefined') {
        Object.entries(BD_DIVISIONS).forEach(([divName, divData]) => {
            Object.entries(divData.districts).forEach(([distName, distData]) => {
                if (distData.upazilas) {
                    Object.entries(distData.upazilas).forEach(([upName, upCoords]) => {
                        const d = haversineDistance(lat, lon, upCoords.lat, upCoords.lon);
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
    }
    return { nearestInfo, minDist };
}

// ব্রাউজার/Windows Wi-Fi BSSID যখন ভুল বিদেশি লোকেশন (যেমন চীন) দেয় বা GPS না থাকে,
// তখন হাই-প্রিসিশন বাংলাদেশ নেটওয়ার্ক লোকেশন (BigDataCloud → ipinfo.io) থেকে অটো উপজেলা শনাক্ত করে
async function detectBangladeshNetworkLocation() {
    // Provider 1: BigDataCloud (ফ্রি, HTTPS, CORS-সাপোর্টেড, বাংলায় বিভাগ/জেলা/উপজেলা দেয়)
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetch('https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=bn', {
            signal: controller.signal,
            cache: 'no-store'
        });
        clearTimeout(timer);
        if (res.ok) {
            const data = await res.json();
            const lat = Number(data.latitude);
            const lon = Number(data.longitude);
            if (data.countryCode === 'BD' && !isNaN(lat) && !isNaN(lon)) {
                const { nearestInfo, minDist } = findNearestBangladeshUpazila(lat, lon);
                if (minDist <= 60) {
                    return { ...nearestInfo, lat, lon, source: 'network' };
                }
            }
        }
    } catch (e) {
        console.warn('Primary network geolocation failed:', e);
    }

    // Provider 2: ipinfo.io (ব্যাকআপ HTTPS প্রোভাইডার)
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetch('https://ipinfo.io/json', {
            signal: controller.signal,
            cache: 'no-store'
        });
        clearTimeout(timer);
        if (res.ok) {
            const data = await res.json();
            if (data.country === 'BD' && typeof data.loc === 'string' && data.loc.includes(',')) {
                const [latStr, lonStr] = data.loc.split(',');
                const lat = Number(latStr);
                const lon = Number(lonStr);
                if (!isNaN(lat) && !isNaN(lon)) {
                    const { nearestInfo, minDist } = findNearestBangladeshUpazila(lat, lon);
                    if (minDist <= 60) {
                        return { ...nearestInfo, lat, lon, source: 'network' };
                    }
                }
            }
        }
    } catch (e) {
        console.warn('Secondary network geolocation failed:', e);
    }

    return null;
}

function finalizeDetectedLocation(btn, locObj, { isNetworkFallback = false, accuracy = 0 } = {}) {
    appState.location = {
        name: locObj.upazila || locObj.name,
        division: locObj.division || '',
        district: locObj.district || '',
        upazila: locObj.upazila || '',
        area: locObj.area || '',
        lat: locObj.lat,
        lon: locObj.lon
    };

    const mainBtn = btn.querySelector('.btn-main');
    const subBtn = btn.querySelector('.btn-sub');
    if (mainBtn) mainBtn.textContent = `✅ ${appState.location.upazila}, ${appState.location.district}`;
    btn.style.opacity = '1';

    if (isNetworkFallback) {
        if (subBtn) subBtn.textContent = `📍 ${appState.location.upazila}, ${appState.location.district} (অটো নেটওয়ার্ক লোকেশন)`;
        btn.disabled = false;
        setTimeout(() => saveAndStart(), 900);
        return;
    }

    if (subBtn) subBtn.textContent = 'এলাকার নাম খোঁজা হচ্ছে...';
    reverseGeocode(locObj.lat, locObj.lon).then(areaName => {
        const cleanArea = areaName ? areaName.trim() : '';
        const isEnglishOnly = /^[A-Za-z0-9\s,.-]+$/.test(cleanArea);
        const isRedundant = !cleanArea ||
            isEnglishOnly ||
            cleanArea === appState.location.upazila ||
            cleanArea === appState.location.district ||
            cleanArea === appState.location.division ||
            cleanArea.includes('District') ||
            cleanArea.includes('Division');

        if (!isRedundant) {
            appState.location.area = cleanArea;
            if (subBtn) subBtn.textContent = `📍 ${cleanArea}, ${appState.location.upazila}, ${appState.location.district}`;
        } else if (subBtn) {
            subBtn.textContent = `📍 ${appState.location.upazila}, ${appState.location.district} (নির্ভুলতা ~${toBanglaNumber(Math.round(accuracy))} মি.)`;
        }
        btn.disabled = false;
        setTimeout(() => saveAndStart(), 900);
    });
}

function runNetworkLocationFallback(btn, reasonSubtext) {
    const mainBtn = btn.querySelector('.btn-main');
    const subBtn = btn.querySelector('.btn-sub');
    if (mainBtn) mainBtn.textContent = 'লোকেশন শনাক্ত হচ্ছে...';
    if (subBtn) subBtn.textContent = reasonSubtext || 'নেটওয়ার্ক থেকে আপনার উপজেলা খোঁজা হচ্ছে...';

    return detectBangladeshNetworkLocation().then(netLoc => {
        if (netLoc) {
            finalizeDetectedLocation(btn, netLoc, { isNetworkFallback: true });
            return true;
        }
        if (mainBtn) mainBtn.textContent = '⚠️ স্বয়ংক্রিয় লোকেশন পাওয়া যায়নি';
        if (subBtn) subBtn.textContent = 'নিচে থেকে আপনার বিভাগ, জেলা ও উপজেলা বাছুন';
        btn.style.opacity = '1';
        btn.disabled = false;
        const divSel = document.getElementById('division-select');
        if (divSel && divSel.focus) divSel.focus();
        return false;
    });
}

function showLocationError(btn, mainText, subText) {
    const mainBtn = btn.querySelector('.btn-main');
    const subBtn = btn.querySelector('.btn-sub');
    if (mainBtn) mainBtn.textContent = mainText;
    if (subBtn) subBtn.textContent = subText;
    btn.style.opacity = '1';
    btn.disabled = false;
    const divSel = document.getElementById('division-select');
    if (divSel && divSel.focus) divSel.focus();
}

function getWebGeolocationPromise(options) {
    return new Promise((resolve, reject) => {
        if (!navigator.geolocation) {
            reject(new Error('NO_GEOLOCATION'));
            return;
        }
        navigator.geolocation.getCurrentPosition(resolve, reject, options);
    });
}

async function getNativeAndroidLocation() {
    // ১. অফিসিয়াল Capacitor Geolocation প্লাগইন (Google Play Services FusedLocationProviderClient)
    const geoPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Geolocation;
    if (geoPlugin) {
        try {
            let perm = await geoPlugin.checkPermissions();
            if (perm.location !== 'granted' && perm.coarseLocation !== 'granted') {
                perm = await geoPlugin.requestPermissions();
            }
            if (perm.location !== 'granted' && perm.coarseLocation !== 'granted') {
                const deniedErr = new Error('PERMISSION_DENIED');
                deniedErr.code = 1;
                throw deniedErr;
            }
            try {
                return await geoPlugin.getCurrentPosition({
                    enableHighAccuracy: true,
                    timeout: 15000,
                    maximumAge: 15000
                });
            } catch (highAccErr) {
                // ঘরের ভেতর স্যাটেলাইট সিগন্যাল না পেলে Google Fused Cell+Wi-Fi (~30–150 মি. নির্ভুলতা) চেষ্টা
                return await geoPlugin.getCurrentPosition({
                    enableHighAccuracy: false,
                    timeout: 10000,
                    maximumAge: 30000
                });
            }
        } catch (pluginErr) {
            if (pluginErr && pluginErr.code === 1) throw pluginErr;
            console.warn('Capacitor Geolocation failed, trying native LocationManager bridge:', pluginErr);
        }
    }

    // ২. নেটিভ Android LocationManager হার্ডওয়্যার ব্রিজ (GMS-বিহীন ফোনের জন্য)
    if (window.JhoriNativeLocation && typeof window.JhoriNativeLocation.getLastKnownLocationJson === 'function') {
        try {
            const raw = window.JhoriNativeLocation.getLastKnownLocationJson();
            if (raw) {
                const parsed = JSON.parse(raw);
                if (typeof parsed.lat === 'number' && typeof parsed.lon === 'number') {
                    return { coords: { latitude: parsed.lat, longitude: parsed.lon, accuracy: parsed.accuracy || 50 } };
                }
            }
        } catch (e) {}
    }

    // ৩. WebView navigator.geolocation ফলব্যাক (হাই অ্যাকুরেসি -> নেটওয়ার্ক অ্যাকুরেসি)
    try {
        return await getWebGeolocationPromise({ enableHighAccuracy: true, timeout: 15000, maximumAge: 15000 });
    } catch (e1) {
        if (e1 && e1.code === 1) throw e1;
        return await getWebGeolocationPromise({ enableHighAccuracy: false, timeout: 10000, maximumAge: 30000 });
    }
}

async function getGPSLocation() {
    const btn = document.getElementById('btn-gps');
    if (!btn) return;
    const mainBtn = btn.querySelector('.btn-main');
    const subBtn = btn.querySelector('.btn-sub');
    if (mainBtn) mainBtn.textContent = 'খোঁজা হচ্ছে...';
    if (subBtn) subBtn.textContent = 'আসল GPS লোকেশন শনাক্ত হচ্ছে...';
    btn.style.opacity = '0.7';
    btn.disabled = true;

    const nativeAndroid = isNativeApp();
    const isMobileWeb = !nativeAndroid && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');

    // ১. Android APK: প্রথমেই চেক করা ফোনের Location/GPS সুইচ চালু আছে কিনা!
    if (nativeAndroid && window.JhoriNativeLocation && typeof window.JhoriNativeLocation.isLocationEnabled === 'function') {
        try {
            if (!window.JhoriNativeLocation.isLocationEnabled()) {
                showLocationError(
                    btn,
                    '📍 ফোনের Location (GPS) বন্ধ আছে',
                    'উপরের কুইক সেটিংস থেকে Location চালু করে আবার চাপুন, অথবা নিচ থেকে বাছুন'
                );
                return;
            }
        } catch (e) {}
    }

    // ২. নেটিভ Android APK পাথ — কখনোই 4G সিমের ভুল IP (যেমন রায়পুর -> লাকসাম) দিয়ে লোকেশন বসাবে না!
    if (nativeAndroid) {
        try {
            const pos = await getNativeAndroidLocation();
            const userLat = pos.coords.latitude;
            const userLon = pos.coords.longitude;
            const accuracy = pos.coords.accuracy || 25;

            const { nearestInfo, minDist } = findNearestBangladeshUpazila(userLat, userLon);
            if (minDist <= 85) {
                finalizeDetectedLocation(btn, { ...nearestInfo, lat: userLat, lon: userLon }, {
                    isNetworkFallback: false,
                    accuracy
                });
                return;
            }
            showLocationError(
                btn,
                '⚠️ বাংলাদেশের বাইরে অবস্থান শনাক্ত হয়েছে',
                'সঠিক লোকেশন পেতে নিচ থেকে আপনার বিভাগ, জেলা ও উপজেলা বাছুন'
            );
        } catch (err) {
            console.warn('Native Android GPS error:', err);
            const isDenied = err && (err.code === 1 || String(err.message || '').includes('DENIED') || String(err.message || '').toLowerCase().includes('denied'));
            if (isDenied) {
                showLocationError(
                    btn,
                    '🔒 লোকেশন পারমিশন দেওয়া হয়নি',
                    'ফোনের Settings → Apps → ঝড়ি এলার্ট → Location চালু করুন, অথবা নিচ থেকে বাছুন'
                );
            } else {
                showLocationError(
                    btn,
                    '📡 GPS সিগন্যাল পাওয়া যায়নি',
                    'ফোনের Location চালু করে খোলা জায়গায় আবার চাপুন, অথবা নিচ থেকে উপজেলা বাছুন'
                );
            }
        }
        return;
    }

    // ৩. ওয়েব / ব্রাউজার পাথ (মোবাইল ব্রাউজারে আসল GPS অগ্রাধিকার; ডেস্কটপ/ল্যাপটপে বিদেশি BSSID হলে BD নেটওয়ার্ক ফলব্যাক)
    if (!navigator.geolocation) {
        if (isMobileWeb) {
            showLocationError(btn, '⚠️ ব্রাউজারে GPS সাপোর্ট নেই', 'নিচ থেকে আপনার বিভাগ, জেলা ও উপজেলা বাছুন');
        } else {
            runNetworkLocationFallback(btn, 'GPS সাপোর্ট নেই — নেটওয়ার্ক থেকে উপজেলা খোঁজা হচ্ছে...');
        }
        return;
    }

    try {
        let pos;
        try {
            pos = await getWebGeolocationPromise({ enableHighAccuracy: true, timeout: 15000, maximumAge: 15000 });
        } catch (e1) {
            if (e1 && e1.code === 1) throw e1;
            pos = await getWebGeolocationPromise({ enableHighAccuracy: false, timeout: 10000, maximumAge: 30000 });
        }

        const userLat = pos.coords.latitude;
        const userLon = pos.coords.longitude;
        const accuracy = pos.coords.accuracy || 50;
        const { nearestInfo, minDist } = findNearestBangladeshUpazila(userLat, userLon);

        if (minDist <= 85) {
            finalizeDetectedLocation(btn, { ...nearestInfo, lat: userLat, lon: userLon }, {
                isNetworkFallback: false,
                accuracy
            });
            return;
        }

        // Windows Wi-Fi রাউটার বিদেশি লোকেশন (যেমন চীন) দিলে ডেস্কটপে বাংলাদেশ নেটওয়ার্ক লোকেশনে সুইচ!
        if (!isMobileWeb) {
            runNetworkLocationFallback(btn, 'সঠিক বাংলাদেশি এলাকা যাচাই হচ্ছে...');
        } else {
            showLocationError(btn, '⚠️ সঠিক লোকেশন মেলেনি', 'নিচ থেকে আপনার বিভাগ, জেলা ও উপজেলা বাছুন');
        }
    } catch (err) {
        console.warn('Browser GPS error:', err);
        if (isMobileWeb) {
            const isDenied = err && err.code === 1;
            showLocationError(
                btn,
                isDenied ? '🔒 ব্রাউজারে লোকেশন ব্লক করা' : '📡 GPS লোকেশন পাওয়া যায়নি',
                isDenied ? 'ব্রাউজার থেকে Location Allow করুন অথবা নিচ থেকে বাছুন' : 'ফোনের Location চালু করে আবার চেষ্টা করুন, অথবা নিচ থেকে বাছুন'
            );
        } else {
            runNetworkLocationFallback(btn, 'নেটওয়ার্ক থেকে আপনার উপজেলা খোঁজা হচ্ছে...');
        }
    }
}

function haversineDistance(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

async function reverseGeocode(lat, lon) {
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=bn`;
        const response = await fetch(url, { signal: controller.signal });
        clearTimeout(timer);
        if (!response.ok) throw new Error('Geocode API error');
        const data = await response.json();

        const locality = data.locality || '';
        const city = data.city || '';
        if (locality && locality !== city) return locality;
        if (city) return city;

        if (data.localityInfo && Array.isArray(data.localityInfo.administrative)) {
            const sorted = [...data.localityInfo.administrative].sort((a, b) => (b.order || 0) - (a.order || 0));
            for (const admin of sorted) {
                if (admin.name && admin.order >= 6) return admin.name;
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
        const input = document.getElementById('area-input');
        if (input) appState.location.area = input.value.trim();
    }
    saveAndStart();
}

function saveAndStart() {
    if (!appState.location) return;
    localStorage.setItem('jhori_location', JSON.stringify(appState.location));
    localStorage.removeItem('jhori_weather_cache');
    appState.alertsGiven = {};
    syncLocationToSW();
    startWithLocation();
}

function showSetup() {
    showScreen('setup-screen');
    if (appState.checkInterval) {
        clearInterval(appState.checkInterval);
        appState.checkInterval = null;
    }
}

// ============ Native App Detection ============
function isNativeApp() {
    return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
}

// ============ Service Worker & Native Preferences Sync ============
function syncLocationToSW() {
    if (!appState.location) return;

    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({
            type: 'SAVE_LOCATION',
            location: appState.location
        });
    }

    if ('caches' in window) {
        caches.open('jhori-data-store').then(cache => {
            const response = new Response(JSON.stringify(appState.location), {
                headers: { 'Content-Type': 'application/json' }
            });
            cache.put(new Request('/_data/jhori-location-data'), response);
        }).catch(() => {});
    }

    saveToNativePreferences('jhori_native_location', JSON.stringify(appState.location));
}

function syncAlertSettingsToSW() {
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({
            type: 'SAVE_ALERT_SETTINGS',
            settings: appState.alertSettings
        });
    }

    if ('caches' in window) {
        caches.open('jhori-data-store').then(cache => {
            const response = new Response(JSON.stringify(appState.alertSettings), {
                headers: { 'Content-Type': 'application/json' }
            });
            cache.put(new Request('/_data/jhori-alert-state'), response);
        }).catch(() => {});
    }

    saveToNativePreferences('jhori_native_alert_settings', JSON.stringify(appState.alertSettings));
    saveToNativePreferences('jhori_native_audio_enabled', appState.audioEnabled ? 'true' : 'false');
}

function saveToNativePreferences(key, value) {
    if (!isNativeApp()) return;
    try {
        if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Preferences) {
            window.Capacitor.Plugins.Preferences.set({ key, value });
        }
        try { localStorage.setItem(key, value); } catch (e2) {}
    } catch (e) {
        console.warn('Could not save to native preferences:', e);
    }
}

if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener('message', (event) => {
        if (!event.data) return;
        if (event.data.type === 'RAIN_ALERT') {
            if (appState.audioEnabled && document.visibilityState === 'visible') {
                speakBangla(event.data.body, { userTriggered: false });
            }
            const alertIcon = document.getElementById('alert-icon');
            const alertTitle = document.getElementById('alert-title');
            const alertDesc = document.getElementById('alert-desc');
            const banner = document.getElementById('alert-banner');
            if (banner && alertIcon && alertTitle && alertDesc) {
                alertIcon.textContent = event.data.priority === 'urgent' ? '🚨' : '⚠️';
                alertTitle.textContent = event.data.title;
                alertDesc.textContent = event.data.body;
                banner.className = 'alert-banner alert-' + (event.data.priority === 'medium' ? 'medium' : 'high');
                banner.classList.remove('hidden');
                appState.currentAlertMessage = event.data.body;
            }
        }
        if (event.data.type === 'ALERT_CLICKED') {
            fetchWeatherData().then(() => {
                setTimeout(() => {
                    if (appState.currentAlertMessage && appState.audioEnabled) {
                        speakBangla(appState.currentAlertMessage, { userTriggered: false });
                    }
                }, 1000);
            });
        }
    });
}

// ============ Alert & Audio Settings ============
function loadAlertSettings() {
    const saved = localStorage.getItem('jhori_alert_settings');
    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            appState.alertSettings = {
                alert15: parsed.alert15 !== false,
                alert30: parsed.alert30 !== false,
                alert60: parsed.alert60 !== false
            };
        } catch (e) {}
    }

    const savedAudio = localStorage.getItem('jhori_audio_enabled');
    if (savedAudio !== null) {
        try {
            appState.audioEnabled = JSON.parse(savedAudio) !== false;
        } catch (e) {}
    }

    const toggle = document.getElementById('audio-toggle');
    if (toggle) toggle.checked = appState.audioEnabled;
    const statusText = document.getElementById('audio-status-text');
    if (statusText) statusText.textContent = appState.audioEnabled ? 'চালু আছে' : 'বন্ধ আছে';

    // আগের পাঠানো টাইমড এলার্ট পুনরুদ্ধার (টাইমস্ট্যাম্প-ভিত্তিক ১৮ ঘণ্টার ক্লিনআপ — মধ্যরাতের বাউন্ডারি সেফ!)
    try {
        const savedGiven = JSON.parse(localStorage.getItem('jhori_alerts_given') || '{}');
        const nowMs = Date.now();
        const cleaned = {};
        Object.entries(savedGiven).forEach(([k, v]) => {
            const ts = typeof v === 'number' ? v : 0;
            if (ts > 0 && (nowMs - ts) <= 18 * 3600000) {
                cleaned[k] = ts;
            }
        });
        appState.alertsGiven = cleaned;
    } catch (e) {
        appState.alertsGiven = {};
    }

    syncAlertSettingsToModal();
}

function saveAlertSettings() {
    localStorage.setItem('jhori_alert_settings', JSON.stringify(appState.alertSettings));
    syncAlertSettingsToSW();
}

// ============ Browser Notifications ============
function checkNotificationSupport() {
    const card = document.getElementById('browser-notification-card');
    const permBtn = document.getElementById('notification-permission');
    const statusDiv = document.getElementById('notification-status');
    const deniedDiv = document.getElementById('notification-denied');

    if (isNativeApp() || !('Notification' in window)) {
        if (card) card.style.display = 'none';
        return;
    }

    if (card) card.style.display = 'flex';
    if (Notification.permission === 'default') {
        if (permBtn) permBtn.style.display = 'flex';
        if (statusDiv) statusDiv.style.display = 'none';
        if (deniedDiv) deniedDiv.style.display = 'none';
    } else if (Notification.permission === 'granted') {
        if (permBtn) permBtn.style.display = 'none';
        if (statusDiv) statusDiv.style.display = 'flex';
        if (deniedDiv) deniedDiv.style.display = 'none';
    } else {
        if (permBtn) permBtn.style.display = 'none';
        if (statusDiv) statusDiv.style.display = 'none';
        if (deniedDiv) deniedDiv.style.display = 'flex';
    }
}

function requestNotificationPermission() {
    if (!('Notification' in window)) return;
    Notification.requestPermission().then(perm => {
        checkNotificationSupport();
        if (perm === 'granted') {
            if (navigator.serviceWorker && navigator.serviceWorker.controller) {
                navigator.serviceWorker.controller.postMessage({ type: 'START_BACKGROUND_CHECK' });
            }
            syncLocationToSW();
            syncAlertSettingsToSW();
        }
    }).catch(err => console.warn('Notification permission request failed:', err));
}

function sendBrowserNotification(title, body) {
    if ('Notification' in window && Notification.permission === 'granted') {
        try {
            new Notification(title, {
                body,
                icon: './icon.jpg',
                badge: './icon.jpg',
                tag: 'jhori-rain-alert',
                renotify: true
            });
        } catch (e) {
            console.warn('Browser notification failed:', e);
        }
    }
}

// ============ Weather Data Fetching ============
async function fetchWeatherData({ throwOnError = false } = {}) {
    if (!appState.location) return null;

    // একই সাথে একাধিক ডুপ্লিকেট রিকোয়েস্ট প্রতিরোধ
    if (appState.activeFetchPromise) {
        return appState.activeFetchPromise;
    }

    const { lat, lon } = appState.location;

    const modelsParam = WEATHER_CONSENSUS_MODELS.join(',');
    const commonQuery = `latitude=${lat}&longitude=${lon}` +
        `&current=temperature_2m,relative_humidity_2m,dew_point_2m,apparent_temperature,precipitation,rain,showers,weather_code,wind_speed_10m,wind_gusts_10m,cloud_cover,is_day` +
        `&hourly=temperature_2m,relative_humidity_2m,dew_point_2m,visibility,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,cloud_cover,is_day` +
        `&minutely_15=precipitation,weather_code` +
        `&daily=sunrise,sunset,precipitation_sum,precipitation_probability_max` +
        `&timezone=Asia/Dhaka&forecast_days=3`;
    const url = `https://api.open-meteo.com/v1/forecast?${commonQuery}&models=${modelsParam}`;
    const fallbackUrl = `https://api.open-meteo.com/v1/forecast?${commonQuery}`;

    const runFetch = async () => {
        const controller = new AbortController();
        const fetchTimeout = setTimeout(() => controller.abort(), 10000);

        try {
            let response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
            if (!response.ok) {
                response = await fetch(fallbackUrl, { signal: controller.signal, cache: 'no-store' });
            }
            clearTimeout(fetchTimeout);
            if (!response.ok) throw new Error('Open-Meteo HTTP ' + response.status);

            const rawData = await response.json();
            const data = normalizeWeatherPayload(rawData);
            if (!data || !data.current || !data.hourly || !Array.isArray(data.hourly.time)) {
                throw new Error('Malformed Open-Meteo payload');
            }

            appState.weatherData = data;
            appState.lastFetchTime = Date.now();

            // সফল ডেটা আগে ক্যাশে সংরক্ষণ (যাতে কোনো UI/এলার্ট ত্রুটিতেও ফ্রেশ ডেটা হারিয়ে না যায়!)
            try {
                localStorage.setItem('jhori_weather_cache', JSON.stringify({
                    data,
                    timestamp: appState.lastFetchTime,
                    lat,
                    lon,
                    version: APP_VERSION
                }));
            } catch (storageErr) {
                console.warn('Cache write failed:', storageErr);
            }

            // প্রতিটি সেকশন স্বাধীন try/catch-এ রেন্ডার করা যাতে একটির ত্রুটিতে অন্যটি না ভাঙে
            try { updateUI(data); } catch (e) { console.error('updateUI error:', e); }
            try { updateRainForecastTimeline(data); } catch (e) { console.error('updateRainForecastTimeline error:', e); }
            try { checkForRainAlert(data); } catch (e) { console.error('checkForRainAlert error:', e); }
            try { checkTimedAlerts(data); } catch (e) { console.error('checkTimedAlerts error:', e); }
            updateLastRefresh();

            return data;
        } catch (error) {
            clearTimeout(fetchTimeout);
            console.error('Weather fetch error:', error);

            // কেবল নেটওয়ার্ক/API ব্যর্থ হলেই ভ্যালিড ক্যাশ ফলব্যাক
            try {
                const cachedRaw = localStorage.getItem('jhori_weather_cache');
                if (cachedRaw) {
                    const parsed = JSON.parse(cachedRaw);
                    if (isCacheValidForLocation(parsed, appState.location)) {
                        const cachedData = normalizeWeatherPayload(parsed.data);
                        appState.weatherData = cachedData;
                        updateUI(cachedData);
                        updateRainForecastTimeline(cachedData);
                        checkForRainAlert(cachedData);
                        const mins = Math.max(1, Math.floor((Date.now() - parsed.timestamp) / 60000));
                        const lastUpCached = document.getElementById('last-update');
                        if (lastUpCached) lastUpCached.textContent = `সর্বশেষ: ${toBanglaNumber(mins)} মিনিট আগে (ক্যাশড)`;
                    }
                }
            } catch (cacheErr) {
                console.warn('Cache fallback error:', cacheErr);
            }

            if (throwOnError) throw error;
            return null;
        } finally {
            appState.activeFetchPromise = null;
        }
    };

    appState.activeFetchPromise = runFetch();
    return appState.activeFetchPromise;
}

// ============ Manual Refresh with Honest Visual Feedback ============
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
    if (navigator.vibrate) navigator.vibrate(40);

    try {
        await fetchWeatherData({ throwOnError: true });
        if (toast && toastText && toastIcon) {
            toast.className = 'refresh-toast show success';
            toastIcon.className = 'fa-solid fa-circle-check';
            toastIcon.style.color = '#10b981';
            toastText.textContent = 'আপডেট সম্পন্ন!';
        }
        if (navigator.vibrate) navigator.vibrate([40, 25, 40]);
    } catch (e) {
        if (toast && toastText && toastIcon) {
            toast.className = 'refresh-toast show error';
            toastIcon.className = 'fa-solid fa-triangle-exclamation';
            toastIcon.style.color = '#ef4444';
            toastText.textContent = 'আপডেট ব্যর্থ! ইন্টারনেট যাচাই করুন';
        }
    } finally {
        if (btn) btn.classList.remove('refreshing');
        setTimeout(() => {
            if (toast) {
                toast.classList.remove('show');
                if (toastIcon) toastIcon.style.color = '';
            }
        }, 2200);
    }
}

// ============ UI Rendering (Hero, Hourly, Rain Meter) ============
function updateUI(data, nowMs = Date.now()) {
    if (!data || !data.current || !data.hourly) return;

    const snap = getCurrentWeatherSnapshot(data, nowMs);

    const weatherIconEl = document.getElementById('weather-icon');
    if (weatherIconEl) weatherIconEl.innerHTML = snap.info.icon;

    const elDesc = document.getElementById('weather-desc');
    if (elDesc) elDesc.textContent = snap.info.desc;

    const elTemp = document.getElementById('current-temp');
    if (elTemp) elTemp.textContent = snap.temp !== null ? (toBanglaNumber(Math.round(snap.temp)) + '°') : '-°';

    const elFeels = document.getElementById('weather-feels');
    if (elFeels) {
        if (snap.temp !== null && snap.feelsLike !== null && Math.abs(Math.round(snap.feelsLike) - Math.round(snap.temp)) >= 3) {
            elFeels.textContent = `অনুভূত ${toBanglaNumber(Math.round(snap.feelsLike))}°`;
            elFeels.style.display = 'block';
        } else {
            elFeels.textContent = '';
            elFeels.style.display = 'none';
        }
    }

    const elHum = document.getElementById('humidity');
    if (elHum) elHum.textContent = snap.humidity !== null ? (toBanglaNumber(Math.round(snap.humidity)) + '%') : '-%';

    const elWind = document.getElementById('wind-speed');
    if (elWind) {
        const w = Math.round(safeNumber(snap.windSpeed, 0));
        const g = Math.round(safeNumber(snap.windGust, 0));
        elWind.textContent = (g >= 35 && g >= w + 12)
            ? `${toBanglaNumber(w)} কি.মি. (দমকা ${toBanglaNumber(g)})`
            : `${toBanglaNumber(w)} কি.মি.`;
    }

    const elPrecip = document.getElementById('precipitation');
    if (elPrecip) {
        if (snap.precipRateMmH >= 0.1) {
            elPrecip.textContent = toBanglaNumber(snap.precipRateMmH.toFixed(1)) + ' মি.মি.';
        } else if (snap.info.isRaining) {
            elPrecip.textContent = 'সামান্য';
        } else {
            elPrecip.textContent = '০.০ মি.মি.';
        }
    }

    updateHourlyForecast(data, nowMs, snap);
    updateRainMeter(data, nowMs);
}

function updateHourlyForecast(dataOrHourly, nowMs = Date.now(), currentSnap = null) {
    const data = dataOrHourly && dataOrHourly.hourly ? dataOrHourly : null;
    const hourly = data ? data.hourly : dataOrHourly;
    const container = document.getElementById('hourly-forecast');
    if (!container || !hourly || !Array.isArray(hourly.time)) return;
    container.innerHTML = '';

    const startIdx = Math.max(0, findCurrentHourIndex(hourly, nowMs));
    const snap = currentSnap || (data && data.current ? getCurrentWeatherSnapshot(data, nowMs) : null);

    for (let i = startIdx; i < Math.min(startIdx + 12, hourly.time.length); i++) {
        const tMs = safeParseDhakaISO(hourly.time[i]);
        const parts = safeGetDhakaParts(tMs);
        const rawTemp = safeNumber(hourly.temperature_2m?.[i], null);
        const prob = Math.round(safeNumber(hourly.precipitation_probability?.[i], 0));
        const precip = Math.max(0, safeNumber(hourly.precipitation?.[i], 0));
        const code = safeNumber(hourly.weather_code?.[i], 0);
        const cloud = safeNumber(hourly.cloud_cover?.[i], 50);
        const hum = safeNumber(hourly.relative_humidity_2m?.[i], null);
        const dew = safeNumber(hourly.dew_point_2m?.[i], null);
        const vis = safeNumber(hourly.visibility?.[i], null);
        const wind = safeNumber(hourly.wind_speed_10m?.[i], 0);
        const gust = safeNumber(hourly.wind_gusts_10m?.[i], 0);

        // "এখন" স্লটে Hero Card-এর সাথে ১০০% দিন/রাত ও আবহাওয়া আইকন সিঙ্ক (সূর্যোদয়/সূর্যাস্তে কোনো অমিল নয়!)
        const isCurrentSlot = (i === startIdx && snap !== null);
        const isNight = isCurrentSlot ? snap.isNight : isNightAtHour(hourly, i, parts.hour);
        const solar = getSolarContext(data, isCurrentSlot ? nowMs : tMs, isNight, parts.hour);

        const info = isCurrentSlot
            ? snap.info
            : classifyWeather({
                code, precipMmH: precip, prob, cloud, isNight,
                temp: rawTemp, dewPoint: dew, humidity: hum, visibility: vis,
                windSpeed: wind, windGust: gust, hour: parts.hour, solar
            });

        const div = document.createElement('div');
        div.className = 'hour-item';
        if (info.severity >= 3 || (prob >= 70 && precip >= 0.4)) {
            div.classList.add('rain-likely');
        } else if (info.severity >= 1 || prob >= 50) {
            div.classList.add('rain-possible');
        }

        const timeLabel = i === startIdx ? 'এখন' : formatHourBangla(parts.hour);
        const tempDisplay = rawTemp !== null
            ? (toBanglaNumber(Math.round(rawTemp)) + '°')
            : (isCurrentSlot && snap.temp !== null ? (toBanglaNumber(Math.round(snap.temp)) + '°') : '-°');

        div.innerHTML = `
            <div class="hour-time">${timeLabel}</div>
            <div class="hour-icon">${info.icon}</div>
            <div class="hour-temp">${tempDisplay}</div>
            <div class="hour-rain ${prob >= 60 ? 'high' : ''}">${toBanglaNumber(prob)}%</div>
        `;
        container.appendChild(div);
    }
}

// সৎ ও সামঞ্জস্যপূর্ণ বৃষ্টির সম্ভাবনা মিটার (আগামী ৩ ঘণ্টা — ঝড়ো হাওয়া ও বৃষ্টি সমন্বিত, কোনো কৃত্রিম ক্যাপ নেই!)
function updateRainMeter(data, nowMs = Date.now()) {
    const hourly = data && data.hourly;
    if (!hourly || !Array.isArray(hourly.time)) return;

    const fill = document.getElementById('rain-meter-fill');
    const value = document.getElementById('rain-meter-value');
    const text = document.getElementById('rain-meter-text');
    if (!fill || !value || !text) return;

    const startIdx = Math.max(0, findCurrentHourIndex(hourly, nowMs));

    let maxProb = 0;
    let maxPrecip = 0;
    let maxCode = 0;
    let maxSeverity = 0;
    let maxWind = safeNumber(data.current?.wind_speed_10m, 0);
    let maxGust = safeNumber(data.current?.wind_gusts_10m, 0);

    for (let i = startIdx; i < Math.min(startIdx + 3, hourly.time.length); i++) {
        const prob = Math.round(safeNumber(hourly.precipitation_probability?.[i], 0));
        const precip = Math.max(0, safeNumber(hourly.precipitation?.[i], 0));
        const code = safeNumber(hourly.weather_code?.[i], 0);
        const wind = safeNumber(hourly.wind_speed_10m?.[i], 0);
        const gust = safeNumber(hourly.wind_gusts_10m?.[i], 0);
        const info = classifyWeather({ code, precipMmH: precip, prob, cloud: 80, windSpeed: wind, windGust: gust, isNight: false });

        if (prob > maxProb) maxProb = prob;
        if (precip > maxPrecip) maxPrecip = precip;
        if (code > maxCode) maxCode = code;
        if (wind > maxWind) maxWind = wind;
        if (gust > maxGust) maxGust = gust;
        if (info.severity > maxSeverity) maxSeverity = info.severity;
    }

    // ১৫-মিনিট স্লটেও যদি আগামী ৩ ঘণ্টায় তীব্র বৃষ্টি বা ঝড়ো হাওয়া থাকে তা বিবেচনা করা
    const upcoming15 = getUpcomingRainSteps(data, nowMs, 180);
    for (const st of upcoming15) {
        if (safeNumber(st.prob, 0) > maxProb) maxProb = Math.round(safeNumber(st.prob, 0));
        if (st.precipMmH > maxPrecip) maxPrecip = st.precipMmH;
        if (st.code > maxCode) maxCode = st.code;
        if (safeNumber(st.windSpeed, 0) > maxWind) maxWind = safeNumber(st.windSpeed, 0);
        if (safeNumber(st.windGust, 0) > maxGust) maxGust = safeNumber(st.windGust, 0);
        if (st.info.severity > maxSeverity) maxSeverity = st.info.severity;
    }

    const displayProb = Math.min(100, Math.max(0, maxProb));
    fill.className = 'rain-meter-fill';
    fill.style.width = displayProb + '%';
    value.textContent = toBanglaNumber(displayProb) + '%';

    const peakWindDisplay = Math.round(Math.max(maxWind, maxGust));
    const isSleetCode = maxCode === 66 || (maxCode >= 71 && maxCode <= 77) || maxCode === 85 || maxCode === 86;

    if (maxCode >= 95 && (displayProb >= 30 || maxPrecip >= 0.5)) {
        fill.classList.add('high');
        value.style.color = '#ef4444';
        text.textContent = 'আগামী ৩ ঘণ্টায় বজ্রসহ ঝড়বৃষ্টির আশঙ্কা! নিরাপদ আশ্রয়ে থাকুন।';
    } else if (maxWind >= 60 || maxGust >= 80) {
        fill.classList.add('high');
        value.style.color = '#ef4444';
        text.textContent = `আগামী ৩ ঘণ্টায় তীব্র ঝড়ো হাওয়ার আশঙ্কা (দমকা ~${toBanglaNumber(peakWindDisplay)} কি.মি./ঘণ্টা)! নিরাপদ আশ্রয়ে থাকুন।`;
    } else if (maxPrecip >= 10.0) {
        fill.classList.add('high');
        value.style.color = '#ef4444';
        text.textContent = `অতি ভারী বৃষ্টির আশঙ্কা (${toBanglaNumber(maxPrecip.toFixed(1))} মি.মি./ঘণ্টা)! নিরাপদ আশ্রয়ে থাকুন।`;
    } else if ((maxPrecip >= 5.0 || maxCode === 65 || maxCode === 67 || maxCode === 82) && (displayProb >= 30 || maxPrecip >= 5.0)) {
        fill.classList.add('high');
        value.style.color = '#f97316';
        text.textContent = 'ভারী বৃষ্টির আশঙ্কা আছে! জরুরি প্রয়োজন ছাড়া বের হবেন না, ছাতা সাথে রাখুন।';
    } else if (maxWind >= 45 || maxGust >= 62) {
        fill.classList.add('high');
        value.style.color = '#f97316';
        text.textContent = `দমকা ঝড়ো হাওয়া বইতে পারে (বেগ ~${toBanglaNumber(peakWindDisplay)} কি.মি./ঘণ্টা)। বাইরে বের হলে সতর্ক থাকুন।`;
    } else if (isSleetCode) {
        fill.classList.add('medium');
        value.style.color = '#38bdf8';
        text.textContent = 'হালকা শিলা বা তুষারজাতীয় বৃষ্টিপাত হতে পারে। সাবধানে চলাচল করুন।';
    } else if ((maxPrecip >= 1.5 || maxCode === 63 || maxCode === 81) && (displayProb >= 30 || maxPrecip >= 2.0)) {
        fill.classList.add('medium');
        value.style.color = '#f59e0b';
        text.textContent = 'আগামী ৩ ঘণ্টায় মাঝারি বৃষ্টি হতে পারে। সাথে ছাতা রাখুন।';
    } else if ((maxPrecip >= 0.4 || maxCode === 61 || maxCode === 80) && (displayProb >= 25 || maxPrecip >= 0.8)) {
        fill.classList.add('medium');
        value.style.color = '#38bdf8';
        text.textContent = 'হালকা বৃষ্টি হতে পারে। বাইরে বের হলে ছাতা রাখলে ভালো।';
    } else if ((maxSeverity >= 1 || (maxCode >= 51 && maxCode <= 57) || maxPrecip >= 0.1) && displayProb >= 25) {
        fill.classList.add('low');
        value.style.color = '#38bdf8';
        text.textContent = 'হালকা গুঁড়ি গুঁড়ি বৃষ্টি হতে পারে।';
    } else if (displayProb >= 60) {
        fill.classList.add('medium');
        value.style.color = '#f59e0b';
        text.textContent = `আকাশ মেঘলা ও বৃষ্টির সম্ভাবনা রয়েছে (${toBanglaNumber(displayProb)}%), তবে এখনো উল্লেখযোগ্য বৃষ্টিপাত নিশ্চিত নয় — সাবধানতার জন্য ছাতা রাখুন।`;
    } else if (displayProb >= 30) {
        fill.classList.add('low');
        value.style.color = '#38bdf8';
        text.textContent = 'সামান্য বৃষ্টির সম্ভাবনা রয়েছে, তবে আবহাওয়া মূলত স্বাভাবিক থাকবে।';
    } else {
        fill.classList.add('low');
        value.style.color = '#10b981';
        text.textContent = 'বৃষ্টির সম্ভাবনা কম। ছাতা নেওয়ার দরকার নেই।';
    }
}

// ============ 24-Hour Rain Forecast Timeline ============
function updateRainForecastTimeline(data, nowMs = Date.now()) {
    if (!data || !data.hourly || !Array.isArray(data.hourly.time)) return;

    const hourly = data.hourly;
    const startIdx = Math.max(0, findCurrentHourIndex(hourly, nowMs));
    const snap = data.current ? getCurrentWeatherSnapshot(data, nowMs) : null;

    const container = document.getElementById('rain-timeline');
    if (!container) return;
    container.innerHTML = '';

    for (let i = startIdx; i < Math.min(startIdx + 24, hourly.time.length); i++) {
        const prob = Math.round(safeNumber(hourly.precipitation_probability?.[i], 0));
        const precip = Math.max(0, safeNumber(hourly.precipitation?.[i], 0));
        const tMs = safeParseDhakaISO(hourly.time[i]);
        const parts = safeGetDhakaParts(tMs);
        const code = safeNumber(hourly.weather_code?.[i], 0);
        const cloud = safeNumber(hourly.cloud_cover?.[i], 50);
        const hum = safeNumber(hourly.relative_humidity_2m?.[i], null);
        const dew = safeNumber(hourly.dew_point_2m?.[i], null);
        const vis = safeNumber(hourly.visibility?.[i], null);
        const wind = safeNumber(hourly.wind_speed_10m?.[i], 0);
        const gust = safeNumber(hourly.wind_gusts_10m?.[i], 0);

        const isCurrentSlot = (i === startIdx && snap !== null);
        const isNight = isCurrentSlot ? snap.isNight : isNightAtHour(hourly, i, parts.hour);
        const solar = getSolarContext(data, isCurrentSlot ? nowMs : tMs, isNight, parts.hour);
        const info = isCurrentSlot
            ? snap.info
            : classifyWeather({
                code, precipMmH: precip, prob, cloud, isNight,
                temp: safeNumber(hourly.temperature_2m?.[i], null), dewPoint: dew, humidity: hum, visibility: vis,
                windSpeed: wind, windGust: gust, hour: parts.hour, solar
            });

        let level = 'low';
        let className = 'rain-low';
        if (info.severity >= 3 || prob >= 70) {
            level = 'high';
            className = 'rain-active';
        } else if (info.severity >= 1 || prob >= 40) {
            level = 'medium';
            className = 'rain-possible';
        }

        const item = document.createElement('div');
        item.className = 'timeline-item ' + className;

        const timeLabel = i === startIdx ? 'এখন' : formatHourBangla(parts.hour);
        const barWidth = Math.max(prob, 4);
        const precipDisplay = (info.isRaining && precip >= 0.1) || precip >= 0.2
            ? `${toBanglaNumber(precip.toFixed(1))} মি.মি.`
            : '-';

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
    }

    generateForecastSummary(data, nowMs);
}

function generateForecastSummary(dataOrHourly, nowMs = Date.now()) {
    const data = dataOrHourly && dataOrHourly.hourly ? dataOrHourly : appState.weatherData;
    const hourly = data && data.hourly ? data.hourly : dataOrHourly;
    if (!hourly || !Array.isArray(hourly.time)) return;

    const startIdx = Math.max(0, findCurrentHourIndex(hourly, nowMs));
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

function formatHourBanglaPossessive(hour) {
    const base = formatHourBangla(hour);
    return base.endsWith('টা') ? base + 'র' : base + 'ের';
}

// ============ Intelligent 4-Slot 24-Hour Forecast & Voice Script ============
function generateIntelligent24HourForecast(hourly, startIdx) {
    const locationName = getLocationDisplayName();
    if (!hourly || !Array.isArray(hourly.time) || hourly.time.length === 0) {
        return { cardsHtml: '', audioScript: '' };
    }

    const safeStart = Math.max(0, Math.min(startIdx, hourly.time.length - 1));
    const baseParts = safeGetDhakaParts(safeParseDhakaISO(hourly.time[safeStart]));

    const segments = [];
    let curSegment = null;

    for (let i = safeStart; i < hourly.time.length; i++) {
        const tMs = safeParseDhakaISO(hourly.time[i]);
        const parts = safeGetDhakaParts(tMs);
        const h = parts.hour;
        const dayDiff = parts.daySerial - baseParts.daySerial;

        const temp = safeNumber(hourly.temperature_2m?.[i], 28);
        const feels = safeNumber(hourly.apparent_temperature?.[i], temp);
        const prob = Math.round(safeNumber(hourly.precipitation_probability?.[i], 0));
        const precip = Math.max(0, safeNumber(hourly.precipitation?.[i], 0));
        const cloud = safeNumber(hourly.cloud_cover?.[i], 50);
        const code = safeNumber(hourly.weather_code?.[i], 0);
        const hum = safeNumber(hourly.relative_humidity_2m?.[i], null);
        const dew = safeNumber(hourly.dew_point_2m?.[i], null);
        const vis = safeNumber(hourly.visibility?.[i], null);
        const wind = safeNumber(hourly.wind_speed_10m?.[i], 0);
        const gust = safeNumber(hourly.wind_gusts_10m?.[i], 0);
        const isNight = isNightAtHour(hourly, i, h);

        let slotTitle = '';
        let slotGroupKey = '';

        if (h >= 6 && h < 12) {
            const dayWord = dayDiff === 0 ? 'আজ' : (dayDiff === 1 ? 'কাল' : 'পরশু');
            slotTitle = `${dayWord} সকাল`;
            slotGroupKey = `slot_${dayDiff}_morning`;
        } else if (h >= 12 && h < 18) {
            const dayWord = dayDiff === 0 ? 'আজ' : (dayDiff === 1 ? 'কাল' : 'পরশু');
            slotTitle = `${dayWord} দুপুর ও বিকেল`;
            slotGroupKey = `slot_${dayDiff}_afternoon`;
        } else if (h < 6 && dayDiff === 0) {
            slotTitle = 'আজ ভোররাত ও ভোর';
            slotGroupKey = 'slot_-1_predawn';
        } else {
            const overnightDay = (h < 6) ? (dayDiff - 1) : dayDiff;
            const prefix = overnightDay <= 0 ? 'আজ' : (overnightDay === 1 ? 'কাল' : 'পরশু');
            slotTitle = (overnightDay <= 0 && h >= 21) ? 'আজ রাত ও ভোর' : `${prefix} সন্ধ্যা ও রাত`;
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
                temps: [temp],
                feels: [feels],
                probs: [prob],
                precips: [precip],
                clouds: [cloud],
                codes: [code],
                humids: [hum],
                dews: [dew],
                visibs: [vis],
                winds: [wind],
                gusts: [gust],
                isNights: [isNight]
            };
        } else {
            curSegment.endHour = h;
            curSegment.endDayDiff = dayDiff;
            curSegment.hours.push(h);
            curSegment.temps.push(temp);
            curSegment.feels.push(feels);
            curSegment.probs.push(prob);
            curSegment.precips.push(precip);
            curSegment.clouds.push(cloud);
            curSegment.codes.push(code);
            curSegment.humids.push(hum);
            curSegment.dews.push(dew);
            curSegment.visibs.push(vis);
            curSegment.winds.push(wind);
            curSegment.gusts.push(gust);
            curSegment.isNights.push(isNight);
        }
    }
    if (curSegment && segments.length < 4) segments.push(curSegment);

    let segmentCardsHtml = '';
    const spokenSegments = [];
    let anySignificantRain = false;
    let anySevereWind = false;
    let anyDenseFog = false;
    let maxTemp24 = -Infinity;
    let maxFeels24 = -Infinity;
    let minTemp24 = Infinity;

    segments.forEach((seg) => {
        const isNightSegment = seg.isNights.filter(Boolean).length >= Math.ceil(seg.isNights.length / 2);
        const minTemp = Math.round(Math.min(...seg.temps));
        const maxTemp = Math.round(Math.max(...seg.temps));
        const maxFeels = Math.round(Math.max(...seg.feels));
        const maxProb = Math.max(...seg.probs);
        const maxPrecip = Math.max(...seg.precips);
        const maxWind = Math.max(...seg.winds);
        const maxGust = Math.max(...seg.gusts);
        const avgCloud = Math.round(seg.clouds.reduce((a, b) => a + b, 0) / seg.clouds.length);

        if (maxTemp > maxTemp24) maxTemp24 = maxTemp;
        if (maxFeels > maxFeels24) maxFeels24 = maxFeels;
        if (minTemp < minTemp24) minTemp24 = minTemp;

        // স্লটের সর্বোচ্চ তীব্রতার আবহাওয়া, কুয়াশা ও ঝড়ো হাওয়া একক ক্লাসিফায়ার থেকে নেওয়া
        let peakIdx = 0;
        let mistyHoursCount = 0;
        let denseFogHoursCount = 0;
        let peakInfo = classifyWeather({
            code: seg.codes[0], precipMmH: seg.precips[0], prob: seg.probs[0], cloud: seg.clouds[0], isNight: seg.isNights[0],
            temp: seg.temps[0], dewPoint: seg.dews[0], humidity: seg.humids[0], visibility: seg.visibs[0],
            windSpeed: seg.winds[0], windGust: seg.gusts[0], hour: seg.hours[0]
        });
        if (peakInfo.fogLevel >= 2) denseFogHoursCount++;
        else if (peakInfo.fogLevel === 1) mistyHoursCount++;

        for (let j = 1; j < seg.hours.length; j++) {
            const info = classifyWeather({
                code: seg.codes[j], precipMmH: seg.precips[j], prob: seg.probs[j], cloud: seg.clouds[j], isNight: seg.isNights[j],
                temp: seg.temps[j], dewPoint: seg.dews[j], humidity: seg.humids[j], visibility: seg.visibs[j],
                windSpeed: seg.winds[j], windGust: seg.gusts[j], hour: seg.hours[j]
            });
            if (info.fogLevel >= 2) denseFogHoursCount++;
            else if (info.fogLevel === 1) mistyHoursCount++;
            if (info.severity > peakInfo.severity || (info.severity === peakInfo.severity && seg.precips[j] > seg.precips[peakIdx])) {
                peakInfo = info;
                peakIdx = j;
            }
        }
        if (denseFogHoursCount > 0) anyDenseFog = true;
        if (maxWind >= 45 || maxGust >= 62) anySevereWind = true;

        const startStr = formatHourBangla(seg.startHour);
        const endStr = formatHourBangla(seg.endHour);
        const endPrefix = (seg.endDayDiff > seg.startDayDiff)
            ? (seg.endDayDiff === 1 ? 'কাল ' : (seg.endDayDiff === 2 ? 'পরশু ' : ''))
            : '';
        const timeRange = (seg.startHour === seg.endHour) ? startStr : `${startStr} – ${endPrefix}${endStr}`;

        const startPrefix = seg.startDayDiff === 0 ? 'আজ ' : (seg.startDayDiff === 1 ? 'কাল ' : 'পরশু ');
        const timePhrase = (seg.startHour === seg.endHour)
            ? `${startPrefix}${startStr}`
            : `${startPrefix}${startStr} থেকে ${endPrefix}${endStr} পর্যন্ত`;

        const maxSkyCode = Math.max(...seg.codes.filter(c => c <= 3), 0);
        let cloudState = avgCloud < 15
            ? 'পরিষ্কার'
            : (avgCloud < 40 ? 'প্রায় পরিষ্কার' : (avgCloud < 75 ? 'আংশিক মেঘলা' : 'মেঘাচ্ছন্ন'));
        if (peakInfo.severity === 0 && maxSkyCode === 0 && avgCloud >= 40) {
            cloudState = 'প্রায় পরিষ্কার';
        } else if (peakInfo.severity === 0 && maxSkyCode === 1 && avgCloud >= 75) {
            cloudState = 'আংশিক মেঘলা';
        }

        const tempRangeStr = minTemp === maxTemp
            ? `${toBanglaNumber(minTemp)}°C`
            : `${toBanglaNumber(minTemp)}° থেকে ${toBanglaNumber(maxTemp)}°C`;
        const tempPhrase = minTemp === maxTemp
            ? `তাপমাত্রা থাকবে প্রায় ${toBanglaNumber(maxTemp)} ডিগ্রি সেলসিয়াস`
            : `তাপমাত্রা ${toBanglaNumber(minTemp)} থেকে ${toBanglaNumber(maxTemp)} ডিগ্রি সেলসিয়াসের মধ্যে থাকবে`;
        const feelsStr = (maxFeels >= maxTemp + 3) ? ` (অনুভূত ${toBanglaNumber(maxFeels)}°C)` : '';

        // সক্রিয় বৃষ্টির ঘণ্টাগুলো চিহ্নিত করা
        const activeRainIndices = [];
        for (let j = 0; j < seg.hours.length; j++) {
            const hInfo = classifyWeather({
                code: seg.codes[j], precipMmH: seg.precips[j], prob: seg.probs[j], cloud: seg.clouds[j], isNight: seg.isNights[j],
                windSpeed: seg.winds[j], windGust: seg.gusts[j], hour: seg.hours[j]
            });
            if (hInfo.isRaining) activeRainIndices.push(j);
        }

        let rainDescHtml = '';
        let spokenRain = '';

        if (peakInfo.tier === 'severe_gale' || peakInfo.tier === 'gale') {
            anySevereWind = true;
            if (maxPrecip >= 0.4) anySignificantRain = true;
            const peakH = seg.hours[peakIdx];
            const gustNote = maxGust >= 50 ? ` (দমকা হাওয়া ${toBanglaNumber(Math.round(maxGust))} কি.মি./ঘণ্টা পর্যন্ত)` : '';
            rainDescHtml = `বিশেষ করে <strong>${formatHourBanglaPossessive(peakH)} দিকে ${peakInfo.alertLabel}</strong> বয়ে যেতে পারে${gustNote}।`;
            spokenRain = `বিশেষ করে ${formatHourBanglaPossessive(peakH)} দিকে ${peakInfo.alertLabel} বয়ে যাওয়ার আশঙ্কা রয়েছে`;
        } else if (peakInfo.severity >= 5) {
            anySignificantRain = true;
            const peakH = seg.hours[peakIdx];
            const precipNote = maxPrecip >= 0.1 ? ` (আনুমানিক ${toBanglaNumber(maxPrecip.toFixed(1))} মি.মি.)` : '';
            const genLabel = typeof toBengaliGenitive === 'function' ? toBengaliGenitive(peakInfo.alertLabel) : (peakInfo.alertLabel + 'র');
            rainDescHtml = `বিশেষ করে <strong>${formatHourBanglaPossessive(peakH)} দিকে</strong> ${genLabel} আশঙ্কা রয়েছে${precipNote}।`;
            spokenRain = `বিশেষ করে ${formatHourBanglaPossessive(peakH)} দিকে ${genLabel} আশঙ্কা রয়েছে`;
        } else if (peakInfo.severity >= 1 && (peakInfo.severity >= 2 || maxProb >= 25 || maxPrecip >= 0.4)) {
            if (peakInfo.severity >= 2 || maxProb >= 50) anySignificantRain = true;
            const intensity = peakInfo.alertLabel;
            const genIntensity = typeof toBengaliGenitive === 'function' ? toBengaliGenitive(intensity) : (intensity + 'র');
            const precipNote = maxPrecip >= 0.4 ? ` (সর্বোচ্চ ${toBanglaNumber(maxPrecip.toFixed(1))} মি.মি.)` : '';
            const probClause = maxProb >= 55 ? 'সম্ভাবনা বেশি' : 'হালকা সম্ভাবনা রয়েছে';

            if (activeRainIndices.length > 0 && activeRainIndices.length < seg.hours.length) {
                const firstH = seg.hours[activeRainIndices[0]];
                const lastH = seg.hours[activeRainIndices[activeRainIndices.length - 1]];
                const rangeStr = firstH === lastH
                    ? `${formatHourBanglaPossessive(firstH)} দিকে`
                    : `${formatHourBangla(firstH)} থেকে ${formatHourBanglaPossessive(lastH)} মধ্যে`;

                if (activeRainIndices[0] >= 2) {
                    rainDescHtml = `প্রথমভাগে আবহাওয়া শুষ্ক থাকলেও, <strong>${rangeStr} ${genIntensity}</strong> ${probClause}${precipNote}।`;
                    spokenRain = `প্রথমভাগে আবহাওয়া শুষ্ক থাকলেও, ${rangeStr} ${genIntensity} ${probClause}`;
                } else if (activeRainIndices[activeRainIndices.length - 1] <= seg.hours.length - 3) {
                    rainDescHtml = `<strong>${rangeStr} ${intensity}</strong> হতে পারে${precipNote}, পরবর্তীতে বৃষ্টি কমে আসবে।`;
                    spokenRain = `${rangeStr} ${intensity} হতে পারে, পরবর্তীতে বৃষ্টি কমে আসবে`;
                } else {
                    rainDescHtml = `বিশেষ করে <strong>${rangeStr} ${intensity}</strong> হতে পারে${precipNote}।`;
                    spokenRain = `বিশেষ করে ${rangeStr} ${intensity} হতে পারে`;
                }
            } else {
                // ১–২ ঘণ্টার ছোট স্লটে (যেমন ভোর ৫:৩০) কখনো "রাতজুড়ে" বলা হবে না!
                const spanLabel = seg.hours.length <= 2
                    ? `${formatHourBanglaPossessive(seg.startHour)} দিকে`
                    : (isNightSegment ? 'রাতজুড়ে থেমে থেমে' : 'মাঝে মাঝে');
                rainDescHtml = `${spanLabel} <strong>${intensity}</strong> হতে পারে${precipNote}।`;
                spokenRain = `${spanLabel} ${intensity} হতে পারে`;
            }
        } else if (maxProb >= 50) {
            anySignificantRain = true;
            rainDescHtml = `বৃষ্টির সম্ভাবনা রয়েছে (সর্বোচ্চ ${toBanglaNumber(maxProb)}%), তবে এখনো ভারী বৃষ্টিপাতের নিশ্চিত আভাস নেই।`;
            spokenRain = `বৃষ্টির সম্ভাবনা রয়েছে প্রায় ${toBanglaNumber(maxProb)} শতাংশ, তবে এখনো ভারী বর্ষণের নিশ্চিত আভাস নেই`;
        } else if (maxProb >= 30) {
            rainDescHtml = 'সামান্য বৃষ্টির সম্ভাবনা থাকলেও আবহাওয়া মূলত শুষ্ক থাকবে।';
            spokenRain = 'সামান্য বৃষ্টির সম্ভাবনা থাকলেও, আবহাওয়া মূলত শুষ্ক থাকবে';
        } else {
            rainDescHtml = 'বৃষ্টির সম্ভাবনা নেই। আবহাওয়া শুষ্ক থাকবে।';
            spokenRain = 'বৃষ্টির সম্ভাবনা নেই, আবহাওয়া মূলত শুষ্ক থাকবে';
        }

        const hasDenseFog = peakInfo.severity === 0 && denseFogHoursCount > 0;
        const hasMistOnly = peakInfo.severity === 0 && !hasDenseFog && mistyHoursCount > 0;
        const mostlyFoggy = (denseFogHoursCount + mistyHoursCount) >= Math.ceil(seg.hours.length / 2);

        const hasRealRainCard = peakInfo.severity >= 2 || (peakInfo.severity === 1 && (maxProb >= 25 || maxPrecip >= 0.4));
        const cardIcon = hasRealRainCard
            ? peakInfo.emoji
            : ((hasDenseFog || mostlyFoggy) ? '🌫️' : (isNightSegment ? (avgCloud >= 40 ? '☁️' : '🌙') : (avgCloud < 15 ? '☀️' : (avgCloud < 40 ? '🌤️' : (avgCloud < 75 ? '⛅' : '☁️')))));

        let fogSuffix = '';
        let spokenFog = '';
        if (hasDenseFog) {
            fogSuffix = ' <strong>ঘন কুয়াশা</strong> থাকতে পারে, চলাচলে সতর্ক থাকুন।';
            spokenFog = '। পাশাপাশি ঘন কুয়াশা থাকতে পারে';
        } else if (hasMistOnly) {
            const isMorningSlot = seg.groupKey.includes('morning') || seg.groupKey.includes('predawn');
            fogSuffix = isNightSegment
                ? ' ভোরের দিকে হালকা কুয়াশা থাকতে পারে।'
                : (isMorningSlot ? ' সকালের প্রথমভাগে হালকা কুয়াশা থাকতে পারে।' : ' হালকা কুয়াশা থাকতে পারে।');
            spokenFog = '। পাশাপাশি হালকা কুয়াশা থাকতে পারে';
        }

        const cardTextHtml = `${rainDescHtml}${fogSuffix} আকাশ মূলত ${cloudState} থাকবে, তাপমাত্রা ${tempRangeStr}${feelsStr}।`;

        segmentCardsHtml += `
            <div class="forecast-segment-card">
                <div class="segment-header">
                    <span class="segment-icon">${cardIcon}</span>
                    <span class="segment-title">${safeEscapeHtml(seg.title)} (${timeRange})</span>
                </div>
                <div class="segment-desc">${cardTextHtml}</div>
            </div>
        `;

        // সংবাদপাঠকের মতো স্বাভাবিক বিরতি (কমা + দাঁড়ি সমন্বয়ে স্পষ্ট উপস্থাপনা)
        spokenSegments.push(`${timePhrase} আকাশ মূলত ${cloudState} থাকবে, এবং ${tempPhrase}। এ সময় ${spokenRain}${spokenFog}।`);
    });

    const locHeading = locationName.endsWith('এলাকা')
        ? `${locationName}র`
        : `${locationName} এলাকার`;
    let audioScript = `${locHeading} আগামী ২৪ ঘণ্টার আবহাওয়ার পূর্বাভাস। ${spokenSegments.join(' ')}`;
    if (anySevereWind) {
        audioScript += ' সামগ্রিক পরামর্শ: তীব্র ঝড়ো হাওয়ার আশঙ্কা রয়েছে। নিরাপদ আশ্রয়ে থাকুন।';
    } else if (anySignificantRain) {
        audioScript += ' সামগ্রিক পরামর্শ: বৃষ্টির সময়ে বাইরে বের হলে সাথে ছাতা রাখুন।';
    } else if (maxTemp24 >= 38 || maxFeels24 >= 43) {
        audioScript += ' সামগ্রিক পরামর্শ: তীব্র গরম ও তাপপ্রবাহের আশঙ্কা রয়েছে। প্রচুর পানি পান করুন এবং দুপুরের রোদ এড়িয়ে চলুন।';
    } else if (minTemp24 <= 10 && anyDenseFog) {
        audioScript += ' সামগ্রিক পরামর্শ: তীব্র শীত ও ঘন কুয়াশা থাকতে পারে। পর্যাপ্ত গরম কাপড় পরুন এবং চলাচলে সতর্ক থাকুন।';
    } else if (minTemp24 <= 10) {
        audioScript += ' সামগ্রিক পরামর্শ: তীব্র শীত ও শৈত্যপ্রবাহের আশঙ্কা রয়েছে। পর্যাপ্ত গরম কাপড় পরুন।';
    } else if (anyDenseFog) {
        audioScript += ' সামগ্রিক পরামর্শ: ঘন কুয়াশায় দৃশ্যমানতা কম থাকতে পারে। যানবাহন ও চলাচলে সতর্ক থাকুন।';
    } else {
        audioScript += ' সামগ্রিকভাবে আবহাওয়া স্বাভাবিক ও শুষ্ক থাকবে।';
    }

    return {
        cardsHtml: segmentCardsHtml,
        audioScript
    };
}

// ============ Smart Bengali Time-Remaining Text ============
function getSmartTimeText(minutes) {
    const m = Math.round(minutes);
    if (m <= 5) return 'এখনই';
    if (m <= 18) return 'মাত্র ' + toBanglaNumber(m) + ' মিনিটে';
    if (m <= 35) return 'আর ৩০ মিনিটে';
    if (m <= 50) return 'আর ৪৫ মিনিটে';
    if (m <= 75) return 'আর ১ ঘণ্টায়';
    if (m <= 105) return 'আর দেড় ঘণ্টায়';
    return 'আর ' + toBanglaNumber(Math.round(m / 60)) + ' ঘণ্টায়';
}

function getAlertPlaceName() {
    if (!appState.location) return 'আপনার এলাকা';
    return appState.location.area || appState.location.upazila || appState.location.name || 'আপনার এলাকা';
}

// ============ All-Hazard Alert Banner System (Severity-Prioritized!) ============
function checkForRainAlert(data, nowMs = Date.now()) {
    if (!data || !data.hourly) return;

    const banner = document.getElementById('alert-banner');
    const alertIcon = document.getElementById('alert-icon');
    const alertTitle = document.getElementById('alert-title');
    const alertDesc = document.getElementById('alert-desc');
    if (!banner || !alertIcon || !alertTitle || !alertDesc) return;

    const snap = getCurrentWeatherSnapshot(data, nowMs);
    const steps = getUpcomingRainSteps(data, nowMs, 240);
    const locIn = typeof toBengaliLocative === 'function' ? toBengaliLocative(getAlertPlaceName()) : 'আপনার এলাকায়';
    const hazardVerb = (t, m) => typeof getHazardVerb === 'function' ? getHazardVerb(t, m) : (m === 'ongoing' ? 'হচ্ছে' : 'হতে পারে');

    let firstRainStep = null;
    let peakRainStep = null;
    let firstThunderStep = null;
    let firstSevereWindStep = null;

    for (const st of steps) {
        if (st.code >= 95 && !firstThunderStep) {
            firstThunderStep = st;
        }
        if (isAlertWorthyWind(st) && !firstSevereWindStep) {
            firstSevereWindStep = st;
        }
        if (isAlertWorthyRain(st)) {
            if (!firstRainStep) firstRainStep = st;
            if (!peakRainStep || st.info.severity > peakRainStep.info.severity ||
                (st.info.severity === peakRainStep.info.severity && st.precipMmH > peakRainStep.precipMmH)) {
                peakRainStep = st;
            }
        }
    }

    let level = null;
    let iconText = '';
    let titleText = '';
    let descText = '';
    let message = '';

    // ১. এখনই সর্বোচ্চ বিপদ (বজ্রঝড় / ঘূর্ণিঝড় বাতাস — severity 5)
    if (snap.info.severity >= 5) {
        level = 'high';
        iconText = snap.info.emoji || '⛈️';
        const isSevereGale = snap.info.tier === 'severe_gale';
        titleText = isSevereGale ? '🌪️ তীব্র ঝড়ো হাওয়া চলছে!' : '⚡ বজ্রঝড় চলছে!';
        const spokenHazard = isSevereGale ? snap.info.alertLabel : snap.info.desc;
        const ongoingVerb = hazardVerb(snap.info.tier, 'ongoing');
        descText = `বর্তমানে ${locIn} ${spokenHazard} ${ongoingVerb}। নিরাপদ আশ্রয়ে থাকুন।`;
        message = `সতর্কতা! বর্তমানে ${locIn} ${spokenHazard} ${ongoingVerb}। এখনই নিরাপদ আশ্রয়ে থাকুন।`;
    }
    // ২. আসন্ন প্রাণঘাতী বজ্রঝড়/শিলাবৃষ্টি (চলমান মাঝারি বৃষ্টি থাকলেও এটিকে কখনো ঢেকে দেওয়া যাবে না!)
    else if (firstThunderStep) {
        level = 'high';
        iconText = '⛈️';
        titleText = firstThunderStep.code === 96 || firstThunderStep.code === 99 ? '⚡ বজ্র ও শিলাবৃষ্টি সতর্কতা!' : '⚡ বজ্রঝড় সতর্কতা';
        const timeText = getSmartTimeText(firstThunderStep.diffMin);
        const precipNote = firstThunderStep.precipMmH >= 0.5 ? ` (আনুমানিক ${toBanglaNumber(firstThunderStep.precipMmH.toFixed(1))} মি.মি.)` : '';
        const ongoingPrefix = snap.info.isRaining ? 'বর্তমানে বৃষ্টি চলছে, তবে ' : '';
        descText = `${ongoingPrefix}${timeText} ${locIn} ${firstThunderStep.info.alertLabel} হতে পারে${precipNote}। নিরাপদ আশ্রয়ে থাকুন।`;
        message = `সতর্কতা! ${ongoingPrefix}${timeText} ${locIn} ${firstThunderStep.info.alertLabel} হতে পারে! নিরাপদ আশ্রয়ে থাকুন।`;
    }
    // ৩. এখনই ভারী বৃষ্টি বা ঝড়ো হাওয়া (severity 4)
    else if (snap.info.severity >= 4) {
        level = 'high';
        iconText = snap.info.emoji || '🌧️';
        titleText = `🔴 ${snap.info.shortDesc} চলছে`;
        if (snap.info.tier === 'gale') {
            const gustText = Math.round(Math.max(snap.windSpeed, snap.windGust));
            descText = `বর্তমানে ${locIn} ${snap.info.desc} বয়ে যাচ্ছে (বেগ প্রায় ${toBanglaNumber(gustText)} কি.মি./ঘণ্টা)। নিরাপদ আশ্রয়ে থাকুন।`;
            message = `সতর্কতা! বর্তমানে ${locIn} ${snap.info.desc} বয়ে যাচ্ছে। নিরাপদ আশ্রয়ে থাকুন।`;
        } else {
            descText = `বর্তমানে ${locIn} ${snap.info.desc} হচ্ছে (প্রায় ${toBanglaNumber(snap.precipRateMmH.toFixed(1))} মি.মি./ঘণ্টা)। নিরাপদে থাকুন।`;
            message = `সতর্কতা! বর্তমানে ${locIn} ${snap.info.desc} হচ্ছে। জরুরি প্রয়োজন ছাড়া বাইরে বের হবেন না।`;
        }
    }
    // ৪. আসন্ন ঝড়ো হাওয়া / কালবৈশাখী / ঘূর্ণিঝড় বাতাস
    else if (firstSevereWindStep) {
        level = 'high';
        iconText = '🌪️';
        titleText = '🔴 ঝড়ো হাওয়ার সতর্কতা';
        const timeText = getSmartTimeText(firstSevereWindStep.diffMin);
        const maxSpd = Math.round(Math.max(firstSevereWindStep.windSpeed, firstSevereWindStep.windGust));
        descText = `${timeText} ${locIn} তীব্র ঝড়ো হাওয়া বয়ে যেতে পারে (দমকা বেগ ~${toBanglaNumber(maxSpd)} কি.মি./ঘণ্টা)। নিরাপদ আশ্রয়ে থাকুন।`;
        message = `সতর্কতা! ${timeText} ${locIn} তীব্র ঝড়ো হাওয়া বয়ে যেতে পারে! নিরাপদ আশ্রয়ে থাকুন।`;
    }
    // ৫. আসন্ন ভারী/অতি ভারী বৃষ্টি (চলমান মাঝারি বৃষ্টি থাকলেও সামনে ভারী বৃষ্টি হলে জানাবে)
    else if (peakRainStep && peakRainStep.info.severity >= 4) {
        level = 'high';
        iconText = '🌧️';
        const genShort = typeof toBengaliGenitive === 'function' ? toBengaliGenitive(peakRainStep.info.shortDesc) : (peakRainStep.info.shortDesc + 'র');
        titleText = `🔴 ${genShort} সতর্কতা`;
        const startText = getSmartTimeText((firstRainStep || peakRainStep).diffMin);
        if (snap.info.isRaining) {
            descText = `বর্তমানে বৃষ্টি চলছে, এবং ${getSmartTimeText(peakRainStep.diffMin)} ${locIn} ${peakRainStep.info.alertLabel} (${toBanglaNumber(peakRainStep.precipMmH.toFixed(1))} মি.মি.) হতে পারে।`;
            message = `সতর্কতা! বর্তমানে বৃষ্টি চলছে, এবং ${getSmartTimeText(peakRainStep.diffMin)} ${locIn} ${peakRainStep.info.alertLabel} হতে পারে। নিরাপদে থাকুন।`;
        } else if (firstRainStep && peakRainStep !== firstRainStep && peakRainStep.precipMmH > firstRainStep.precipMmH + 1.5) {
            descText = `${startText} ${locIn} ${firstRainStep.info.alertLabel} শুরু হয়ে পরে ${peakRainStep.info.alertLabel} (${toBanglaNumber(peakRainStep.precipMmH.toFixed(1))} মি.মি.) পর্যন্ত বাড়তে পারে।`;
            message = `সতর্কতা! ${startText} ${locIn} ${firstRainStep.info.alertLabel} শুরু হয়ে, পরে ${peakRainStep.info.alertLabel} পর্যন্ত বাড়তে পারে। ছাতা সাথে রাখুন।`;
        } else {
            descText = `${startText} ${locIn} ${peakRainStep.info.alertLabel} শুরু হতে পারে (আনুমানিক ${toBanglaNumber(peakRainStep.precipMmH.toFixed(1))} মি.মি.)।`;
            message = `সতর্কতা! ${startText} ${locIn} ${peakRainStep.info.alertLabel} শুরু হতে পারে। জরুরি প্রয়োজন ছাড়া বাইরে বের হবেন না।`;
        }
    }
    // ৬. এখনই মাঝারি বৃষ্টি চলমান
    else if (snap.info.severity >= 3) {
        level = 'medium';
        iconText = '🌧️';
        titleText = '🟡 বৃষ্টি চলছে';
        descText = `বর্তমানে ${locIn} ${snap.info.desc} হচ্ছে (${toBanglaNumber(snap.precipRateMmH.toFixed(1))} মি.মি./ঘণ্টা)। বাইরে গেলে ছাতা নিন।`;
        message = `বর্তমানে ${locIn} ${snap.info.desc} হচ্ছে। বাইরে বের হলে ছাতা সাথে রাখুন।`;
    }
    // ৭. আসন্ন হালকা/মাঝারি বৃষ্টি (বৃষ্টি শুরুর সময়!)
    else if (firstRainStep && peakRainStep) {
        const startText = getSmartTimeText(firstRainStep.diffMin);
        const upVerb = hazardVerb(firstRainStep.info.tier, 'upcoming');
        level = 'medium';
        iconText = '🌦️';
        titleText = '🟡 বৃষ্টির সতর্কতা';
        descText = `${startText} ${locIn} ${firstRainStep.info.alertLabel} ${upVerb} (আনুমানিক ${toBanglaNumber(firstRainStep.precipMmH.toFixed(1))} মি.মি.)।`;
        message = `${startText} ${locIn} ${firstRainStep.info.alertLabel} ${upVerb}। বাইরে বের হলে ছাতা সাথে রাখুন।`;
    }
    // ৮. চরম তাপপ্রবাহ / শৈত্যপ্রবাহ / ঘন কুয়াশা সতর্কতা (বৃষ্টি না থাকলেও)
    else if ((snap.temp !== null && snap.temp >= 40) || (snap.feelsLike !== null && snap.feelsLike >= 44)) {
        level = 'high';
        iconText = '🌡️';
        titleText = '🔥 তীব্র তাপপ্রবাহ সতর্কতা';
        descText = `বর্তমানে ${locIn} তাপমাত্রা ${toBanglaNumber(Math.round(snap.temp ?? 40))}°C (অনুভূত ${toBanglaNumber(Math.round(snap.feelsLike ?? snap.temp ?? 44))}°C)। প্রচুর পানি পান করুন এবং রোদ এড়িয়ে চলুন।`;
        message = `সতর্কতা! বর্তমানে ${locIn} তীব্র তাপপ্রবাহ চলছে। প্রচুর পানি পান করুন এবং সরাসরি রোদ এড়িয়ে চলুন।`;
    } else if ((snap.temp !== null && snap.temp <= 10) || snap.info.fogLevel >= 2) {
        level = 'medium';
        iconText = snap.info.fogLevel >= 2 ? '🌫️' : '❄️';
        titleText = (snap.temp !== null && snap.temp <= 10) ? '❄️ শৈত্যপ্রবাহ সতর্কতা' : '🌫️ ঘন কুয়াশা সতর্কতা';
        descText = (snap.temp !== null && snap.temp <= 10)
            ? `বর্তমানে ${locIn} তাপমাত্রা ${toBanglaNumber(Math.round(snap.temp))}°C${snap.info.fogLevel >= 2 ? ' এবং ঘন কুয়াশা রয়েছে' : ''}। গরম কাপড় পরুন ও সাবধানে চলাচল করুন।`
            : `বর্তমানে ${locIn} ঘন কুয়াশায় দৃশ্যমানতা অনেক কম। যানবাহন ও চলাচলে বিশেষ সতর্কতা অবলম্বন করুন।`;
        message = descText;
    }

    if (level) {
        alertIcon.textContent = iconText;
        alertTitle.textContent = titleText;
        alertDesc.textContent = descText;
        banner.className = 'alert-banner alert-' + level;
        banner.classList.remove('hidden');
        appState.currentAlertMessage = message;
    } else {
        banner.classList.add('hidden');
        appState.currentAlertMessage = '';
    }
    appState.lastAlertLevel = level;
}

// ============ Timed Alerts (15/30/60 min — Timestamp Dedup + Natural Bengali Newsreader!) ============
function checkTimedAlerts(data, nowMs = Date.now()) {
    if (!data || !data.hourly) return;
    if (!appState.alertsGiven || typeof appState.alertsGiven !== 'object') {
        appState.alertsGiven = {};
    }

    // ১৮ ঘণ্টার বেশি পুরনো এলার্ট ফ্ল্যাগ পরিষ্কার (মধ্যরাত ২৩:৩০ -> ০০:৩০ কী কখনোই মুছে যাবে না!)
    let mutated = false;
    Object.entries(appState.alertsGiven).forEach(([k, v]) => {
        const ts = typeof v === 'number' ? v : 0;
        if (ts === 0 || (nowMs - ts) > 18 * 3600000) {
            delete appState.alertsGiven[k];
            mutated = true;
        }
    });

    const steps = getUpcomingRainSteps(data, nowMs, 80);
    const locIn = typeof toBengaliLocative === 'function' ? toBengaliLocative(getAlertPlaceName()) : 'আপনার এলাকায়';

    for (const st of steps) {
        if (st.diffMin < 5) continue;
        if (st.diffMin > 75) break;
        if (!isAlertWorthyRain(st) && !isAlertWorthyWind(st)) continue;

        const rainType = st.info.alertLabel;
        const verb = typeof getHazardVerb === 'function' ? getHazardVerb(st.info.tier, 'upcoming') : 'শুরু হতে পারে';
        const isSevereHazard = st.code >= 95 || isAlertWorthyWind(st);
        const timePoss = formatHourBanglaPossessive(st.hour);
        const slotKey = `${st.dateKey}_${st.hour}`;

        // ৬০ মিনিট আগে (৪৫–৭৫ মি.)
        if (appState.alertSettings.alert60 && st.diffMin >= 45 && st.diffMin <= 75) {
            const key = `60_${slotKey}`;
            if (!appState.alertsGiven[key]) {
                appState.alertsGiven[key] = nowMs;
                mutated = true;
                const advice = isSevereHazard
                    ? 'নিরাপদ আশ্রয়ে থাকুন।'
                    : 'বাইরে গেলে ছাতা সাথে রাখুন এবং সতর্ক থাকুন।';
                triggerTimedAlert(`${timePoss} দিকে, আর প্রায় ১ ঘণ্টার মধ্যে ${locIn} ${rainType} ${verb}। ${advice}`, isSevereHazard ? 'high' : 'medium');
            }
            break;
        }

        // ৩০ মিনিট আগে (২২–৪৪ মি.)
        if (appState.alertSettings.alert30 && st.diffMin >= 22 && st.diffMin < 45) {
            const key = `30_${slotKey}`;
            if (!appState.alertsGiven[key]) {
                appState.alertsGiven[key] = nowMs;
                mutated = true;
                triggerTimedAlert(`সতর্কতা! আর ৩০ মিনিটে ${locIn} ${rainType} ${verb}। বাইরে থাকলে নিরাপদ আশ্রয় নিন।`, 'high');
            }
            break;
        }

        // ১৫ মিনিট আগে (৫–২১ মি.)
        if (appState.alertSettings.alert15 && st.diffMin >= 5 && st.diffMin < 22) {
            const key = `15_${slotKey}`;
            if (!appState.alertsGiven[key]) {
                appState.alertsGiven[key] = nowMs;
                mutated = true;
                triggerTimedAlert(`জরুরি সতর্কতা! আর মাত্র ১৫ মিনিটে ${locIn} ${rainType} ${verb}! এখনই নিরাপদ স্থানে থাকুন।`, 'high');
            }
            break;
        }
    }

    if (mutated) {
        try {
            localStorage.setItem('jhori_alerts_given', JSON.stringify(appState.alertsGiven));
        } catch (e) {}
    }
}

function triggerTimedAlert(message, level) {
    sendBrowserNotification('ঝড়ি এলার্ট', message);
    if (appState.audioEnabled) speakBangla(message, { userTriggered: false });

    const alertIcon = document.getElementById('alert-icon');
    const alertTitle = document.getElementById('alert-title');
    const alertDesc = document.getElementById('alert-desc');
    const banner = document.getElementById('alert-banner');

    if (alertIcon) alertIcon.textContent = level === 'high' ? '🚨' : '⚠️';
    if (alertTitle) alertTitle.textContent = level === 'high' ? '🔴 জরুরি এলার্ট!' : '🟡 সতর্কতা';
    if (alertDesc) alertDesc.textContent = message;
    if (banner) {
        banner.className = 'alert-banner alert-' + level;
        banner.classList.remove('hidden');
    }
    appState.currentAlertMessage = message;
    appState.lastAlertSpoken = Date.now();
}

// ============ Bengali TTS (Newsreader Punctuation, Hang-Watchdog & WebView-Resilient) ============
let cachedVoices = [];
let speechWatchdog = null;
let audioLoadWatchdog = null;
let webAudioUnlocked = false;

function unlockWebAudioOnce() {
    if (webAudioUnlocked) return;
    webAudioUnlocked = true;
    try {
        let player = document.getElementById('tts-player');
        if (!player) {
            player = document.createElement('audio');
            player.id = 'tts-player';
            player.style.display = 'none';
            document.body.appendChild(player);
        }
        player.muted = true;
        const p = player.play();
        if (p && typeof p.then === 'function') {
            p.then(() => { player.pause(); player.muted = false; }).catch(() => { player.muted = false; });
        } else {
            player.muted = false;
        }
    } catch (e) {}
}

if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('pointerdown', unlockWebAudioOnce, { once: true, passive: true });
    document.addEventListener('keydown', unlockWebAudioOnce, { once: true, passive: true });
}

function preloadVoices() {
    if ('speechSynthesis' in window) {
        cachedVoices = window.speechSynthesis.getVoices();
        if (cachedVoices.length === 0) {
            window.speechSynthesis.onvoiceschanged = () => {
                cachedVoices = window.speechSynthesis.getVoices();
            };
        }
    }
}
preloadVoices();

// প্রাকৃতিক সংবাদপাঠকের মতো দাঁড়ি (।), কমা (,), বিস্ময় (!), প্রশ্ন (?) বজায় রেখে স্যানিটাইজ
function sanitizeTextForTTS(text) {
    if (!text) return '';
    return String(text)
        .replace(/<[^>]+>/g, ' ') // HTML ট্যাগ নিরাপদে সরানো
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]/gu, '') // ইমোজি বাদ
        .replace(/(^|[\s(])-([০-৯\d]+)/g, '$1মাইনাস $2') // শূন্যের নিচের তাপমাত্রা (-৬°C -> মাইনাস ৬ ডিগ্রি)
        .replace(/([০-৯\d]+)\.([০-৯\d]+)/g, '$1 দশমিক $2') // দশমিক সংখ্যা (২.৫ -> ২ দশমিক ৫)
        .replace(/([০-৯\d]+)টা\s*[-–—]?\s*র\s+দিকে/g, '$1টার দিকে')
        .replace(/([০-৯\d]+)টা\s*[-–—]?\s*র\s+মধ্যে/g, '$1টার মধ্যে')
        .replace(/([০-৯\d]+)টা\s*[-–—]?\s*র\b/g, '$1টার')
        .replace(/ঘন্টা/g, 'ঘণ্টা')
        .replace(/মি\.মি\.\/ঘণ্টা/g, 'মিলিমিটার প্রতি ঘণ্টা')
        .replace(/কি\.মি\.\/ঘণ্টা/g, 'কিলোমিটার প্রতি ঘণ্টা')
        .replace(/মি\.মি\./g, 'মিলিমিটার')
        .replace(/কি\.মি\./g, 'কিলোমিটার')
        .replace(/°C/g, ' ডিগ্রি সেলসিয়াস')
        .replace(/°/g, ' ডিগ্রি')
        .replace(/(ডিগ্রি\s+){2,}/g, 'ডিগ্রি ')
        .replace(/\s*\/\s*/g, ' অথবা ')
        .replace(/\(([^)]+)\)/g, ', $1, ')
        .replace(/[*#_~`\[\]]/g, '')
        .replace(/[–—]/g, ', ')
        .replace(/:\s*/g, ', ')
        .replace(/,\s*,+/g, ', ')
        .replace(/,\s*([।!?])/g, '$1')
        .replace(/\s+([।,!?])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

// দাঁড়ি (।), কমা (,), !, ? অক্ষুণ্ণ রাখা যাতে বাংলা TTS-এ মানুষের মতো বিরতি ও স্বরভঙ্গি বজায় থাকে
function cleanTextForTTS(text) {
    if (!text) return '';
    return String(text)
        .replace(/[()\[\]]/g, ' ')
        .replace(/[–—]/g, ', ')
        .replace(/,\s*([।!?])/g, '$1')
        .replace(/\s+([।,!?])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

let audioFallbackAttempted = false;

function speakBangla(text, { userTriggered = true } = {}) {
    if (!text) return;
    if (!userTriggered && !appState.audioEnabled) return;

    if (appState.isSpeaking) {
        stopSpeaking();
    }

    audioFallbackAttempted = false;
    const cleanText = sanitizeTextForTTS(text);
    const chunks = splitTextForTTS(cleanText, 110);
    if (!chunks || chunks.length === 0) return;

    appState.audioQueue = chunks;
    appState.isSpeaking = true;
    updateSpeakingUI(true);

    playAudioStreamChunk(0);
}

// প্রতিটি বাক্যের দাঁড়ি (।), ! ও ? অক্ষুণ্ণ রেখে নিরাপদ <= ১১০ অক্ষরের বাংলা চাঙ্ক তৈরি
function splitTextForTTS(text, maxLen = 110) {
    if (!text) return [];
    const rawSentences = (text.match(/[^।!?\n]+[।!?]?/g) || [])
        .map(s => cleanTextForTTS(s))
        .filter(s => s.length > 0);
    const chunks = [];
    let current = '';

    for (const sentence of rawSentences) {
        if ((current ? current + ' ' + sentence : sentence).length <= maxLen) {
            current = current ? current + ' ' + sentence : sentence;
        } else {
            if (current) chunks.push(current);
            if (sentence.length <= maxLen) {
                current = sentence;
            } else {
                // খুব লম্বা বাক্য হলে কমার (,) বিরতিতে ভাগ করা (কমা অক্ষুণ্ণ রেখে)
                const subparts = (sentence.match(/[^,،]+[,،]?/g) || [])
                    .map(p => p.trim())
                    .filter(p => p.length > 0);
                let subCurrent = '';
                for (const sub of subparts) {
                    if ((subCurrent ? subCurrent + ' ' + sub : sub).length <= maxLen) {
                        subCurrent = subCurrent ? subCurrent + ' ' + sub : sub;
                    } else {
                        if (subCurrent) chunks.push(subCurrent);
                        subCurrent = sub;
                    }
                }
                current = subCurrent || '';
            }
        }
    }
    if (current) chunks.push(current);
    return chunks.filter(c => c.trim().length > 0);
}

function playAudioStreamChunk(index) {
    if (audioLoadWatchdog) {
        clearTimeout(audioLoadWatchdog);
        audioLoadWatchdog = null;
    }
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
    player.muted = false;
    player.setAttribute('referrerpolicy', 'no-referrer');
    player.src = audioUrl;

    let advanceCalled = false;
    let startedPlaying = false;

    const clearWatchdog = () => {
        if (audioLoadWatchdog) {
            clearTimeout(audioLoadWatchdog);
            audioLoadWatchdog = null;
        }
    };

    const advance = () => {
        if (advanceCalled) return;
        advanceCalled = true;
        clearWatchdog();
        playAudioStreamChunk(index + 1);
    };

    const triggerFallback = () => {
        if (advanceCalled) return;
        clearWatchdog();
        try { player.pause(); player.removeAttribute('src'); } catch (e) {}
        if (!audioFallbackAttempted && 'speechSynthesis' in window) {
            audioFallbackAttempted = true;
            advanceCalled = true;
            browserSpeak(appState.audioQueue.slice(index).join(' '));
        } else {
            advance();
        }
    };

    player.onplaying = () => {
        startedPlaying = true;
        clearWatchdog();
    };
    player.onended = advance;
    player.onerror = triggerFallback;

    // ৬ সেকেন্ডের মধ্যে অডিও চালু না হলে (স্লো নেট/TTS হ্যাং) অটোমেটিক ব্রাউজার TTS ফলব্যাক!
    audioLoadWatchdog = setTimeout(() => {
        if (!startedPlaying && !advanceCalled && appState.isSpeaking) {
            console.warn('Google TTS audio load timed out (6s) — switching to Web Speech fallback');
            triggerFallback();
        }
    }, 6000);

    const playPromise = player.play();
    if (playPromise !== undefined) {
        playPromise.catch(err => {
            console.warn('Audio stream fallback:', err.message || err);
            triggerFallback();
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
    if (speechWatchdog) {
        clearTimeout(speechWatchdog);
        speechWatchdog = null;
    }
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
        cachedVoices.find(v => v.lang && v.lang.startsWith('bn')) ||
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

    let started = false;
    // Android WebView-তে অনেক সময় speechSynthesis নীরবে আটকে থাকে — ওয়াচডগ টাইমার বাটন ফ্রি করবে
    speechWatchdog = setTimeout(() => {
        if (!started && appState.isSpeaking) {
            console.warn('SpeechSynthesis watchdog triggered — resetting UI state');
            stopSpeaking();
        }
    }, 5000);

    utterance.onstart = () => {
        started = true;
        if (speechWatchdog) {
            clearTimeout(speechWatchdog);
            speechWatchdog = null;
        }
        appState.isSpeaking = true;
        updateSpeakingUI(true);
    };

    utterance.onend = () => {
        if (speechWatchdog) {
            clearTimeout(speechWatchdog);
            speechWatchdog = null;
        }
        browserSpeakChunk(chunks, index + 1);
    };

    utterance.onerror = (e) => {
        if (speechWatchdog) {
            clearTimeout(speechWatchdog);
            speechWatchdog = null;
        }
        if (e.error === 'not-allowed' || e.error === 'canceled' || e.error === 'interrupted') {
            stopSpeaking();
            return;
        }
        browserSpeakChunk(chunks, index + 1);
    };

    try {
        window.speechSynthesis.speak(utterance);
    } catch (err) {
        stopSpeaking();
    }
}

function stopSpeaking() {
    if (speechWatchdog) {
        clearTimeout(speechWatchdog);
        speechWatchdog = null;
    }
    if (audioLoadWatchdog) {
        clearTimeout(audioLoadWatchdog);
        audioLoadWatchdog = null;
    }
    if (appState.currentAudio) {
        appState.currentAudio.onplaying = null;
        appState.currentAudio.onended = null;
        appState.currentAudio.onerror = null;
        appState.currentAudio.pause();
        appState.currentAudio.currentTime = 0;
        appState.currentAudio.removeAttribute('src');
        appState.currentAudio = null;
    }
    const domPlayer = document.getElementById('tts-player');
    if (domPlayer) {
        domPlayer.onplaying = null;
        domPlayer.onended = null;
        domPlayer.onerror = null;
        domPlayer.pause();
        domPlayer.currentTime = 0;
        domPlayer.removeAttribute('src');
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
        btn.classList.toggle('speaking', !!speaking);
    });
}

function speakCurrentAlert() {
    if (appState.currentAlertMessage) {
        if (appState.isSpeaking) {
            stopSpeaking();
            return;
        }
        speakBangla(appState.currentAlertMessage, { userTriggered: true });
    }
}

function speakForecast() {
    if (appState.isSpeaking) {
        stopSpeaking();
        return;
    }

    if (!appState.detailedForecastAudio && appState.weatherData && appState.weatherData.hourly) {
        const startIdx = Math.max(0, findCurrentHourIndex(appState.weatherData.hourly, Date.now()));
        const res = generateIntelligent24HourForecast(appState.weatherData.hourly, startIdx);
        appState.detailedForecastAudio = res.audioScript;
    }

    let textToSpeak = appState.detailedForecastAudio || appState.forecastMessage;
    if (!textToSpeak) {
        const loc = getLocationDisplayName();
        const curDesc = document.getElementById('weather-desc')?.textContent || 'স্বাভাবিক';
        const curTempRaw = (document.getElementById('current-temp')?.textContent || '২৮').replace(/°C|°/g, '').trim();
        textToSpeak = `${loc} এলাকায় বর্তমানে ${curDesc} রয়েছে, তাপমাত্রা প্রায় ${curTempRaw} ডিগ্রি সেলসিয়াস।`;
    }

    if (textToSpeak) {
        speakBangla(textToSpeak, { userTriggered: true });
    }
}

function testAudio() {
    if (appState.isSpeaking) {
        stopSpeaking();
        return;
    }

    if (!appState.detailedForecastAudio && appState.weatherData && appState.weatherData.hourly) {
        const startIdx = Math.max(0, findCurrentHourIndex(appState.weatherData.hourly, Date.now()));
        const res = generateIntelligent24HourForecast(appState.weatherData.hourly, startIdx);
        appState.detailedForecastAudio = res.audioScript;
    }

    const textToSpeak = appState.detailedForecastAudio || `${getLocationDisplayName()} এলাকায় বর্তমানে বৃষ্টির সম্ভাবনা কম।`;
    speakBangla(textToSpeak, { userTriggered: true });
}

function toggleAudio() {
    const toggle = document.getElementById('audio-toggle');
    if (!toggle) return;
    appState.audioEnabled = !!toggle.checked;
    try {
        localStorage.setItem('jhori_audio_enabled', JSON.stringify(appState.audioEnabled));
    } catch (e) {}
    saveToNativePreferences('jhori_native_audio_enabled', appState.audioEnabled ? 'true' : 'false');

    const statusEl = document.getElementById('audio-status-text');
    if (statusEl) {
        statusEl.textContent = appState.audioEnabled ? 'চালু আছে' : 'বন্ধ আছে';
    }
    if (!appState.audioEnabled) stopSpeaking();
}

function updateLastRefresh(nowMs = Date.now()) {
    const parts = safeGetDhakaParts(nowMs);
    const timeStr = parts.minute === 0
        ? formatHourBangla(parts.hour)
        : `${formatHourBangla(parts.hour)} ${toBanglaNumber(parts.minute)} মিনিট`;
    const lastUpRefresh = document.getElementById('last-update');
    if (lastUpRefresh) lastUpRefresh.textContent = 'সর্বশেষ আপডেট: ' + timeStr;
}

// ============ Periodic Check & Single Foreground Visibility Listener ============
function startPeriodicCheck() {
    if (appState.checkInterval) clearInterval(appState.checkInterval);
    appState.checkInterval = setInterval(() => {
        if (appState.location && document.visibilityState === 'visible') {
            fetchWeatherData();
        }
    }, WEATHER_POLL_INTERVAL_MS);
}

function triggerLiveForegroundRefresh() {
    const now = Date.now();
    if (appState.location && (now - appState.lastFetchTime > FOREGROUND_REFRESH_COOLDOWN_MS)) {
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
    setTimeout(() => {
        if (appState.location) {
            syncLocationToSW();
            syncAlertSettingsToSW();
        }
        checkForUpdates();
    }, 2500);

    updateLiveClock();
    setInterval(updateLiveClock, 1000);
});

// ============ Live Clock (Bangladesh Standard Time — Always Accurate!) ============
function updateLiveClock() {
    const parts = safeGetDhakaParts(Date.now());
    const ampm = parts.hour >= 12 ? 'PM' : 'AM';
    const h = parts.hour % 12 || 12;
    const m = parts.minute;
    const s = parts.second;
    const timeStr = `${h}:${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;

    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const dateStr = `${months[parts.month]} ${parts.day}, ${parts.year}`;

    const timeEl = document.getElementById('clock-time');
    const ampmEl = document.getElementById('clock-ampm');
    const dateEl = document.getElementById('clock-date');

    if (timeEl) timeEl.textContent = timeStr;
    if (ampmEl) ampmEl.textContent = ampm;
    if (dateEl) dateEl.textContent = dateStr;
}
