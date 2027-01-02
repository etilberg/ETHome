// --- Configuration ---
// Loaded from config.js

// --- Get HTML Element References ---
// Temp Monitor Elements
const tempMonitorStatusElement = document.getElementById('temp-monitor-status');
const liveFridgeElement = document.getElementById('live-fridge');
const liveFreezerElement = document.getElementById('live-freezer');     // chest freezer
const liveFreezer2Element = document.getElementById('live-freezer2');   // freezer beside the fridge
const liveGarageElement = document.getElementById('live-garage');
const tempMonitorLastUpdatedElement = document.getElementById('temp-monitor-last-updated');
const liveHeaterValueElement = document.getElementById('live-heater-value');
const liveHeaterStatusElement = document.getElementById('live-heater-status');

// Sump Monitor Elements
const sumpMonitorStatusElement = document.getElementById('sump-monitor-status');
const sumpTempElement = document.getElementById('sump-temp');
const sumpPowerElement = document.getElementById('sump-power');
const sumpRuntimeElement = document.getElementById('sump-runtime');
const sumpSinceRunElement = document.getElementById('sump-since-run');
const sumpMonitorLastUpdatedElement = document.getElementById('sump-monitor-last-updated');

// Diagnostics Elements
const diagSumpConnElement = document.getElementById('diag-sump-conn');
const diagSumpDroppedElement = document.getElementById('diag-sump-dropped');
const diagSumpFailsElement = document.getElementById('diag-sump-fails');
const diagSumpCsvAgeElement = document.getElementById('diag-sump-csv-age');
const diagTempConnElement = document.getElementById('diag-temp-conn');
const diagTempCsvAgeElement = document.getElementById('diag-temp-csv-age');
const diagWeatherAgeElement = document.getElementById('diag-weather-age');
const diagSumpChartRefreshElement = document.getElementById('diag-sump-chart-refresh');
const diagAquariumConnElement = document.getElementById('diag-aquarium-conn');
const diagAquariumDataAgeElement = document.getElementById('diag-aquarium-data-age');
const diagLastErrorElement = document.getElementById('diag-last-error');

// KATY Weather Detail (Temp/Humidity/Wind/Pressure) Elements
const katyWeatherStatusElement = document.getElementById('katy-weather-status');
const katyWeatherLastUpdatedElement = document.getElementById('katy-weather-last-updated');

// Nest Thermostat Elements
const nestStatusElement = document.getElementById('nest-status');
const nestTempElement = document.getElementById('nest-temp');
const nestHumidityElement = document.getElementById('nest-humidity');
const nestHvacStatusElement = document.getElementById('nest-hvac-status');
const nestLastUpdatedElement = document.getElementById('nest-last-updated');

// --- Data Storage ---
let timeHistory = [];
let fridgeHistory = [];
let freezerHistory = [];
let freezer2History = [];
let garageHistory = [];
let heaterStatusHistory = [];

let sumpTimeHistory = [];
let sumpTempHistory = [];
let sumpRuntimeHistory = [];
let sumpSinceRunHistory = [];

// Tracks the currently-selected history-range dropdown value so the periodic
// sump chart refresh (see SUMP_CHART_REFRESH_INTERVAL_MS) re-fetches the same range.
let currentSumpRangeHours = 4;
// How often to rebuild the sump charts from source data instead of live-appending.
const SUMP_CHART_REFRESH_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

// --- Sump "Time Since Last Cycle" / "Previous Cycle Gap" ---
// lastSumpCycleTimestamp is the epoch ms of when the last cycle started.
// Seeded from the 90-day CSV on load (processSumpAnalytics), then kept in
// sync with the device's own truth on every live sumpData event (which
// reports timeSinceRun freshly each time) -- but the actual *displayed*
// value ticks continuously client-side (see the setInterval in
// DOMContentLoaded) rather than only updating once per ~2-min device
// publish, so it stays accurate between events instead of just at
// whatever cadence the device happens to report.
let lastSumpCycleTimestamp = null;
// previousSumpCycleGapMs is a static value (doesn't tick) -- the gap
// between the two most recent completed cycles, for comparison against
// the current (still-ticking) gap.
let previousSumpCycleGapMs = null;

// Formats a duration in ms as e.g. "42 min", "3.2 hrs", or "1.4 days",
// auto-picking the unit based on magnitude rather than always showing raw
// minutes (which gets unwieldy for multi-day gaps).
function formatDurationAutoScale(ms) {
    if (ms === null || ms === undefined || isNaN(ms) || ms < 0) return '--';
    const minutes = ms / 60000;
    if (minutes < 60) return `${minutes.toFixed(1)} min`;
    const hours = minutes / 60;
    if (hours < 24) return `${hours.toFixed(1)} hrs`;
    const days = hours / 24;
    return `${days.toFixed(1)} days`;
}

// --- Chart Instance Variables ---
let fridgeChartInstance, freezerChartInstance, freezer2ChartInstance, garageChartInstance;
let sumpTempChartInstance, sumpRuntimeChartInstance, sumpSinceRunChartInstance;
let sumpRunsPerDayChartInstance;
let katyWeatherChartInstance;
let katyWindChartInstance;
let nestChartInstance;
let aquariumChartInstance;

// A single, unified cache for all weather station data
let masterWeatherCache = {
    data: new Map(), // Holds all hourly data: ts -> {temp, precip}
    timestamp: 0     // Unix timestamp of the last successful fetch
};
const MASTER_CACHE_DURATION = 1 * 60 * 60 * 1000; // 1 hours in milliseconds
// Bumped whenever the underlying weather data source/schema changes (e.g.
// switching providers). A cached entry tagged with an older version is
// treated as invalid and re-fetched, instead of silently being reused just
// because it's still within MASTER_CACHE_DURATION.
const WEATHER_CACHE_VERSION = 'iemre-precip-v5';

function calculateMinMax(array) {
  // Ignores null/NaN entries (a bad sheet row or a sensor dropout) instead of
  // letting one of them turn the whole result into NaN.
  let min = null, max = null;
  for (const v of array) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (min === null || v < min) min = v;
    if (max === null || v > max) max = v;
  }
  return { min, max };
}

// ================================
// Diagnostics Panel
// ================================
// Central place for troubleshooting info: connection status, firmware-reported
// dropped/failed publishes, how stale each data source is, and the last error
// hit anywhere in the app. Update diagState from wherever something relevant
// happens, then call renderDiagnostics() to reflect it in the DOM.
const diagState = {
    sumpConn: 'Initializing...',
    sumpDropped: null,
    sumpFails: null,
    sumpCsvLatest: null,       // timestamp (ms) of the newest row in the last sump CSV fetch
    tempConn: 'Initializing...',
    tempCsvLatest: null,       // timestamp (ms) of the newest row in the last temp CSV fetch
    weatherCacheTimestamp: 0,  // when masterWeatherCache was last populated
    sumpChartLastRefresh: null,
    aquariumConn: 'Initializing...',
    aquariumLastFetch: null,   // timestamp (ms) of the last successful AIO fetch
    lastError: null,
    tempLastEventMs: null,     // when the last live fridge/freezer/garage event arrived
    sumpLastEventMs: null,     // when the last live sumpData event arrived
};

// When the Worker last stored a Nest reading (from /nest/current).
let nestLatestMs = null;

// ================================
// Google Sheets CSV cache
// ================================
// The published sheets are large (the fridge sheet was 17 MB), so each one is
// downloaded at most once per maxAgeMs and re-used for every range change
// and for both sump consumers (history charts + 90-day analytics), instead
// of being re-downloaded on every dropdown change and every 5-minute tick.
// Only the newest keepDays of rows are held in memory.
const TEMP_CSV_MAX_AGE_MS = 10 * 60 * 1000;
const SUMP_CSV_MAX_AGE_MS = 4.5 * 60 * 1000;
const csvCache = new Map(); // url -> { lines, fetchedAt, promise }

function trimCsvLinesToDays(lines, keepDays) {
    if (!keepDays || lines.length < 3) return lines;
    const cutoffMs = Date.now() - keepDays * 24 * 3600000;
    // Rows are chronological, so walk back from the end until one is too old.
    let firstKept = 1;
    for (let i = lines.length - 1; i >= 1; i--) {
        const comma = lines[i].indexOf(',');
        const tsMs = new Date(comma === -1 ? lines[i] : lines[i].slice(0, comma)).getTime();
        if (isNaN(tsMs)) continue;
        if (tsMs < cutoffMs) { firstKept = i + 1; break; }
    }
    return firstKept <= 1 ? lines : [lines[0]].concat(lines.slice(firstKept));
}

function fetchCsvLines(url, maxAgeMs, options = {}) {
    let entry = csvCache.get(url);
    if (!entry) { entry = { lines: null, fetchedAt: 0, promise: null }; csvCache.set(url, entry); }
    if (entry.lines && Date.now() - entry.fetchedAt < maxAgeMs) return Promise.resolve(entry.lines);
    if (entry.promise) return entry.promise;

    entry.promise = fetch(url)
        .then(response => {
            if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
            return response.text();
        })
        .then(csvText => {
            const lines = csvText.trim().split('\n').map(l => l.replace(/\r$/, ''));
            entry.lines = trimCsvLinesToDays(lines, options.keepDays);
            entry.fetchedAt = Date.now();
            return entry.lines;
        })
        .finally(() => { entry.promise = null; });
    return entry.promise;
}

function formatAgo(timestampMs) {
    if (!timestampMs) return '--';
    const diffSec = Math.round((Date.now() - timestampMs) / 1000);
    if (diffSec < 5) return 'just now';
    if (diffSec < 60) return `${diffSec}s ago`;
    const diffMin = Math.round(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = (diffMin / 60).toFixed(1);
    return `${diffHr}h ago`;
}

function logDiagError(context, error) {
    console.error(`DEBUG: [${context}]`, error);
    diagState.lastError = `${new Date().toLocaleTimeString()} - ${context}: ${error.message || error}`;
    renderDiagnostics();
}

// --- Rolling 24h delta tracking for lifetime firmware counters ---
// publishFails/droppedEvents are cumulative since the device's last boot, so
// the raw total alone doesn't say much -- what matters is whether it's still
// climbing. Snapshots are throttled to ~once per 15 min and persisted to
// localStorage (pruned past 26h) so the 24h window survives page reloads
// instead of resetting every time the tab is refreshed.
const COUNTER_HISTORY_STORAGE_KEY = 'sumpCounterHistory';
const COUNTER_SNAPSHOT_MIN_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
const COUNTER_HISTORY_MAX_AGE_MS = 26 * 60 * 60 * 1000;  // 26 hours (small buffer past 24h)

function loadCounterHistory() {
    try {
        const raw = localStorage.getItem(COUNTER_HISTORY_STORAGE_KEY);
        if (raw) return JSON.parse(raw);
    } catch (error) {
        console.error("DEBUG: Could not read counter history from localStorage.", error);
    }
    return {};
}

function saveCounterHistory() {
    try {
        localStorage.setItem(COUNTER_HISTORY_STORAGE_KEY, JSON.stringify(counterHistory));
    } catch (error) {
        console.error("DEBUG: Could not save counter history to localStorage.", error);
    }
}

let counterHistory = loadCounterHistory();

// Records a new value for a named lifetime counter (throttled + pruned) and
// returns a display-ready delta string, e.g. "+120 in 24h". While less than
// 24h of history has been collected yet, returns a shorter-window delta and
// says so explicitly rather than showing a misleading "24h" figure.
function trackCounterDelta(name, currentValue) {
    if (currentValue === null || currentValue === undefined) return null;

    const now = Date.now();
    const snapshots = counterHistory[name] || [];

    const last = snapshots[snapshots.length - 1];
    if (!last || now - last.t >= COUNTER_SNAPSHOT_MIN_INTERVAL_MS) {
        snapshots.push({ t: now, v: currentValue });
        while (snapshots.length > 1 && now - snapshots[0].t > COUNTER_HISTORY_MAX_AGE_MS) {
            snapshots.shift();
        }
        counterHistory[name] = snapshots;
        saveCounterHistory();
    }

    if (snapshots.length === 0) return null;

    // Baseline = the most recent snapshot at/before 24h ago, if we have one.
    const twentyFourHoursAgo = now - 24 * 60 * 60 * 1000;
    let baseline = null;
    for (const snap of snapshots) {
        if (snap.t <= twentyFourHoursAgo) baseline = snap;
        else break;
    }
    if (baseline) {
        return `+${currentValue - baseline.v} in 24h`;
    }

    // Not tracking this long yet -- show what we've got and say so.
    const oldest = snapshots[0];
    const elapsedHours = (now - oldest.t) / (60 * 60 * 1000);
    if (elapsedHours < 0.1) return null; // just started tracking, nothing meaningful yet
    return `+${currentValue - oldest.v} in ${elapsedHours.toFixed(1)}h (still collecting 24h)`;
}

function renderDiagnostics() {
    if (diagSumpConnElement) diagSumpConnElement.textContent = diagState.sumpConn;
    if (diagSumpDroppedElement) {
        const val = diagState.sumpDropped;
        const delta = trackCounterDelta('droppedEvents', val);
        diagSumpDroppedElement.textContent = (val ?? '--') + (delta ? ` (${delta})` : '');
        diagSumpDroppedElement.style.color = val > 0 ? '#ff6b6b' : '';
    }
    if (diagSumpFailsElement) {
        const val = diagState.sumpFails;
        const delta = trackCounterDelta('publishFails', val);
        diagSumpFailsElement.textContent = (val ?? '--') + (delta ? ` (${delta})` : '');
        diagSumpFailsElement.style.color = val > 0 ? '#ff6b6b' : '';
    }
    if (diagSumpCsvAgeElement) diagSumpCsvAgeElement.textContent = formatAgo(diagState.sumpCsvLatest);
    if (diagTempConnElement) diagTempConnElement.textContent = diagState.tempConn;
    if (diagTempCsvAgeElement) diagTempCsvAgeElement.textContent = formatAgo(diagState.tempCsvLatest);
    if (diagWeatherAgeElement) diagWeatherAgeElement.textContent = formatAgo(diagState.weatherCacheTimestamp);
    if (diagSumpChartRefreshElement) diagSumpChartRefreshElement.textContent = formatAgo(diagState.sumpChartLastRefresh);
    if (diagAquariumConnElement) diagAquariumConnElement.textContent = diagState.aquariumConn;
    if (diagAquariumDataAgeElement) diagAquariumDataAgeElement.textContent = formatAgo(diagState.aquariumLastFetch);
    if (diagLastErrorElement) diagLastErrorElement.textContent = diagState.lastError ?? 'None';
}

// Draws each card's low/high limits (CARD_LIMITS in config.js) as dashed
// horizontal lines on the matching chart: blue for low, red for high. A line
// outside the chart's current y-range simply isn't drawn -- the limits never
// stretch the axis, so normal data keeps its full vertical resolution.
const limitLinesPlugin = {
    id: 'limitLines',
    afterDatasetsDraw(chart) {
        const lines = chart.$limitLines;
        if (!lines || !lines.length) return;
        const { ctx, chartArea } = chart;
        ctx.save();
        ctx.lineWidth = 1;
        ctx.setLineDash([6, 4]);
        for (const line of lines) {
            const scale = chart.scales[line.scaleID];
            if (!scale || line.value === null || line.value === undefined) continue;
            const y = scale.getPixelForValue(line.value);
            if (y < chartArea.top || y > chartArea.bottom) continue;
            ctx.strokeStyle = line.color;
            ctx.beginPath();
            ctx.moveTo(chartArea.left, y);
            ctx.lineTo(chartArea.right, y);
            ctx.stroke();
        }
        ctx.restore();
    }
};
if (typeof Chart !== 'undefined') Chart.register(limitLinesPlugin);

function setLimitLines(chart, limitKey, scaleID = 'y') {
    if (!chart || typeof CARD_LIMITS === 'undefined' || !CARD_LIMITS[limitKey]) return;
    const lim = CARD_LIMITS[limitKey];
    chart.$limitLines = [
        { scaleID, value: lim.low, color: 'rgba(84, 160, 255, 0.9)' },
        { scaleID, value: lim.high, color: 'rgba(255, 107, 107, 0.9)' }
    ];
    chart.update();
}

function createChart(canvasId, label, borderColor, yLabel = 'Temperature (°F)') {
    const canvasElement = document.getElementById(canvasId);
    if (!canvasElement) {
        console.error(`DEBUG: Canvas element with ID '${canvasId}' not found!`);
        return null;
    }
    const ctx = canvasElement.getContext('2d');
    if (!ctx) {
        console.error(`DEBUG: Failed to get 2D context for canvas ID '${canvasId}'!`);
        return null;
    }

    const chart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: [],
            datasets: [{
                label: label,
                data: [],
                borderColor: borderColor,
                borderWidth: 2,
                pointRadius: 0,
                fill: false,
                tension: 0.1
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: {
                     type: 'time',
                    title: {
                        display: false,
                        text: 'Date'
                    }
                },
                y: {
                    beginAtZero: false,
                    title: {
                        display: true,
                        text: yLabel,
                        color: borderColor
                    },
                    ticks: {
                        color: borderColor
                    }
                }
            },
            plugins: {
                legend: {
                    display: true
                },
                zoom: {
                    pan: {
                        enabled: false,
                        mode: 'x'
                    },
                    zoom: {
                        wheel: {
                            enabled: false
                        },
                        pinch: {
                            enabled: false
                        },
                        mode: 'x'
                    }
                }
            }
        }
    });

    // Double-click a chart to reset pan/zoom back to the full range
    canvasElement.addEventListener('dblclick', () => chart.resetZoom());

    return chart;
}

// --- NWS/NOAA Weather Helpers ---
// Both the current-conditions widget and the historical precip/temp cache
// need to know which NWS observation station + forecast gridpoint cover our
// coordinates. Resolved once via /points and cached for the page's lifetime.
let nwsStationIdCache = null;
let nwsGridForecastUrlCache = null;
let nwsStationResolutionPromise = null;

async function resolveNwsStation() {
    // Guard against multiple simultaneous callers triggering duplicate /points lookups
    if (nwsStationResolutionPromise) return nwsStationResolutionPromise;

    nwsStationResolutionPromise = (async () => {
        const pointRes = await fetch(`https://api.weather.gov/points/${NWS_LATITUDE},${NWS_LONGITUDE}`, {
            headers: { 'Accept': 'application/geo+json' }
        });
        if (!pointRes.ok) throw new Error(`HTTP ${pointRes.status} on NWS /points lookup`);
        const pointJson = await pointRes.json();

        nwsGridForecastUrlCache = pointJson.properties.forecast;

        const stationsRes = await fetch(pointJson.properties.observationStations, {
            headers: { 'Accept': 'application/geo+json' }
        });
        if (!stationsRes.ok) throw new Error(`HTTP ${stationsRes.status} on NWS /stations lookup`);
        const stationsJson = await stationsRes.json();
        const firstStation = stationsJson.features && stationsJson.features[0];
        if (!firstStation) throw new Error("NWS returned no observation stations for this location");

        nwsStationIdCache = firstStation.properties.stationIdentifier || firstStation.id.split('/').pop();
        console.log(`DEBUG: NWS resolved nearest station to ${nwsStationIdCache}`);
        return nwsStationIdCache;
    })();
    // A failed lookup must not be remembered -- otherwise one network blip
    // at page load would keep every later weather refresh failing until a
    // full reload.
    nwsStationResolutionPromise.catch(() => { nwsStationResolutionPromise = null; });

    return nwsStationResolutionPromise;
}

// --- KATY Weather Detail (Temp/Humidity/Wind/Pressure) ---
// Separate from the precip fix -- this stays on raw NWS/KATY station
// observations at their native ~5-minute cadence, since temp/humidity/wind/
// pressure there have never shown a problem (only KATY's precip sensor did).
// For the 1-week range, collapses to one point per hour (latest reading
// within each hour, i.e. a "top of the hour" value) to keep the chart
// readable and the point count small, per the chosen approach.

// Raw observations are cached for 5 minutes (KATY's own real-world reporting
// cadence -- refreshing faster wouldn't surface anything new) and always
// fetched for the FULL 8-day window regardless of which range is currently
// selected. That means switching the range dropdown just re-filters this
// cache instead of hitting NWS again, and the periodic refresh timer can
// poll this without ever exceeding one real fetch per 5 minutes.
let katyRawObsCache = { obs: [], timestamp: 0 };
const KATY_OBS_CACHE_DURATION_MS = 5 * 60 * 1000; // 5 minutes
// Guards against concurrent callers (e.g. initial load + a periodic tick
// landing close together) each seeing a stale cache and firing their own
// redundant 8-day fetch.
let katyRawObsFetchPromise = null;

async function fetchKatyRawObservations() {
    const now = Date.now();
    if (now - katyRawObsCache.timestamp < KATY_OBS_CACHE_DURATION_MS && katyRawObsCache.obs.length > 0) {
        return katyRawObsCache.obs;
    }

    if (katyRawObsFetchPromise) {
        console.log("DEBUG: KATY raw observation fetch already in flight, reusing it.");
        return katyRawObsFetchPromise;
    }

    katyRawObsFetchPromise = (async () => {
        console.log("DEBUG: Fetching KATY weather detail (temp/humidity/wind/pressure), 8-day window.");
        const rawObs = [];
        try {
            const stationId = await resolveNwsStation();
            if (!stationId) throw new Error("No NWS station resolved");

            // Day-chunked requests, same reasoning as fetchMasterWeatherData:
            // a single wide request can silently cap out at however many
            // records the API returns per call. Always fetch the full 8-day
            // window here (not just what the current range needs) since this
            // is now a shared cache serving every range.
            for (let i = 0; i < 8; i++) {
                const dayEnd = new Date(Date.now() - i * 24 * 3600000);
                const dayStart = new Date(dayEnd.getTime() - 24 * 3600000);
                const url = `https://api.weather.gov/stations/${stationId}/observations?start=${dayStart.toISOString()}&end=${dayEnd.toISOString()}&limit=500`;

                try {
                    const res = await fetch(url, { headers: { 'Accept': 'application/geo+json' } });
                    if (!res.ok) throw new Error(`HTTP error ${res.status} for day offset ${i}`);
                    const json = await res.json();
                    const features = json.features || [];

                    for (const feature of features) {
                        const p = feature.properties || {};
                        if (!p.timestamp) continue;
                        const t = new Date(p.timestamp).getTime();

                        const tempC = p.temperature && p.temperature.value;
                        const temp = (tempC === null || tempC === undefined) ? null : (tempC * 9 / 5 + 32);

                        const humidity = (p.relativeHumidity && p.relativeHumidity.value != null) ? p.relativeHumidity.value : null;

                        const windSpeedKmh = p.windSpeed && p.windSpeed.value;
                        const windSpeed = (windSpeedKmh === null || windSpeedKmh === undefined) ? null : (windSpeedKmh * 0.621371);

                        const windGustKmh = p.windGust && p.windGust.value;
                        const windGust = (windGustKmh === null || windGustKmh === undefined) ? null : (windGustKmh * 0.621371);

                        const windDir = (p.windDirection && p.windDirection.value != null) ? p.windDirection.value : null;

                        // Prefer station-level barometric pressure; fall back
                        // to sea-level pressure if that's all this observation has.
                        const pressurePa = (p.barometricPressure && p.barometricPressure.value != null)
                            ? p.barometricPressure.value
                            : (p.seaLevelPressure && p.seaLevelPressure.value);
                        const pressure = (pressurePa === null || pressurePa === undefined) ? null : (pressurePa / 3386.39);

                        rawObs.push({ t, temp, humidity, windSpeed, windGust, windDir, pressure });
                    }
                } catch (dayError) {
                    console.error(`DEBUG: KATY weather-detail fetch failed for day offset ${i}:`, dayError);
                }

                if (i < 7) {
                    await new Promise(resolve => setTimeout(resolve, 150));
                }
            }

            rawObs.sort((a, b) => a.t - b.t);
            katyRawObsCache = { obs: rawObs, timestamp: Date.now() };
        } catch (error) {
            console.error("DEBUG: KATY weather detail fetch failed:", error);
            logDiagError("KATY weather detail fetch", error);
        }
        return rawObs;
    })();

    try {
        return await katyRawObsFetchPromise;
    } finally {
        katyRawObsFetchPromise = null;
    }
}

async function fetchKatyWeatherDetail(rangeHours) {
    const rawObs = await fetchKatyRawObservations();

    const cutoff = Date.now() - rangeHours * 3600000;
    const inRange = rawObs.filter(o => o.t >= cutoff);

    if (rangeHours > 48) {
        // Wide ranges (1 week): collapse to one point per hour, keeping
        // the latest observation within each hour.
        const hourly = new Map();
        for (const o of inRange) {
            const hourTs = Math.floor(o.t / 3600000) * 3600000;
            const existing = hourly.get(hourTs);
            if (!existing || o.t > existing.t) hourly.set(hourTs, o);
        }
        const sortedKeys = Array.from(hourly.keys()).sort((a, b) => a - b);
        return sortedKeys.map(k => hourly.get(k));
    }

    // Native ~5-minute resolution for shorter ranges
    return inRange;
}

async function refreshKatyWeatherChart(rangeHours) {
    if (katyWeatherStatusElement) {
        katyWeatherStatusElement.textContent = "Fetching...";
    }

    const points = await fetchKatyWeatherDetail(rangeHours);

    if (katyWeatherChartInstance) {
        katyWeatherChartInstance.data.labels = points.map(p => new Date(p.t));
        katyWeatherChartInstance.data.datasets[0].data = points.map(p => p.humidity);
        katyWeatherChartInstance.data.datasets[1].data = points.map(p => p.pressure);
        katyWeatherChartInstance.update();
    }

    // Garage chart's Outdoor Temp overlay: now sourced from this same KATY
    // feed (native ~5-min resolution for shorter ranges) instead of the old
    // hourly-bucketed masterWeatherCache lookup. Independent {x,y} timestamps
    // (parsing: false on this dataset) since KATY's own reporting times don't
    // line up with the garage sensor's.
    if (garageChartInstance) {
        const outdoorDataset = garageChartInstance.data.datasets.find(d => d.label === "Outdoor Temp (°F)");
        if (outdoorDataset) {
            outdoorDataset.data = points.filter(p => p.temp !== null).map(p => ({ x: p.t, y: p.temp }));
            garageChartInstance.update();
        }
    }

    // Same overlay, same source, on the Indoor Climate (Nest) chart.
    if (nestChartInstance) {
        const nestOutdoorDataset = nestChartInstance.data.datasets.find(d => d.label === "Outdoor Temp (°F)");
        if (nestOutdoorDataset) {
            nestOutdoorDataset.data = points.filter(p => p.temp !== null).map(p => ({ x: p.t, y: p.temp }));
            nestChartInstance.update();
        }
    }

    if (katyWindChartInstance) {
        katyWindChartInstance.data.labels = points.map(p => new Date(p.t));
        katyWindChartInstance.data.datasets[0].data = points.map(p => p.windSpeed);
        katyWindChartInstance.data.datasets[1].data = points.map(p => p.windGust);

        // Direction markers: at most one per hour, regardless of the chart's
        // overall resolution, so the graph doesn't get cluttered with an
        // arrow at every 5-min point. Each marker sits at {x: time, y: that
        // hour's wind speed} so it visually rides the speed line, using the
        // existing mph axis rather than a separate 0-360 one.
        const hourlyDirPoints = sampleOnePerHour(points.filter(p => p.windDir !== null && p.windSpeed !== null));
        katyWindChartInstance.data.datasets[2].data = hourlyDirPoints.map(p => ({ x: p.t, y: p.windSpeed }));
        // windDir is the compass bearing the wind is blowing FROM (standard
        // meteorological convention). A plain-canvas rotation-direction
        // derivation says windDir+180 should point the icon toward where
        // the wind is blowing TO -- but a real-world check (wind from the
        // south blowing north) showed the arrow pointing backwards, meaning
        // Chart.js's pointStyle canvas rendering introduces a flip that
        // derivation didn't account for. Using the raw bearing (no +180)
        // corrects for that. Each icon is pre-rendered already rotated (see
        // createWindArrowIcon), rather than using Chart.js's pointRotation
        // on a built-in shape.
        katyWindChartInstance.data.datasets[2].pointStyle = hourlyDirPoints.map(p => createWindArrowIcon(p.windDir % 360));

        katyWindChartInstance.update();
    }

    if (katyWeatherStatusElement) {
        katyWeatherStatusElement.textContent = points.length > 0 ? `Loaded ${points.length} points` : "No data";
    }
    if (katyWeatherLastUpdatedElement) {
        katyWeatherLastUpdatedElement.textContent = new Date().toLocaleTimeString();
    }

    console.log(`DEBUG: KATY weather detail charts updated with ${points.length} points for ${rangeHours}h range.`);
}

// --- Nest Thermostat ---
// Unlike the Particle/NWS data, Nest history is entirely built by the Worker
// itself (Nest's API only exposes current state) -- so this just reads
// whatever the Worker's Cron Trigger has already stored, on the same
// refresh cadence as the other slow-changing widgets. Filters to the
// selected range client-side (same dropdown as the other charts) rather
// than adding a query param to the Worker -- the full history is small
// (max ~2,000 points at the Worker's 7-day retention), so no need to
// touch the Worker just to shrink what's already a cheap payload.
async function refreshNestData(rangeHours) {
    if (nestStatusElement) {
        nestStatusElement.textContent = "Fetching...";
    }

    try {
        const [currentResp, historyResp] = await Promise.all([
            fetch(`${PARTICLE_PROXY_BASE_URL}/nest/current`),
            fetch(`${PARTICLE_PROXY_BASE_URL}/nest/history`)
        ]);
        if (!currentResp.ok) throw new Error(`HTTP ${currentResp.status} fetching Nest current state`);
        if (!historyResp.ok) throw new Error(`HTTP ${historyResp.status} fetching Nest history`);

        const { latest } = await currentResp.json();
        const { history } = await historyResp.json();

        const cutoff = Date.now() - rangeHours * 3600000;
        const inRange = (history || []).filter(r => r.t >= cutoff);

        updateNestLiveCards(latest);
        updateNestChart(inRange);
        updateNestDutyCycle(inRange);
        refreshHvacDailyChart();

        if (nestStatusElement) {
            const staleMin = typeof STATUS_NEST_STALE_MIN !== 'undefined' ? STATUS_NEST_STALE_MIN : 20;
            if (nestLatestMs && Date.now() - nestLatestMs > staleMin * 60000) {
                // The Worker's poll has stopped storing readings -- say so
                // rather than presenting an old value as current.
                nestStatusElement.textContent = `Stale: last reading ${formatAgo(nestLatestMs)}`;
            } else {
                nestStatusElement.textContent = inRange.length > 0 ? `Loaded ${inRange.length} points` : "No data yet";
            }
        }
        if (nestLastUpdatedElement) {
            nestLastUpdatedElement.textContent = new Date().toLocaleTimeString();
        }
    } catch (error) {
        console.error("DEBUG: Nest data fetch failed:", error);
        logDiagError("Nest data fetch", error);
        if (nestStatusElement) {
            nestStatusElement.textContent = "Error";
        }
    }
}


// Apply blue (low) / red (high) background to the .temp-card holding `el`, per CARD_LIMITS[key].
function applyCardLimit(el, value, key) {
    if (!el) return;
    const card = el.closest('.temp-card');
    if (!card) return;
    card.classList.remove('limit-low', 'limit-high');
    const lim = (typeof CARD_LIMITS !== 'undefined') ? CARD_LIMITS[key] : null;
    const v = Number(value);
    if (!lim || value === null || value === undefined || !Number.isFinite(v)) return;
    if (lim.low !== null && lim.low !== undefined && v < lim.low) card.classList.add('limit-low');
    else if (lim.high !== null && lim.high !== undefined && v > lim.high) card.classList.add('limit-high');
}

function updateNestLiveCards(latest) {
    if (!latest) return;
    if (latest.t) nestLatestMs = latest.t;

    if (nestTempElement) {
        nestTempElement.textContent = (latest.indoorTemp !== null && latest.indoorTemp !== undefined) ? latest.indoorTemp.toFixed(1) : '--';
        applyCardLimit(nestTempElement, latest.indoorTemp, 'nestTemp');
    }
    if (nestHumidityElement) {
        nestHumidityElement.textContent = (latest.humidity !== null && latest.humidity !== undefined) ? Math.round(latest.humidity) : '--';
        applyCardLimit(nestHumidityElement, latest.humidity, 'nestHumidity');
    }
    if (nestHvacStatusElement) {
        const status = latest.hvacStatus;
        if (status === 'HEATING') {
            nestHvacStatusElement.textContent = 'Heating';
            nestHvacStatusElement.className = 'temp-card-current hvac-heating';
        } else if (status === 'COOLING') {
            nestHvacStatusElement.textContent = 'Cooling';
            nestHvacStatusElement.className = 'temp-card-current hvac-cooling';
        } else {
            nestHvacStatusElement.textContent = status ? 'Idle' : '--';
            nestHvacStatusElement.className = 'temp-card-current hvac-idle';
        }
    }
}

function updateNestChart(history) {
    if (!nestChartInstance) return;

    // Index 1 (Outdoor Temp) is intentionally skipped here -- it's on its
    // own independent timestamps (parsing: false), populated separately in
    // refreshKatyWeatherChart, same pattern as the Garage chart's overlay.
    nestChartInstance.data.labels = history.map(r => new Date(r.t));
    nestChartInstance.data.datasets[0].data = history.map(r => r.indoorTemp);
    nestChartInstance.data.datasets[2].data = history.map(r => r.humidity);
    nestChartInstance.data.datasets[3].data = history.map(r => r.hvacStatus === 'HEATING' ? 1 : 0);
    nestChartInstance.data.datasets[4].data = history.map(r => r.hvacStatus === 'COOLING' ? 1 : 0);
    nestChartInstance.update();
}

// % of readings in the currently-selected range where the HVAC was actively
// heating/cooling. A simple count-based ratio rather than time-weighted --
// accurate enough given the ~5-minute even spacing of Nest's own poll
// cadence, without needing to account for uneven gaps.
function updateNestDutyCycle(history) {
    const heatEl = document.getElementById('nest-duty-heat');
    const coolEl = document.getElementById('nest-duty-cool');
    if (!heatEl || !coolEl) return;

    if (!history || history.length === 0) {
        heatEl.textContent = '--%';
        coolEl.textContent = '--%';
        return;
    }

    const heatingCount = history.filter(r => r.hvacStatus === 'HEATING').length;
    const coolingCount = history.filter(r => r.hvacStatus === 'COOLING').length;

    heatEl.textContent = `${Math.round((heatingCount / history.length) * 100)}%`;
    coolEl.textContent = `${Math.round((coolingCount / history.length) * 100)}%`;
}

// --- HVAC run time per day ---
// The Worker keeps a rolling per-day total of heating/cooling minutes (plus
// the day's average outdoor temp) so this can reach back further than the
// 7-day raw history. Days the Worker has no outdoor average for (anything
// from before it started recording one) fall back to the KATY observations
// already loaded for the weather charts, where those cover the day.
let hvacDailyChartInstance = null;

function localDayKeyFromMs(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function refreshHvacDailyChart() {
    if (!hvacDailyChartInstance) return;
    try {
        const resp = await fetch(`${PARTICLE_PROXY_BASE_URL}/nest/daily`);
        if (!resp.ok) return; // older Worker without this route: leave the chart empty
        const { daily } = await resp.json();
        const days = (daily || []).slice(-30);

        const katySums = new Map();
        try {
            for (const o of await fetchKatyRawObservations()) {
                if (o.temp === null) continue;
                const key = localDayKeyFromMs(o.t);
                const s = katySums.get(key) || { sum: 0, n: 0 };
                s.sum += o.temp; s.n += 1;
                katySums.set(key, s);
            }
        } catch (e) { /* outdoor fallback is optional */ }

        const todayKey = localDayKeyFromMs(Date.now());
        hvacDailyChartInstance.data.labels = days.map(d => {
            if (d.d === todayKey) return 'Today';
            const [, m, day] = d.d.split('-');
            return `${Number(m)}/${Number(day)}`;
        });
        hvacDailyChartInstance.data.datasets[0].data = days.map(d => d.heatHours);
        hvacDailyChartInstance.data.datasets[1].data = days.map(d => d.coolHours);
        hvacDailyChartInstance.data.datasets[2].data = days.map(d => {
            if (d.outdoorAvg !== null && d.outdoorAvg !== undefined) return d.outdoorAvg;
            const s = katySums.get(d.d);
            return s && s.n >= 12 ? s.sum / s.n : null;
        });
        hvacDailyChartInstance.update();
    } catch (error) {
        console.error("DEBUG: HVAC daily fetch failed:", error);
    }
}

// Collapses a time-sorted array of {t, ...} points down to at most one per
// hour (the latest reading within each hour), used to keep sparse overlays
// like the wind-direction markers from getting cluttered at fine resolutions.
function sampleOnePerHour(points) {
    const hourly = new Map();
    for (const p of points) {
        const hourTs = Math.floor(p.t / 3600000) * 3600000;
        const existing = hourly.get(hourTs);
        if (!existing || p.t > existing.t) hourly.set(hourTs, p);
    }
    return Array.from(hourly.keys()).sort((a, b) => a - b).map(k => hourly.get(k));
}

// Draws a small open-chevron arrow (shaft + "^" head, like the shapes
// requested: <, ^, > depending on rotation) on an offscreen canvas, rotated
// by rotationDeg, for use as a Chart.js point style. Chart.js's built-in
// point styles (triangle, etc.) are filled/symmetric and don't read clearly
// as "pointing" in a direction -- an explicit arrow shape does.
// rotationDeg: 0 = pointing straight up, clockwise from there.
function createWindArrowIcon(rotationDeg, color = 'rgb(153, 102, 255)') {
    const size = 20;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.translate(size / 2, size / 2);
    ctx.rotate((rotationDeg * Math.PI) / 180);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Shaft
    ctx.beginPath();
    ctx.moveTo(0, 7);
    ctx.lineTo(0, -6);
    ctx.stroke();

    // Open chevron head at the tip (the shape reads as ^ / > / < depending
    // on rotation, rather than a filled, harder-to-read triangle)
    ctx.beginPath();
    ctx.moveTo(-5, -1);
    ctx.lineTo(0, -8);
    ctx.lineTo(5, -1);
    ctx.stroke();

    return canvas;
}

// Converts a compass bearing in degrees to a 16-point abbreviation (N, NNE,
// NE, ...). Used for the current-conditions wind readout.
function degToCompass(deg) {
    if (deg === null || deg === undefined) return null;
    const directions = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    const index = Math.round(deg / 22.5) % 16;
    return directions[index];
}

// --- Function to Fetch and Display Current Weather ---
async function displayCurrentWeather() {
    if (typeof NWS_LATITUDE === 'undefined' || typeof NWS_LONGITUDE === 'undefined') {
        console.error("DEBUG: NWS_LATITUDE/NWS_LONGITUDE not set in config.js");
        return;
    }

    try {
        const stationId = await resolveNwsStation();
        if (!stationId || !nwsGridForecastUrlCache) {
            throw new Error("Could not resolve NWS station/gridpoint for these coordinates");
        }

        const [obsRes, forecastRes] = await Promise.all([
            fetch(`https://api.weather.gov/stations/${stationId}/observations/latest`, { headers: { 'Accept': 'application/geo+json' } }),
            fetch(nwsGridForecastUrlCache, { headers: { 'Accept': 'application/geo+json' } })
        ]);
        if (!obsRes.ok) throw new Error(`HTTP ${obsRes.status} fetching latest observation`);
        if (!forecastRes.ok) throw new Error(`HTTP ${forecastRes.status} fetching forecast`);

        const obs = (await obsRes.json()).properties;
        const periods = ((await forecastRes.json()).properties || {}).periods || [];

        // NWS observations are always SI units (°C, km/h); the /forecast
        // endpoint's periods, by contrast, come back already in °F.
        const cToF = c => (c === null || c === undefined) ? null : Math.round(c * 9 / 5 + 32);
        const kmhToMph = k => (k === null || k === undefined) ? null : Math.round(k * 0.621371);

        const currentTemp = cToF(obs.temperature && obs.temperature.value);
        const windSpeed = kmhToMph(obs.windSpeed && obs.windSpeed.value);
        const windDirCompass = degToCompass(obs.windDirection && obs.windDirection.value);
        const humidity = (obs.relativeHumidity && obs.relativeHumidity.value != null) ? Math.round(obs.relativeHumidity.value) : null;
        const feelsLikeC = (obs.heatIndex && obs.heatIndex.value) ?? (obs.windChill && obs.windChill.value) ?? (obs.temperature && obs.temperature.value);
        const feelsLike = cToF(feelsLikeC);
        const conditions = obs.textDescription || '--';

        // Forecast periods are always chronological but may start mid-day or
        // mid-night depending on what time it is, so pick by isDaytime rather
        // than by fixed index to reliably get "today" vs "tomorrow".
        const daytimePeriods = periods.filter(p => p.isDaytime);
        const nighttimePeriods = periods.filter(p => !p.isDaytime);
        const dailyHigh = daytimePeriods[0] ? daytimePeriods[0].temperature : null;
        const dailyLow = nighttimePeriods[0] ? nighttimePeriods[0].temperature : null;
        const synopsis = (daytimePeriods[0] || periods[0] || {}).detailedForecast || '--';

        document.getElementById('current-temp').textContent = currentTemp !== null ? `${currentTemp}°F` : '--°F';
        const stickyTempEl = document.getElementById('sticky-temp-value');
        if (stickyTempEl) stickyTempEl.textContent = currentTemp !== null ? `${currentTemp}°F` : '--°F';
        document.getElementById('current-condition').textContent = conditions;
        document.getElementById('high-low').innerHTML = `H: <span class="temp-high">${dailyHigh ?? '--'}°</span> / L: <span class="temp-low">${dailyLow ?? '--'}°</span>`;
        document.getElementById('wind-speed-value').textContent = windSpeed !== null ? windSpeed : '--';
        document.getElementById('wind-direction').textContent = windDirCompass ? `from ${windDirCompass}` : '';
        document.getElementById('forecast-synopsis').querySelector('p').textContent = synopsis;
        document.getElementById('humidity').textContent = `Humidity: ${humidity !== null ? humidity : '--'}%`;
        document.getElementById('feels-like').textContent = `Feels like: ${feelsLike !== null ? feelsLike : '--'}°`;

        // Current-conditions icon -- NWS hosts these directly, so no local
        // icon set/mapping to maintain.
        const currentIconEl = document.getElementById('current-icon');
        if (currentIconEl) {
            if (obs.icon) {
                currentIconEl.src = obs.icon;
                currentIconEl.alt = conditions;
                currentIconEl.style.display = '';
            } else {
                currentIconEl.style.display = 'none';
            }
        }

        // Wind vane: rotate the needle to the compass bearing the wind is
        // blowing FROM. The needle shape (in index.html) has its tip at the
        // rotation pivot and its tail at the outer radius, so the tip stays
        // visually fixed at center while the tail sweeps to the source
        // direction -- reads as "wind flowing in from there" rather than
        // "arrow traveling that way." At rest (0deg) the tail points at N.
        // Calm/variable wind (no direction value) just leaves the needle at
        // rest with no label.
        const windDirDeg = obs.windDirection && obs.windDirection.value;
        const needleEl = document.getElementById('wind-vane-needle');
        const vaneLabelEl = document.getElementById('wind-vane-label');
        if (needleEl) {
            // Set the CSS transform *property* (not the SVG transform
            // attribute) -- the transition: transform rule on this element
            // makes the browser prefer the CSS property, which defaults to
            // none if never set via CSS, silently overriding an
            // attribute-based rotation and leaving the needle stuck at rest.
            needleEl.style.transform = `rotate(${windDirDeg ?? 0}deg)`;
        }
        if (vaneLabelEl) {
            vaneLabelEl.textContent = windDirCompass ? `${windDirCompass} ${windSpeed ?? '--'} mph` : '';
        }

        // Forecast strip: 5 days/nights (10 periods) with icons, per period.
        const forecastStripEl = document.getElementById('forecast-strip');
        if (forecastStripEl) {
            forecastStripEl.innerHTML = periods.slice(0, 10).map(p => `
                <div class="forecast-card">
                    <div class="forecast-card-label">${p.name}</div>
                    ${p.icon ? `<img src="${p.icon}" alt="${p.shortForecast || ''}">` : ''}
                    <div class="forecast-card-temp">${p.temperature ?? '--'}°</div>
                    <div class="forecast-card-short">${p.shortForecast || ''}</div>
                </div>
            `).join('');
        }

    } catch (error) {
        console.error("Could not fetch current weather from NWS:", error);
        if (typeof logDiagError === 'function') logDiagError("NWS current weather", error);
        const locationEl = document.getElementById('weather-location');
        if (locationEl) {
            locationEl.textContent = "Weather data unavailable.";
        }
    }
}

// --- Initialize Charts and Load Initial Data ---
document.addEventListener('DOMContentLoaded', () => {
    displayCurrentWeather();
    // Chart.js's default text/grid colors assume a light page; on this dark
    // theme they left legends and gridlines close to invisible.
    if (typeof Chart !== 'undefined') {
        Chart.defaults.color = '#b0bec5';
        Chart.defaults.borderColor = 'rgba(255, 255, 255, 0.08)';
    }
    //console.log("DEBUG: DOM loaded, initializing charts.");
    if (typeof TEMP_MONITOR_DEVICE_ID === 'undefined' || typeof TEMP_MONITOR_HISTORY_CSV_URL === 'undefined') {
        console.error("DEBUG: Configuration variables from config.js seem to be missing!");
        tempMonitorStatusElement.textContent = "Config Error!";
        tempMonitorStatusElement.style.color = 'red';
        sumpMonitorStatusElement.textContent = "Config Error!";
        sumpMonitorStatusElement.style.color = 'red';
        return;
    }

    // Initialize all charts
    fridgeChartInstance = createChart('fridgeChart', 'Fridge Temp (°F)', 'rgb(255, 99, 132)');
        // Add HeaterStatus dataset to fridge chart
        if (fridgeChartInstance) {
            fridgeChartInstance.data.datasets.push({
                label: 'Heater Status',
                data: heaterStatusHistory,
                borderColor: 'rgb(214, 143, 61)',
                backgroundColor: 'rgba(214, 143, 61, 0.15)',
                yAxisID: 'y2',
                stepped: true,
                pointRadius: 0,             // hide data points
                borderWidth: 2,
                fill: 'origin'
            });
        
            fridgeChartInstance.options.scales.y2 = {
                position: 'right',
                title: {
                    display: true,
                    text: 'Heater Status',
                    color: 'rgb(214, 143, 61)'
                },
                min: 0,
                max: 1,
                ticks: {
                    stepSize: 1,
                    color: 'rgb(214, 143, 61)'
                },
                grid: {
                    drawOnChartArea: false
                }
            };
        
            fridgeChartInstance.update();
        }
    freezerChartInstance = createChart('freezerChart', 'Chest Freezer Temp (°F)', 'rgb(54, 162, 235)');
    freezer2ChartInstance = createChart('freezer2Chart', 'Freezer Temp (°F)', 'rgb(153, 102, 255)');
    garageChartInstance = createChart('garageChart', 'Garage Temp (°F)', 'rgb(75, 192, 192)');

    // First, check if the garage chart was created successfully
    if (garageChartInstance) {
        // Then, push the new dataset to THAT specific chart instance.
        // parsing: false + {x, y} data points (set in refreshKatyWeatherChart)
        // since this now runs on its own ~5-min KATY refresh cadence, with its
        // own timestamps independent of the garage sensor's own reporting times.
        garageChartInstance.data.datasets.push({
            label: 'Outdoor Temp (°F)',
            data: [],
            parsing: false,
            borderColor: 'rgb(255, 99, 132)', // A different color for the outdoor temp
            borderWidth: 2,
            fill: false,
            //borderDash: [5, 5],         // optional dashed line
            pointRadius: 0,             // hide data points
            tension: 0.4,
            yAxisID: 'y' // Ensure this matches the garage chart's y-axis ID
        });
        // Update the chart to show the newly added data
        garageChartInstance.update();
    }
    sumpTempChartInstance = createChart('sumpTempChart', 'Basement Temperature (°F)', 'rgb(255, 206, 86)');
    sumpRuntimeChartInstance = createChart('sumpRuntimeChart', 'Sump Runtime (sec)', 'rgb(255, 159, 64)', 'Runtime (seconds)');

    const sumpSinceRunCtx = document.getElementById('sumpSinceRunChart').getContext('2d');
    sumpSinceRunChartInstance = new Chart(sumpSinceRunCtx, {
        type: 'line', // The base type is line
        data: {
            labels: [], // Populated later
            datasets: [{
                label: 'Time Since Last Cycle (min)',
                data: [],
                borderColor: 'rgb(201, 203, 207)',
                yAxisID: 'y_minutes', // Assign to the left axis
                tension: 0.1,
                pointRadius: 0,
            }, {
                label: 'Precipitation (in)',
                data: [],
                backgroundColor: 'rgba(54, 162, 235, 0.5)', // Blue for rain
                borderColor: 'rgba(54, 162, 235, 1)',
                yAxisID: 'y_precip', // Assign to the new right axis
                type: 'bar', // Display precipitation as bars
                barPercentage: 0.9,  // ← Add this (0-1, higher = wider bars)
                categoryPercentage: 1.0  // ← Add this (0-1, higher = wider bars)
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: {
                    type: 'time',
                },
                y_minutes: { // Configuration for the left Y-axis (Minutes)
                    type: 'linear',
                    display: true,
                    position: 'left',
                    title: {
                        display: true,
                        text: 'Minutes',
                        color: 'rgb(201, 203, 207)'
                    },
                    ticks: {
                        color: 'rgb(201, 203, 207)'
                    }
                },
                y_precip: { // Configuration for the new right Y-axis (Precipitation)
                    type: 'linear',
                    display: true,
                    position: 'right',
                    title: {
                        display: true,
                        text: 'Precipitation (in)',
                        color: 'rgba(54, 162, 235, 1)'
                    },
                    grid: {
                        drawOnChartArea: false, // Only draw grid for the left axis
                    },
                    ticks: {
                        beginAtZero: true,
                        color: 'rgba(54, 162, 235, 1)'
                    }
                }
            },
            plugins: {
                zoom: {
                    pan: {
                        enabled: false,
                        mode: 'x'
                    },
                    zoom: {
                        wheel: {
                            enabled: false
                        },
                        pinch: {
                            enabled: false
                        },
                        mode: 'x'
                    }
                }
            }
        }
    });
    // Double-click to reset pan/zoom back to the full range
    document.getElementById('sumpSinceRunChart').addEventListener('dblclick', () => sumpSinceRunChartInstance.resetZoom());
  
    // ======================= INITIALIZE THE RunsPerDay CHART =======================
    sumpRunsPerDayChartInstance = createChart('sumpRunsPerDayChart', 'Total Cycles', 'rgb(129, 201, 149)', 'Number of Runs');
if (sumpRunsPerDayChartInstance) {
    sumpRunsPerDayChartInstance.config.type = 'bar'; // Set chart type to bar

    // --- Customize the tooltip to show the full date ---
    sumpRunsPerDayChartInstance.options.plugins.tooltip = {
        callbacks: {
            title: function(tooltipItems) {
                // The 'label' property of the first tooltip item contains our date string
                return tooltipItems[0].label;
            }
        }
    };

    sumpRunsPerDayChartInstance.update();
}

    // ======================= INITIALIZE THE KATY WEATHER DETAIL CHARTS =======================
    // Temp/humidity/pressure at KATY's native ~5-min resolution (hourly,
    // top-of-the-hour values, for the 1-week range -- see
    // fetchKatyWeatherDetail). Separate from the precip fix: this stays on
    // raw NWS/KATY observations since none of these fields have shown a
    // problem, unlike KATY's broken precip sensor.
    const katyWeatherCtx = document.getElementById('katyWeatherChart')?.getContext('2d');
    if (katyWeatherCtx) {
        katyWeatherChartInstance = new Chart(katyWeatherCtx, {
            type: 'line',
            data: {
                labels: [],
                datasets: [
                    { label: 'Humidity (%)', data: [], borderColor: 'rgb(54, 162, 235)', yAxisID: 'y_humidity', pointRadius: 0, borderWidth: 2, tension: 0.1 },
                    { label: 'Pressure (inHg)', data: [], borderColor: 'rgb(201, 203, 207)', yAxisID: 'y_pressure', pointRadius: 0, borderWidth: 2, tension: 0.1 }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'nearest', axis: 'x', intersect: false },
                scales: {
                    x: { type: 'time' },
                    y_humidity: {
                        type: 'linear', position: 'left', min: 0, max: 100,
                        title: { display: true, text: 'Humidity (%)', color: 'rgb(54, 162, 235)' },
                        ticks: { color: 'rgb(54, 162, 235)' }
                    },
                    y_pressure: {
                        type: 'linear', position: 'right', offset: true,
                        min: 28.2, max: 31.5,
                        title: { display: true, text: 'Pressure (inHg)', color: 'rgb(201, 203, 207)' },
                        grid: { drawOnChartArea: false },
                        ticks: { color: 'rgb(201, 203, 207)' }
                    }
                },
                plugins: {
                    legend: { display: true },
                    zoom: {
                        pan: { enabled: false, mode: 'x' },
                        zoom: { wheel: { enabled: false }, pinch: { enabled: false }, mode: 'x' }
                    }
                }
            }
        });
        // Double-click to reset pan/zoom back to the full range
        document.getElementById('katyWeatherChart').addEventListener('dblclick', () => katyWeatherChartInstance.resetZoom());
    }

    // Wind: Speed + Gusts as lines, Direction as sparse rotated triangle
    // markers sitting directly on the speed line (one per hour, regardless
    // of the chart's overall resolution, so it doesn't get busy) -- no
    // separate 0-360 axis needed since the markers use the same mph scale.
    const katyWindCtx = document.getElementById('katyWindChart')?.getContext('2d');
    if (katyWindCtx) {
        katyWindChartInstance = new Chart(katyWindCtx, {
            type: 'line',
            data: {
                labels: [],
                datasets: [
                    { label: 'Wind Speed (mph)', data: [], borderColor: 'rgb(75, 192, 192)', yAxisID: 'y_wind', pointRadius: 0, borderWidth: 2, tension: 0.1 },
                    { label: 'Wind Gusts (mph)', data: [], borderColor: 'rgb(255, 159, 64)', yAxisID: 'y_wind', pointRadius: 0, borderWidth: 1, borderDash: [4, 4], tension: 0.1 },
                    {
                        label: 'Wind Direction', data: [], yAxisID: 'y_wind',
                        showLine: false, parsing: false,
                        // pointStyle is set per-point in refreshKatyWeatherChart
                        // to pre-rotated custom arrow icons (see
                        // createWindArrowIcon) -- Chart.js's built-in point
                        // styles (triangle, etc.) are filled/symmetric shapes
                        // that don't read clearly as "pointing" in a direction.
                        pointStyle: [], pointRadius: 9,
                        borderColor: 'rgb(153, 102, 255)', backgroundColor: 'rgb(153, 102, 255)'
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'nearest', axis: 'x', intersect: false },
                scales: {
                    x: { type: 'time' },
                    y_wind: {
                        // Shared by Speed, Gusts, and Direction -- colored to
                        // match Wind Speed (the primary series) since a
                        // shared axis can't match every line at once.
                        type: 'linear', position: 'left', min: 0,
                        title: { display: true, text: 'Wind (mph)', color: 'rgb(75, 192, 192)' },
                        ticks: { color: 'rgb(75, 192, 192)' }
                    }
                },
                plugins: {
                    legend: { display: true },
                    zoom: {
                        pan: { enabled: false, mode: 'x' },
                        zoom: { wheel: { enabled: false }, pinch: { enabled: false }, mode: 'x' }
                    }
                }
            }
        });
        document.getElementById('katyWindChart').addEventListener('dblclick', () => katyWindChartInstance.resetZoom());
    }

    // Nest thermostat: Indoor Temp + Humidity lines, plus two stepped 0/1
    // overlays (Heating in red, Cooling in blue) sharing a small hidden axis
    // -- mutually exclusive in practice, so they never visually conflict.
    const nestCtx = document.getElementById('nestChart')?.getContext('2d');
    if (nestCtx) {
        nestChartInstance = new Chart(nestCtx, {
            type: 'line',
            data: {
                labels: [],
                datasets: [
                    { label: 'Indoor Temp (°F)', data: [], borderColor: 'rgb(255, 206, 86)', yAxisID: 'y_temp', pointRadius: 0, borderWidth: 2, tension: 0.1 },
                    {
                        // Same source, color, and independent-timestamp
                        // approach as the Garage chart's Outdoor Temp overlay
                        // (parsing: false + {x,y} points set in
                        // refreshKatyWeatherChart) -- shares the y_temp axis
                        // with Indoor Temp rather than getting its own scale,
                        // same choice already made for the Garage chart, and
                        // consistent since both are °F. The axis itself stays
                        // colored to match Indoor Temp (the primary series),
                        // same convention as the Wind chart's shared axis.
                        label: 'Outdoor Temp (°F)', data: [], parsing: false,
                        borderColor: 'rgb(255, 99, 132)', yAxisID: 'y_temp',
                        pointRadius: 0, borderWidth: 2, tension: 0.4
                    },
                    { label: 'Humidity (%)', data: [], borderColor: 'rgb(54, 162, 235)', yAxisID: 'y_humidity', pointRadius: 0, borderWidth: 2, tension: 0.1 },
                    {
                        label: 'Heating', data: [], yAxisID: 'y_hvac',
                        borderColor: 'rgba(255, 107, 107, 0.8)', backgroundColor: 'rgba(255, 107, 107, 0.25)',
                        stepped: true, pointRadius: 0, borderWidth: 1, fill: 'origin'
                    },
                    {
                        label: 'Cooling', data: [], yAxisID: 'y_hvac',
                        borderColor: 'rgba(84, 160, 255, 0.8)', backgroundColor: 'rgba(84, 160, 255, 0.25)',
                        stepped: true, pointRadius: 0, borderWidth: 1, fill: 'origin'
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'nearest', axis: 'x', intersect: false },
                scales: {
                    x: { type: 'time' },
                    y_temp: {
                        type: 'linear', position: 'left',
                        title: { display: true, text: 'Temp (°F)', color: 'rgb(255, 206, 86)' },
                        ticks: { color: 'rgb(255, 206, 86)' }
                    },
                    y_humidity: {
                        type: 'linear', position: 'right', min: 0, max: 100,
                        title: { display: true, text: 'Humidity (%)', color: 'rgb(54, 162, 235)' },
                        grid: { drawOnChartArea: false },
                        ticks: { color: 'rgb(54, 162, 235)' }
                    },
                    y_hvac: {
                        display: false, min: 0, max: 1
                    }
                },
                plugins: {
                    legend: { display: true },
                    zoom: {
                        pan: { enabled: false, mode: 'x' },
                        zoom: { wheel: { enabled: false }, pinch: { enabled: false }, mode: 'x' }
                    }
                }
            }
        });
    }

    // Aquarium chart — dual independent Y-axes (water left, ambient right)
    const aquariumCtx = document.getElementById('aquariumChart');
    if (aquariumCtx) {
        aquariumChartInstance = new Chart(aquariumCtx.getContext('2d'), {
            type: 'line',
            data: {
                datasets: [
                    {
                        label: 'Water Temp (°F)',
                        data: [],
                        parsing: false,
                        borderColor: 'rgb(54, 162, 235)',
                        borderWidth: 2,
                        pointRadius: 0,
                        fill: false,
                        tension: 0.1,
                        yAxisID: 'y_water'
                    },
                    {
                        label: 'Ambient Temp (°F)',
                        data: [],
                        parsing: false,
                        borderColor: 'rgb(255, 159, 64)',
                        borderWidth: 2,
                        pointRadius: 0,
                        fill: false,
                        tension: 0.1,
                        yAxisID: 'y_ambient'
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'nearest', axis: 'x', intersect: false },
                scales: {
                    x: { type: 'time' },
                    y_water: {
                        type: 'linear',
                        position: 'left',
                        beginAtZero: false,
                        title: { display: true, text: 'Water (°F)', color: 'rgb(54, 162, 235)' },
                        ticks: { color: 'rgb(54, 162, 235)' }
                    },
                    y_ambient: {
                        type: 'linear',
                        position: 'right',
                        beginAtZero: false,
                        title: { display: true, text: 'Ambient (°F)', color: 'rgb(255, 159, 64)' },
                        ticks: { color: 'rgb(255, 159, 64)' },
                        grid: { drawOnChartArea: false }
                    }
                },
                plugins: {
                    legend: { display: true },
                    zoom: {
                        pan: { enabled: false, mode: 'x' },
                        zoom: { wheel: { enabled: false }, pinch: { enabled: false }, mode: 'x' }
                    }
                }
            }
        });
        aquariumCtx.addEventListener('dblclick', () => aquariumChartInstance.resetZoom());
    }

    // HVAC run time per day: heating/cooling hours as bars, the day's average
    // outdoor temperature as a line on its own right-hand axis.
    const hvacDailyCtx = document.getElementById('hvacDailyChart')?.getContext('2d');
    if (hvacDailyCtx) {
        hvacDailyChartInstance = new Chart(hvacDailyCtx, {
            type: 'bar',
            data: {
                labels: [],
                datasets: [
                    { label: 'Heating (hours)', data: [], backgroundColor: 'rgba(255, 107, 107, 0.7)', yAxisID: 'y_hours' },
                    { label: 'Cooling (hours)', data: [], backgroundColor: 'rgba(84, 160, 255, 0.7)', yAxisID: 'y_hours' },
                    { label: 'Avg Outdoor Temp (°F)', data: [], type: 'line', borderColor: 'rgb(255, 206, 86)', backgroundColor: 'rgb(255, 206, 86)', yAxisID: 'y_outdoor', pointRadius: 2, borderWidth: 2, tension: 0.2, spanGaps: true }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                scales: {
                    y_hours: {
                        type: 'linear', position: 'left', beginAtZero: true,
                        title: { display: true, text: 'Run time (hours)' }
                    },
                    y_outdoor: {
                        type: 'linear', position: 'right',
                        title: { display: true, text: 'Outdoor (°F)', color: 'rgb(255, 206, 86)' },
                        ticks: { color: 'rgb(255, 206, 86)' },
                        grid: { drawOnChartArea: false }
                    }
                },
                plugins: {
                    legend: { display: true },
                    title: { display: true, text: 'HVAC Run Time per Day' },
                    tooltip: {
                        callbacks: {
                            label: ctx => {
                                const v = ctx.parsed.y;
                                if (v === null || v === undefined) return `${ctx.dataset.label}: --`;
                                return `${ctx.dataset.label}: ${v.toFixed(1)}`;
                            }
                        }
                    }
                }
            }
        });
    }

    // Dashed low/high limit lines on the charts whose cards have limits.
    // Only one limited series per chart gets lines, so there's never a
    // question of which axis a line belongs to.
    setLimitLines(fridgeChartInstance, 'fridge');
    setLimitLines(freezerChartInstance, 'freezer');
    setLimitLines(freezer2ChartInstance, 'freezer2');
    setLimitLines(garageChartInstance, 'garage');
    setLimitLines(sumpTempChartInstance, 'sumpTemp');
    setLimitLines(nestChartInstance, 'nestTemp', 'y_temp');
    setLimitLines(aquariumChartInstance, 'aquariumWater', 'y_water');

    // Start SSE connections
    connectTempMonitorSSE();
    connectSumpMonitorSSE();

    // Load initial historical data based on default dropdown selection
    const initialHours = parseInt(document.getElementById('history-range').value, 10);
    currentSumpRangeHours = initialHours;
    refreshAllData(initialHours, { includeTempHistory: true });

    // Periodically rebuild the slow-changing widgets from source data. The
    // fridge/freezer/garage charts aren't in this loop -- the live stream
    // keeps them current -- and the sheet/KATY fetches are internally cached,
    // so this never downloads more often than each source actually changes.
    setInterval(() => {
        refreshAllData(currentSumpRangeHours, { includeTempHistory: false });
    }, SUMP_CHART_REFRESH_INTERVAL_MS);

    // Current conditions + forecast (the outdoor temp in the top bar).
    setInterval(displayCurrentWeather, 10 * 60 * 1000);

    // Diagnostics panel: render immediately, then keep the relative "X ago"
    // fields (weather cache age, sump chart refresh age, CSV freshness)
    // ticking even when no new event has come in.
    renderDiagnostics();
    renderAquariumReadingAge();
    setInterval(() => {
        renderDiagnostics();
        renderAquariumReadingAge();
        renderMeterStatuses();
    }, 30 * 1000);

    // "Time Since Last Cycle" ticks continuously client-side rather than
    // only updating once per live sumpData event (see connectSumpMonitorSSE
    // and processSumpAnalytics for how lastSumpCycleTimestamp gets set).
    setInterval(() => {
        if (sumpSinceRunElement && lastSumpCycleTimestamp !== null) {
            sumpSinceRunElement.textContent = formatDurationAutoScale(Date.now() - lastSumpCycleTimestamp);
        }
    }, 1000);

    // Live-stream watchdog: both boards publish every ~2 minutes, so a
    // stream that has been silent for several minutes is more likely a dead
    // connection (which EventSource can't always detect by itself) than a
    // quiet device. Reconnecting is cheap and harmless if the device really
    // is offline.
    setInterval(() => {
        const now = Date.now();
        if (now - Math.max(diagState.tempLastEventMs || 0, tempConnectStartedMs) > SSE_SILENCE_RECONNECT_MS) connectTempMonitorSSE();
        if (now - Math.max(diagState.sumpLastEventMs || 0, sumpConnectStartedMs) > SSE_SILENCE_RECONNECT_MS) connectSumpMonitorSSE();
    }, 60 * 1000);
});

// One place that knows every data source, used by the initial load, the
// periodic timer, the range dropdown, and the return-from-background handler.
function refreshAllData(rangeHours, { includeTempHistory = false } = {}) {
    if (includeTempHistory) fetchTempMonitorHistoricalData(rangeHours);
    fetchSumpHistoricalData(rangeHours);
    fetchSumpAnalyticsData();
    refreshKatyWeatherChart(rangeHours);
    refreshNestData(rangeHours);
    fetchAquariumData(rangeHours);
    fetchMeterData(rangeHours);
}

// --- Event Listener for History Range Dropdown ---
document.getElementById('history-range').addEventListener('change', function() {
    const selectedHours = parseInt(this.value, 10);
    currentSumpRangeHours = selectedHours;
    refreshAllData(selectedHours, { includeTempHistory: true });
});

// --- Coming back to the tab ---
// A phone suspends a background tab: timers stop and the live streams are
// dropped. After any real absence, reconnect and reload everything right
// away instead of showing old numbers until the next timer tick.
let tabHiddenSinceMs = null;
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        tabHiddenSinceMs = Date.now();
        return;
    }
    const awayMs = tabHiddenSinceMs ? Date.now() - tabHiddenSinceMs : 0;
    tabHiddenSinceMs = null;
    if (awayMs < 2 * 60 * 1000) return;

    connectTempMonitorSSE();
    connectSumpMonitorSSE();
    displayCurrentWeather();
    fetchFridgeHeaterState();
    refreshAllData(currentSumpRangeHours, { includeTempHistory: true });
    refreshSphere();
});

// Live fridge/freezer/garage points received since page load. Kept
// separately from the chart arrays so that rebuilding the charts from the
// (cached, slightly older) sheet on a range change doesn't drop the newest
// readings off the right-hand edge.
let liveTempPoints = [];
const LIVE_TEMP_POINTS_MAX = 6000; // ~8 days at one point per 2 minutes

function toFiniteOrNull(v) {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : null;
}

// Shows one live temperature. No value (the temp monitor leaves out a probe
// it has no good reading from) shows "--" rather than the last number.
function setTempCard(el, value, key) {
    if (!el) return;
    const v = toFiniteOrNull(value);
    el.textContent = v === null ? '--' : v.toFixed(1);
    applyCardLimit(el, v, key);
}

// The second freezer's card and chart stay hidden until its probe has data.
function showFreezer2() {
    const card = document.getElementById('freezer2-card');
    const box = document.getElementById('freezer2-chart-container');
    if (!card || !card.hidden) return;
    card.hidden = false;
    if (box) box.hidden = false;
    if (freezer2ChartInstance) freezer2ChartInstance.resize();
}

function updateTempCharts() {
    if (fridgeChartInstance) {
        fridgeChartInstance.data.labels = timeHistory;
        fridgeChartInstance.data.datasets[0].data = fridgeHistory;
        fridgeChartInstance.data.datasets[1].data = heaterStatusHistory;
        fridgeChartInstance.update();
    }
    if (freezerChartInstance) {
        freezerChartInstance.data.labels = timeHistory;
        freezerChartInstance.data.datasets[0].data = freezerHistory;
        freezerChartInstance.update();
    }
    if (freezer2History.some(v => v !== null)) showFreezer2();
    if (freezer2ChartInstance) {
        freezer2ChartInstance.data.labels = timeHistory;
        freezer2ChartInstance.data.datasets[0].data = freezer2History;
        freezer2ChartInstance.update();
    }
    // NOTE: the garage chart's Outdoor Temp overlay (datasets[1]) is managed
    // independently by refreshKatyWeatherChart(), with its own timestamps.
    if (garageChartInstance) {
        garageChartInstance.data.labels = timeHistory;
        garageChartInstance.data.datasets[0].data = garageHistory;
        garageChartInstance.update();
    }
}

// H/L values and heater run time for whatever is currently in the chart
// arrays -- called after a history load AND after every live point, so the
// numbers on the cards always describe the same window the charts show.
function renderTempStats() {
    const fmt = v => (v === null || v === undefined || !Number.isFinite(v)) ? '--' : v.toFixed(0);
    const setStats = (id, mm) => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = `H: <span class="temp-high">${fmt(mm.max)}°</span> / L: <span class="temp-low">${fmt(mm.min)}°</span>`;
    };
    setStats('fridge-stats', calculateMinMax(fridgeHistory));
    setStats('freezer-stats', calculateMinMax(freezerHistory));
    setStats('freezer2-stats', calculateMinMax(freezer2History));
    setStats('garage-stats', calculateMinMax(garageHistory));

    // Heater run time: sum of every ON stretch within the window. A stretch
    // still running at the end of the data counts up to the last point.
    let totalHeaterRunTimeMs = 0;
    let runStartMs = null;
    for (let i = 0; i < timeHistory.length; i++) {
        const t = timeHistory[i].getTime();
        const on = heaterStatusHistory[i] === 1;
        if (on && runStartMs === null) {
            runStartMs = t;
        } else if (!on && runStartMs !== null) {
            totalHeaterRunTimeMs += t - runStartMs;
            runStartMs = null;
        }
    }
    if (runStartMs !== null && timeHistory.length > 0) {
        totalHeaterRunTimeMs += timeHistory[timeHistory.length - 1].getTime() - runStartMs;
    }

    if (liveHeaterValueElement) {
        const totalSeconds = totalHeaterRunTimeMs / 1000;
        if (totalSeconds >= 5400) {
            const hours = Math.floor(totalSeconds / 3600);
            const minutes = Math.floor((totalSeconds % 3600) / 60);
            liveHeaterValueElement.textContent = minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
        } else if (totalSeconds > 60) {
            liveHeaterValueElement.textContent = `${(totalSeconds / 60).toFixed(1)} min`;
        } else {
            liveHeaterValueElement.textContent = `${Math.round(totalSeconds)} s`;
        }
    }
}

function fetchTempMonitorHistoricalData(rangeHours = 1) {
    console.log(`DEBUG: Loading Temp Monitor history for last ${rangeHours} hours.`);

    if (!TEMP_MONITOR_HISTORY_CSV_URL || TEMP_MONITOR_HISTORY_CSV_URL.includes("YOUR_")) {
        console.error("DEBUG: TEMP_MONITOR_HISTORY_CSV_URL is not set or still a placeholder.");
        return;
    }

    fetchCsvLines(TEMP_MONITOR_HISTORY_CSV_URL, TEMP_CSV_MAX_AGE_MS, { keepDays: 8 })
        .then(lines => {
            if (lines.length <= 1) {
                console.warn("DEBUG: Temp CSV has no data rows.");
                return;
            }

            // Diagnostics: how fresh is the underlying Google Sheet, from
            // the raw last row regardless of the selected range.
            const lastRawTs = new Date(lines[lines.length - 1].split(',')[0]);
            if (!isNaN(lastRawTs.getTime())) {
                diagState.tempCsvLatest = lastRawTs.getTime();
                renderDiagnostics();
            }

            // Rows are chronological, so read back from the newest row and
            // stop at the first one older than the selected range, rather
            // than date-parsing the whole sheet.
            const cutoffMs = Date.now() - rangeHours * 3600000;
            const points = [];
            // The second freezer's column is found by its heading, so it can
            // be added anywhere after the original six. -1 until it exists.
            const f2Col = lines[0].split(',').findIndex(h => /^\W*freezer\s*2\W*$/i.test(h));
            for (let i = lines.length - 1; i >= 1; i--) {
                const cols = lines[i].split(',');
                if (cols.length < 6) continue; // short/blank row
                const ts = new Date(cols[0]);
                const tsMs = ts.getTime();
                if (isNaN(tsMs)) continue;
                if (tsMs < cutoffMs) break;
                points.push({
                    ts,
                    garage: toFiniteOrNull(cols[1]),
                    freezer: toFiniteOrNull(cols[2]),
                    freezer2: f2Col >= 0 ? toFiniteOrNull(cols[f2Col]) : null,
                    fridge: toFiniteOrNull(cols[3]),
                    heaterStatus: parseInt(cols[5], 10) === 1 ? 1 : 0
                });
            }
            points.reverse();

            // Add live points the sheet doesn't have yet (the sheet copy
            // may be a few minutes old; see liveTempPoints).
            const lastSheetMs = points.length > 0 ? points[points.length - 1].ts.getTime() : 0;
            for (const p of liveTempPoints) {
                const t = p.ts.getTime();
                if (t > lastSheetMs + 30000 && t >= cutoffMs) points.push(p);
            }

            timeHistory.length = 0;
            fridgeHistory.length = 0;
            freezerHistory.length = 0;
            freezer2History.length = 0;
            garageHistory.length = 0;
            heaterStatusHistory.length = 0;
            for (const p of points) {
                timeHistory.push(p.ts);
                fridgeHistory.push(p.fridge);
                freezerHistory.push(p.freezer);
                freezer2History.push(p.freezer2);
                garageHistory.push(p.garage);
                heaterStatusHistory.push(p.heaterStatus);
            }

            console.log(`DEBUG: Loaded ${timeHistory.length} points of fridge/freezer/garage history.`);

            updateTempCharts();
            renderTempStats();

            // Until the first live event arrives (up to 2 minutes after the
            // page opens), show the newest sheet row on the cards -- but
            // only if it is recent enough to pass for "now".
            if (diagState.tempLastEventMs === null && points.length > 0) {
                const last = points[points.length - 1];
                if (Date.now() - last.ts.getTime() < 15 * 60 * 1000) {
                    if (last.fridge !== null) { liveFridgeElement.textContent = last.fridge.toFixed(1); applyCardLimit(liveFridgeElement, last.fridge, 'fridge'); }
                    if (last.freezer !== null) { liveFreezerElement.textContent = last.freezer.toFixed(1); applyCardLimit(liveFreezerElement, last.freezer, 'freezer'); }
                    if (last.freezer2 !== null) setTempCard(liveFreezer2Element, last.freezer2, 'freezer2');
                    if (last.garage !== null) { liveGarageElement.textContent = last.garage.toFixed(1); applyCardLimit(liveGarageElement, last.garage, 'garage'); }
                    if (liveHeaterStatusElement) liveHeaterStatusElement.textContent = last.heaterStatus === 1 ? "On" : "Off";
                    tempMonitorLastUpdatedElement.textContent = `${last.ts.toLocaleTimeString()} (from history)`;
                }
            }
        })
        .catch(err => {
            logDiagError("Temp Monitor history fetch", err);
        });
}

// ── Aquarium state ──
// Stores the timestamp of the most recent non-offline reading from AIO,
// so the "last reading" age ticks continuously even between dashboard refreshes.
let aquariumLastReadingMs = null;

// ── Aquarium Monitor: fetch historical data from Adafruit IO JSON API ──
// Uses /api/v2/.../data (not the /feeds/name/csv web-download URL) so the
// response carries CORS headers and the browser can read it cross-origin.
// Feeds must be set to Public in Adafruit IO (Feed Info → Visibility → Public).
// ?limit=500 covers ~41 hours at 5-min logging. Increase if you want more history.
// Adafruit IO returns at most 1,000 points per request, newest first, so a
// long range is read in pages: each next page asks for points older than the
// oldest one received so far (end_time is exclusive), until the selected
// range is covered. `include` trims each point to the two fields used here.
async function fetchAioFeed(baseUrl, cutoffMs) {
    const hours = (Date.now() - cutoffMs) / 3600000;
    const perPage = Math.min(1000, Math.max(50, Math.ceil(hours * 12 * 1.15) + 5));
    const all = [];
    let endTime = null;
    for (let page = 0; page < 5; page++) {
        let url = `${baseUrl}?limit=${perPage}&include=value,created_at`;
        if (endTime) url += `&end_time=${encodeURIComponent(endTime)}`;
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const items = await resp.json();
        if (!Array.isArray(items) || items.length === 0) break;
        all.push(...items);
        const oldest = items[items.length - 1].created_at;
        if (items.length < perPage) break;
        if (new Date(oldest).getTime() <= cutoffMs) break;
        endTime = oldest;
    }
    return all;
}

function fetchAquariumData(rangeHours = 4) {
    if (typeof AQUARIUM_WATER_CSV_URL === 'undefined' ||
        AQUARIUM_WATER_CSV_URL.includes('your_adafruit_username')) {
        console.warn('Aquarium: AQUARIUM_WATER_CSV_URL not configured in config.js');
        const statusEl = document.getElementById('aquarium-status');
        if (statusEl) { statusEl.textContent = 'Config needed'; statusEl.style.color = 'orange'; }
        return;
    }

    const cutoff = new Date(Date.now() - rangeHours * 60 * 60 * 1000);
    const baseWater   = AQUARIUM_WATER_CSV_URL.split('?')[0];
    const baseAmbient = AQUARIUM_AMBIENT_CSV_URL.split('?')[0];

    Promise.all([
        fetchAioFeed(baseWater, cutoff.getTime()),
        fetchAioFeed(baseAmbient, cutoff.getTime())
    ])
    .then(([waterData, ambientData]) => {
        const water   = parseAioJson(waterData,   cutoff);
        const ambient = parseAioJson(ambientData, cutoff);

        // Update last-reading timestamp from the newest real (non-offline) row
        const newestTs = Math.max(
            water.latestTs   || 0,
            ambient.latestTs || 0
        );
        if (newestTs > 0) aquariumLastReadingMs = newestTs;

        updateAquariumCard(water, ambient);
        updateAquariumChart(water.points, ambient.points, rangeHours);

        diagState.aquariumConn = 'Connected';
        diagState.aquariumLastFetch = Date.now();

        const statusEl = document.getElementById('aquarium-status');
        if (statusEl) { statusEl.textContent = 'Live'; statusEl.style.color = 'green'; }
        renderAquariumReadingAge();
    })
    .catch(err => {
        console.error('Aquarium: fetch error:', err);
        diagState.aquariumConn = `Error: ${err.message}`;
        logDiagError('aquarium fetch', err);
        const statusEl = document.getElementById('aquarium-status');
        if (statusEl) { statusEl.textContent = 'Error'; statusEl.style.color = 'red'; }
    });
}

// Parse one AIO JSON feed (array returned by /api/v2/.../data).
// Each item has { value: "85.3", created_at: "2026-10-18T19:00:00Z", ... }.
// Skips -999 sentinel rows for min/max/latest (shows them as offline).
// Returns { latest, latestTs, min, max } for the selected time window.
function parseAioJson(dataArray, cutoff) {
    const OFFLINE = typeof AQUARIUM_OFFLINE_VALUE !== 'undefined' ? AQUARIUM_OFFLINE_VALUE : -999;
    let latest = null, latestTs = null, min = Infinity, max = -Infinity, count = 0;
    // True when the single newest row is the offline sentinel -- i.e. the
    // sensor is offline right now, even though older good readings exist.
    let newestOffline = null;
    const points = []; // {x: Date, y: number} for Chart.js (parsing: false)

    for (const item of (dataArray || [])) {
        const ts  = new Date(item.created_at);
        const val = parseFloat(item.value);
        if (isNaN(ts.getTime()) || isNaN(val)) continue;

        const isOffline = val <= OFFLINE + 1;
        if (newestOffline === null) newestOffline = isOffline; // AIO returns newest-first

        if (ts < cutoff) continue;

        // Skip offline sentinel for all statistics
        if (isOffline) continue;

        if (latest === null) {
            latest   = val;
            latestTs = ts.getTime();
        }
        if (val < min) min = val;
        if (val > max) max = val;
        points.push({ x: ts, y: val });
        count++;
    }

    // AIO returns newest-first; reverse so chart plots oldest→newest left→right
    points.reverse();

    return {
        latest:   latest,
        latestTs: latestTs,
        newestOffline: newestOffline === true,
        min:      count > 0 ? min : null,
        max:      count > 0 ? max : null,
        points
    };
}

// Compute rate of change for a sorted (oldest→newest) points array.
// Looks back up to windowMin minutes from the newest point; finds the
// oldest point within that window, computes delta and direction.
// Returns { delta, direction: 'rising'|'falling' } or null if not enough data.
function computeRateOfChange(points, windowMin) {
    if (!points || points.length < 2) return null;
    const newest = points[points.length - 1];
    const windowMs = windowMin * 60 * 1000;
    const cutoff = new Date(newest.x.getTime() - windowMs);

    // Walk backward from second-to-last to find oldest point inside the window
    let oldest = null;
    for (let i = points.length - 2; i >= 0; i--) {
        if (points[i].x >= cutoff) {
            oldest = points[i];
        } else {
            break;
        }
    }
    if (!oldest) return null;

    const delta = newest.y - oldest.y;
    return { delta, direction: delta >= 0 ? 'rising' : 'falling' };
}

// Populate the aquarium card elements
function updateAquariumCard(water, ambient) {
    const waterLiveEl  = document.getElementById('aquarium-water-live');
    const waterStatsEl = document.getElementById('aquarium-water-stats');
    const ambLiveEl    = document.getElementById('aquarium-ambient-live');
    const ambStatsEl   = document.getElementById('aquarium-ambient-stats');
    // Water current reading
    if (waterLiveEl) {
        if (water.latest !== null && !water.newestOffline) {
            waterLiveEl.textContent = water.latest.toFixed(1);
            applyCardLimit(waterLiveEl, water.latest, 'aquariumWater');
            waterLiveEl.style.color = '';
        } else {
            waterLiveEl.textContent  = 'Offline';
            applyCardLimit(waterLiveEl, null, 'aquariumWater');
            waterLiveEl.style.color  = 'var(--text-danger, #e24b4a)';
        }
    }

    // Water H/L stats (offline sentinels already excluded by parseAioJson)
    if (waterStatsEl) {
        const h = water.max !== null ? water.max.toFixed(1) + '°' : '--';
        const l = water.min !== null ? water.min.toFixed(1) + '°' : '--';
        waterStatsEl.innerHTML = `H: <span class="temp-high">${h}</span> / L: <span class="temp-low">${l}</span>`;
    }

    // Rate-of-change indicator
    const rocEl = document.getElementById('aquarium-roc');
    if (rocEl) {
        const windowMin   = typeof AQUARIUM_ROC_WINDOW_MIN  !== 'undefined' ? AQUARIUM_ROC_WINDOW_MIN  : 30;
        const thresholdF  = typeof AQUARIUM_ROC_THRESHOLD_F !== 'undefined' ? AQUARIUM_ROC_THRESHOLD_F : 1.0;
        const roc = computeRateOfChange(water.points, windowMin);
        if (roc && Math.abs(roc.delta) >= thresholdF) {
            const arrow = roc.direction === 'rising' ? '↑' : '↓';
            const sign  = roc.delta >= 0 ? '+' : '';
            rocEl.textContent = `${arrow} ${sign}${roc.delta.toFixed(1)}°F / ${windowMin} min`;
            rocEl.style.color   = roc.direction === 'rising' ? '#f0a500' : '#5bc8f5';
            rocEl.style.display = 'block';
        } else {
            rocEl.style.display = 'none';
        }
    }

    // Ambient current reading
    if (ambLiveEl) {
        if (ambient.latest !== null && !ambient.newestOffline) {
            ambLiveEl.textContent = ambient.latest.toFixed(1);
            applyCardLimit(ambLiveEl, ambient.latest, 'aquariumAmbient');
            ambLiveEl.style.color = '';
        } else {
            ambLiveEl.textContent = 'Offline';
            applyCardLimit(ambLiveEl, null, 'aquariumAmbient');
            ambLiveEl.style.color = 'var(--text-danger, #e24b4a)';
        }
    }

    // Ambient H/L stats
    if (ambStatsEl) {
        const h = ambient.max !== null ? ambient.max.toFixed(0) + '°' : '--';
        const l = ambient.min !== null ? ambient.min.toFixed(0) + '°' : '--';
        ambStatsEl.innerHTML = `H: <span class="temp-high">${h}</span> / L: <span class="temp-low">${l}</span>`;
    }

}

// Push new time-series data into the aquarium chart and pin the X-axis to the
// selected history window so Chart.js doesn't pad to midnight boundaries.
function updateAquariumChart(waterPoints, ambientPoints, rangeHours) {
    if (!aquariumChartInstance) return;
    aquariumChartInstance.data.datasets[0].data = waterPoints;
    aquariumChartInstance.data.datasets[1].data = ambientPoints;
    const now = Date.now();
    aquariumChartInstance.options.scales.x.max = now;
    aquariumChartInstance.options.scales.x.min = now - rangeHours * 3600000;
    aquariumChartInstance.update();
}

// Render the "last reading" age — called by the shared diagnostics setInterval
// so it ticks continuously without needing an AIO refetch.
function renderAquariumReadingAge() {
    const ageEl = document.getElementById('aquarium-reading-age');
    if (!ageEl) return;
    if (!aquariumLastReadingMs) { ageEl.textContent = '--'; return; }

    const diffSec = Math.round((Date.now() - aquariumLastReadingMs) / 1000);
    let ageStr;
    if (diffSec < 5)        ageStr = 'just now';
    else if (diffSec < 60)  ageStr = `${diffSec}s ago`;
    else if (diffSec < 3600) ageStr = `${Math.round(diffSec / 60)}m ago`;
    else                     ageStr = `${(diffSec / 3600).toFixed(1)}h ago`;

    // Highlight red if reading is older than 2× the logging interval (stale board)
    const staleThresholdMs = 2 * (typeof LOG_INTERVAL_MIN !== 'undefined' ? LOG_INTERVAL_MIN : 5) * 60 * 1000;
    ageEl.textContent  = ageStr;
    ageEl.style.color  = (Date.now() - aquariumLastReadingMs) > staleThresholdMs
                         ? 'var(--text-danger, #e24b4a)' : '';
}

// --- Fetch Historical Data for Sump Pump ---
// Picks a precip/SinceRun bar interval based on the selected history range,
// so bars don't become too thin to read at wider ranges.
function getSumpPrecipBinSizeMs(rangeHours) {
    const HOUR_MS = 3600000;
    if (rangeHours <= 24) return HOUR_MS;        // hourly bars: 1, 2, 4, 12, 24hr ranges
    if (rangeHours <= 48) return 3 * HOUR_MS;    // 3-hour bars: 48hr range
    return 12 * HOUR_MS;                          // 12-hour bars: 1 week range
}

function fetchSumpHistoricalData(rangeHours) {
    console.log(`DEBUG: Fetching Sump Pump historical data for last ${rangeHours} hours.`);

    if (!SUMP_HISTORY_CSV_URL || SUMP_HISTORY_CSV_URL.includes("YOUR_")) {
        console.error("DEBUG: SUMP_HISTORY_CSV_URL not set or still using placeholder.");
        return;
    }

    fetchCsvLines(SUMP_HISTORY_CSV_URL, SUMP_CSV_MAX_AGE_MS, { keepDays: 100 })
        .then(lines => {
            if (lines.length <= 1) {
                console.warn("DEBUG: Sump CSV has no data rows.");
                return;
            }

            const header = lines[0].split(',');
            const tsIdx = header.findIndex(h => h.toLowerCase().includes('timestamp'));
            const runtimeIdx = header.findIndex(h => h.toLowerCase().includes('sumpruntime'));
            const sinceRunIdx = header.findIndex(h => h.toLowerCase().includes('timesince'));
            const tempIdx = header.findIndex(h => h.toLowerCase().includes('temp'));

            if ([tsIdx, runtimeIdx, sinceRunIdx, tempIdx].some(i => i === -1)) {
              console.error("DEBUG: Could not find one or more required Sump columns in header:", header);
              return;
            }

            // Diagnostics: freshness of the underlying Google Sheet, from the
            // raw last row (unfiltered by the selected range).
            if (lines.length > 0) {
                const lastRawCols = lines[lines.length - 1].split(',');
                const lastRawTs = new Date(lastRawCols[tsIdx]);
                if (!isNaN(lastRawTs.getTime())) {
                    diagState.sumpCsvLatest = lastRawTs.getTime();
                }
            }
            diagState.sumpChartLastRefresh = Date.now();
            renderDiagnostics();

            // Clear old data
            sumpTimeHistory.length = 0;
            sumpTempHistory.length = 0;
            sumpRuntimeHistory.length = 0;
            sumpSinceRunHistory.length = 0;

            const now = new Date();
            lines.forEach(line => {
                const cols = line.split(',');
                const ts = new Date(cols[tsIdx]);
                if (isNaN(ts.getTime())) return;

                const diffHours = (now - ts) / (1000 * 60 * 60);
                if (diffHours > rangeHours) return;

                sumpTimeHistory.push(ts);
                sumpTempHistory.push(parseFloat(cols[tempIdx]));
                sumpRuntimeHistory.push(parseFloat(cols[runtimeIdx]));
                sumpSinceRunHistory.push(parseFloat(cols[sinceRunIdx]));
            });

            console.log(`DEBUG: Loaded ${sumpTimeHistory.length} sump points.`);

            // First, update the charts that DON'T need weather data.
            if (sumpTempChartInstance) {
                sumpTempChartInstance.data.labels = sumpTimeHistory;
                sumpTempChartInstance.data.datasets[0].data = sumpTempHistory;
                sumpTempChartInstance.update();
            }
            if (sumpRuntimeChartInstance) {
                sumpRuntimeChartInstance.data.labels = sumpTimeHistory;
                sumpRuntimeChartInstance.data.datasets[0].data = sumpRuntimeHistory;
                sumpRuntimeChartInstance.update();
            }
            // --- BIN-SIZE-AWARE AGGREGATION LOGIC ---
            // Bar width scales with the selected range so precip bars stay readable:
            //   <=24hr -> hourly bins, 48hr -> 3-hour bins, 1 week -> daily bins
            getOrFetchMasterWeatherData().then(weatherData => {
                const binSizeMs = getSumpPrecipBinSizeMs(rangeHours);
                const getBinStart = (ts) => Math.floor(new Date(ts).getTime() / binSizeMs) * binSizeMs;

                const bins = new Map();

                // 1. Create bins across the actual SELECTED time window (now
                // back to rangeHours ago) -- NOT bounded by the sump CSV's own
                // oldest/newest timestamps. Precip is independent of whether
                // the pump itself has recent activity to report; a long
                // pump-inactive stretch shouldn't blank out the precip bars
                // for that same window (this used to bail out entirely via an
                // early return whenever sumpTimeHistory was empty).
                const now = Date.now();
                const startTime = getBinStart(now - rangeHours * 3600000);
                const endTime = getBinStart(now);

                for (let binStart = startTime; binStart <= endTime; binStart += binSizeMs) {
                    // Sum every hourly precip reading that falls inside this bin
                    // (for hourly bins this is just the single hour's value, same as before)
                    let precipSum = 0;
                    for (let hourTs = binStart; hourTs < binStart + binSizeMs; hourTs += 3600000) {
                        precipSum += weatherData.get(hourTs)?.precip ?? 0;
                    }
                    bins.set(binStart, { sinceRunValues: [], precip: precipSum });
                }

                // 2. Add whatever sump data IS available into the matching
                // bins -- there may be none at all if the pump hasn't run or
                // logged recently, which is fine; the precip bars still
                // render across the full window regardless.
                for (let i = 0; i < sumpTimeHistory.length; i++) {
                    const binKey = getBinStart(sumpTimeHistory[i]);
                    if (bins.has(binKey)) {
                        bins.get(binKey).sinceRunValues.push(sumpSinceRunHistory[i]);
                    }
                }
                
                // 3. Sort the bins and create final chart arrays
                const sortedKeys = Array.from(bins.keys()).sort((a, b) => a - b);
                
                const binnedLabels = sortedKeys.map(key => new Date(key));
                const binnedSumpData = sortedKeys.map(key => {
                    const values = bins.get(key).sinceRunValues;
                    return values.length > 0 ? values[values.length - 1] : null;
                });
                const binnedPrecipData = sortedKeys.map(key => bins.get(key).precip);

                const precipTotalEl = document.getElementById('sump-precip-total');
                if (precipTotalEl) {
                    // Summed straight from the hourly data for the hours that
                    // overlap the selected window -- not from the bars, whose
                    // first bin can reach back up to one bin-width (12 hours
                    // on the week view) before the window starts.
                    const windowStartMs = now - rangeHours * 3600000;
                    let totalPrecip = 0;
                    for (const [hourTs, entry] of weatherData.entries()) {
                        if (hourTs + 3600000 > windowStartMs && hourTs <= now) totalPrecip += Number(entry?.precip) || 0;
                    }
                    const rangeLabel = rangeHours >= 168 ? 'past week' : (rangeHours === 1 ? 'past hour' : `past ${rangeHours} hours`);
                    precipTotalEl.textContent = `Total precipitation (${rangeLabel}): ${totalPrecip.toFixed(2)} in`;
                }

                // 4. Update the chart with the correctly aggregated data
                if (sumpSinceRunChartInstance) {
                    sumpSinceRunChartInstance.data.labels = binnedLabels;
                    sumpSinceRunChartInstance.data.datasets[0].data = binnedSumpData;
                    sumpSinceRunChartInstance.data.datasets[1].data = binnedPrecipData;
                    sumpSinceRunChartInstance.update();
                }
            });
        })
        .catch(error => {
            logDiagError("Sump history fetch", error);
        });
}

// --- Live stream connection management ---
// EventSource reconnects by itself after a dropped connection, but NOT after
// the server answers with an error status (it then closes for good), and it
// can't always tell that a connection has silently died. So: a closed stream
// is re-created here with a growing delay, and a watchdog (see
// DOMContentLoaded) re-creates one that has been silent too long.
const SSE_RECONNECT_MIN_MS = 5000;
const SSE_RECONNECT_MAX_MS = 60000;
const SSE_SILENCE_RECONNECT_MS = 6 * 60 * 1000;
let tempEventSource = null, tempReconnectTimer = null, tempReconnectDelayMs = SSE_RECONNECT_MIN_MS, tempConnectStartedMs = Date.now();
let sumpEventSource = null, sumpReconnectTimer = null, sumpReconnectDelayMs = SSE_RECONNECT_MIN_MS, sumpConnectStartedMs = Date.now();

// --- Function to Connect to Temp Monitor SSE ---
function connectTempMonitorSSE() {
    //console.log("DEBUG: Initializing Temp Monitor connection.");
    if (!PARTICLE_PROXY_BASE_URL || PARTICLE_PROXY_BASE_URL.includes("YOUR-SUBDOMAIN")) {
         console.error("DEBUG: PARTICLE_PROXY_BASE_URL not set in config.js.");
         tempMonitorStatusElement.textContent = "Config Error!";
         tempMonitorStatusElement.style.color = 'red';
        return;
    }

    // Goes through the Cloudflare Worker proxy (see cloudflare-worker/) so
    // the real Particle access token never reaches the browser.
    const sseUrl = `${PARTICLE_PROXY_BASE_URL}/events/temp`;
    //console.log(`DEBUG: Attempting Temp Monitor SSE connection via proxy`);
    tempMonitorStatusElement.textContent = "Connecting...";
    tempMonitorStatusElement.style.color = '#555';

    if (tempEventSource) tempEventSource.close();
    clearTimeout(tempReconnectTimer);
    tempConnectStartedMs = Date.now();
    const eventSource = new EventSource(sseUrl);
    tempEventSource = eventSource;

    eventSource.onopen = function() {
        console.log("DEBUG: Temp Monitor SSE Connected!");
        tempMonitorStatusElement.textContent = "Connected";
        tempMonitorStatusElement.style.color = 'green';
        diagState.tempConn = "Connected";
        tempReconnectDelayMs = SSE_RECONNECT_MIN_MS;
        renderDiagnostics();
    };

    eventSource.addEventListener(TEMP_MONITOR_EVENT_NAME, function(event) {
        try {
            const particleEventData = JSON.parse(event.data);
            const jsonData = JSON.parse(particleEventData.data); // This is your {"garage":..., "freezer":..., etc}
            const timestamp = new Date(particleEventData.published_at);

            console.log("DEBUG: Temp Monitor data received:", jsonData); // Log the received data

            // --- Update Live Text Display ---
            setTempCard(liveFridgeElement, jsonData.fridge, 'fridge');
            setTempCard(liveFreezerElement, jsonData.freezer, 'freezer');
            setTempCard(liveFreezer2Element, jsonData.freezer2, 'freezer2');
            setTempCard(liveGarageElement, jsonData.garage, 'garage');
            
            // --- Update New Heater Display Elements ---
           /* if (jsonData.heater !== undefined && liveHeaterValueElement) {
                liveHeaterValueElement.textContent = jsonData.heater.toFixed(2); // Assuming it's a numeric value
            }*/
            if (jsonData.heateron !== undefined && liveHeaterStatusElement) {
                liveHeaterStatusElement.textContent = (jsonData.heateron === 1 || jsonData.heateron === "1") ? "On" : "Off";
            }
            // --- End New Heater Display ---

            diagState.tempLastEventMs = Date.now();
            tempMonitorLastUpdatedElement.textContent = timestamp.toLocaleTimeString();
            tempMonitorStatusElement.textContent = "Receiving data";
            tempMonitorStatusElement.style.color = 'green';

            // --- Update Data History & Charts ---
            const livePoint = {
                ts: timestamp,
                fridge: toFiniteOrNull(jsonData.fridge),
                freezer: toFiniteOrNull(jsonData.freezer),
                freezer2: toFiniteOrNull(jsonData.freezer2),
                garage: toFiniteOrNull(jsonData.garage),
                heaterStatus: (jsonData.heateron === 1 || jsonData.heateron === "1") ? 1 : 0
            };
            liveTempPoints.push(livePoint);
            if (liveTempPoints.length > LIVE_TEMP_POINTS_MAX) liveTempPoints.shift();

            timeHistory.push(livePoint.ts);
            fridgeHistory.push(livePoint.fridge);
            freezerHistory.push(livePoint.freezer);
            freezer2History.push(livePoint.freezer2);
            garageHistory.push(livePoint.garage);
            heaterStatusHistory.push(livePoint.heaterStatus);

            // Keep the charts to the selected range: drop points that have
            // aged out of it, so a tab left open on "4 hr" stays a 4-hour
            // chart instead of slowly growing.
            const rangeCutoffMs = Date.now() - currentSumpRangeHours * 3600000;
            while (timeHistory.length > 0 && timeHistory[0].getTime() < rangeCutoffMs) {
                timeHistory.shift(); fridgeHistory.shift(); freezerHistory.shift(); freezer2History.shift(); garageHistory.shift();
                heaterStatusHistory.shift();
            }

            updateTempCharts();
            renderTempStats();

            diagState.tempConn = "Receiving data";
            renderDiagnostics();

        } catch (error) {
            console.error("DEBUG: Error processing Temp Monitor event data:", error, "Raw data:", event.data);
            tempMonitorStatusElement.textContent = "Data Error";
            tempMonitorStatusElement.style.color = 'orange';
            logDiagError("Temp Monitor SSE parse", error);
        }
    }, false);

    eventSource.onerror = function(err) {
        console.error("DEBUG: Temp Monitor EventSource failed:", err);
        const statusText = (err.target && err.target.readyState === EventSource.CLOSED) ? 'Conn. Closed' : "Conn. Error";
        tempMonitorStatusElement.textContent = statusText;
        tempMonitorStatusElement.style.color = 'red';
        diagState.tempConn = statusText;
        renderDiagnostics();
        if (eventSource.readyState === EventSource.CLOSED) {
            clearTimeout(tempReconnectTimer);
            tempReconnectTimer = setTimeout(connectTempMonitorSSE, tempReconnectDelayMs);
            tempReconnectDelayMs = Math.min(tempReconnectDelayMs * 2, SSE_RECONNECT_MAX_MS);
        }
    };
}

// --- Function to Connect to Sump Monitor SSE ---
function connectSumpMonitorSSE() {
    // console.log("DEBUG: Initializing Sump Monitor connection.");
     if (!PARTICLE_PROXY_BASE_URL || PARTICLE_PROXY_BASE_URL.includes("YOUR-SUBDOMAIN")) {
        console.error("DEBUG: PARTICLE_PROXY_BASE_URL not set in config.js.");
        sumpMonitorStatusElement.textContent = "Config Error!";
        sumpMonitorStatusElement.style.color = 'red';
        return;
    }

    // Goes through the Cloudflare Worker proxy (see cloudflare-worker/) so
    // the real Particle access token never reaches the browser.
    const sseUrl = `${PARTICLE_PROXY_BASE_URL}/events/sump`;
    //console.log(`DEBUG: Attempting Sump Monitor SSE connection via proxy`);
    sumpMonitorStatusElement.textContent = "Connecting...";
     sumpMonitorStatusElement.style.color = '#555';

    if (sumpEventSource) sumpEventSource.close();
    clearTimeout(sumpReconnectTimer);
    sumpConnectStartedMs = Date.now();
    const eventSource = new EventSource(sseUrl);
    sumpEventSource = eventSource;

    eventSource.onopen = function() {
        //console.log("DEBUG: Sump Monitor SSE Connected!");
        sumpMonitorStatusElement.textContent = "Connected";
        sumpMonitorStatusElement.style.color = 'green';
        diagState.sumpConn = "Connected";
        sumpReconnectDelayMs = SSE_RECONNECT_MIN_MS;
        renderDiagnostics();
    };

    eventSource.addEventListener(SUMP_MONITOR_EVENT_NAME, function(event) {
        try {
            const particleEventData = JSON.parse(event.data);
            const jsonData = JSON.parse(particleEventData.data);
            const timestamp = new Date(particleEventData.published_at);

            console.log("DEBUG: Parsed sump data:", jsonData);

            // --- Update Live Text Display (Sump) ---
            if (jsonData.temp !== undefined) { sumpTempElement.textContent = jsonData.temp.toFixed(1); applyCardLimit(sumpTempElement, jsonData.temp, 'sumpTemp'); }
            if (jsonData.extPower !== undefined) { sumpPowerElement.textContent = jsonData.extPower.toFixed(2); applyCardLimit(sumpPowerElement, jsonData.extPower, 'sumpPower'); }
            if (jsonData.sumpRunTime !== undefined) sumpRuntimeElement.textContent = jsonData.sumpRunTime.toFixed(1);
            // Resync our own "last cycle started" timestamp against the
            // device's own freshly-computed timeSinceRun on every event,
            // rather than writing the display text directly -- the actual
            // displayed value ticks continuously client-side instead (see
            // the setInterval in DOMContentLoaded), so it stays accurate
            // between events instead of only updating once per ~2-min
            // device publish.
            if (jsonData.timeSinceRun !== undefined) {
                const cycleStartMs = timestamp.getTime() - jsonData.timeSinceRun * 60000;
                // A jump forward of more than a couple of minutes means a
                // new cycle has happened since the last one we knew about,
                // so the gap between the two becomes the "previous gap".
                if (lastSumpCycleTimestamp !== null && cycleStartMs - lastSumpCycleTimestamp > 2 * 60 * 1000) {
                    previousSumpCycleGapMs = cycleStartMs - lastSumpCycleTimestamp;
                    const previousGapEl = document.getElementById('sump-previous-gap');
                    if (previousGapEl) previousGapEl.textContent = formatDurationAutoScale(previousSumpCycleGapMs);
                }
                lastSumpCycleTimestamp = cycleStartMs;
            }
            diagState.sumpLastEventMs = Date.now();

            sumpMonitorLastUpdatedElement.textContent = timestamp.toLocaleTimeString();
            sumpMonitorStatusElement.textContent = "Receiving data";
            sumpMonitorStatusElement.style.color = 'green';

            // NOTE: Sump charts are intentionally NOT updated here on every live
            // sumpData event. Raw live points used to get appended directly on
            // top of history that (for the SinceRun/Precip chart) is aggregated
            // into bins, which is what caused the "weird" chart glitches. Charts
            // now refresh by periodically re-fetching and re-aggregating the
            // full history instead (see SUMP_CHART_REFRESH_INTERVAL_MS below).

            // --- Diagnostics: surface the firmware's own health counters ---
            diagState.sumpConn = "Receiving data";
            if (jsonData.droppedEvents !== undefined) diagState.sumpDropped = jsonData.droppedEvents;
            if (jsonData.publishFails !== undefined) diagState.sumpFails = jsonData.publishFails;
            renderDiagnostics();

        } catch (error) {
            console.error("DEBUG: Error processing Sump Monitor event data:", error, "Raw data:", event.data);
            sumpMonitorStatusElement.textContent = "Data Error";
            sumpMonitorStatusElement.style.color = 'orange';
            logDiagError("Sump SSE parse", error);
        }
    }, false);

     eventSource.onerror = function(err) {
        console.error("DEBUG: Sump Monitor EventSource failed:", err);
        const statusText = (err.target && err.target.readyState === EventSource.CLOSED) ? 'Conn. Closed' : "Conn. Error";
        sumpMonitorStatusElement.textContent = statusText;
        sumpMonitorStatusElement.style.color = 'red';
        diagState.sumpConn = statusText;
        renderDiagnostics();
        if (eventSource.readyState === EventSource.CLOSED) {
            clearTimeout(sumpReconnectTimer);
            sumpReconnectTimer = setTimeout(connectSumpMonitorSSE, sumpReconnectDelayMs);
            sumpReconnectDelayMs = Math.min(sumpReconnectDelayMs * 2, SSE_RECONNECT_MAX_MS);
        }
    };
}
/**
 * The single function responsible for fetching 7 days of weather data from the API.
 * This should only be called by the controller function below.
 */
// Fetches ~8 days of gridded hourly precip estimates from IEM Reanalysis
// (mesonet.agron.iastate.edu) -- radar-based Stage IV, bias-corrected against
// gauge networks -- for our coordinates, and returns Map<hourEpochMs,
// precipInches>. This is the precip source specifically, replacing KATY's own
// gauge: that sensor is confirmed out of service (PNO flag in its METARs), so
// a single broken point instrument isn't usable, but a gridded radar-based
// estimate isn't dependent on any one station's hardware. Free, no API key.
async function fetchIemrePrecipData() {
    console.log("DEBUG: Fetching precip data from IEM Reanalysis (IEMRE).");
    const precipMap = new Map();

    // IEMRE's hourly endpoint takes one *local* (Central time) calendar day
    // per request, not a UTC window, so requesting 8 UTC-calendar days back
    // (instead of exactly 7) gives a small safety margin against day-boundary
    // mismatches between UTC and Central time -- any overlap is harmless
    // since entries end up keyed by their actual UTC hour timestamp anyway.
    for (let i = 0; i < 9; i++) {
        const day = new Date(Date.now() - i * 24 * 3600000);
        const dayStr = day.toISOString().split('T')[0];
        const url = `https://mesonet.agron.iastate.edu/iemre/hourly/${dayStr}/${NWS_LATITUDE}/${NWS_LONGITUDE}/json`;

        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`HTTP error ${res.status} for day ${dayStr}`);
            const json = await res.json();
            const rows = json.data || [];

            for (const row of rows) {
                if (!row.valid_utc || row.hourly_precip_in === undefined || row.hourly_precip_in === null) continue;
                const hourTs = Math.floor(new Date(row.valid_utc).getTime() / 3600000) * 3600000;
                // hourly_precip_in is already in inches -- no unit conversion
                // needed, which sidesteps the exact class of bug the NWS
                // mm-vs-meters mixup caused.
                precipMap.set(hourTs, row.hourly_precip_in);
            }
        } catch (dayError) {
            console.error(`DEBUG: IEMRE precip fetch failed for day ${dayStr}:`, dayError);
        }

        if (i < 8) {
            await new Promise(resolve => setTimeout(resolve, 150));
        }
    }

    console.log(`DEBUG: IEMRE returned ${precipMap.size} hourly precip buckets.`);
    return precipMap;
}

// Builds the precip map the sump chart's SinceRun/Precip overlay reads
// (weatherData.get(hourTs)?.precip -- the only field anything still reads
// off this map). This used to also fetch a parallel 7-day NWS temp series
// here, but that became dead weight once the garage chart's outdoor-temp
// overlay moved to source from the KATY 5-min feed directly (see
// refreshKatyWeatherChart) -- nothing was reading .temp off this map
// anymore, just 7 wasted requests every cache refresh. IEMRE is the only
// source needed now.
async function fetchMasterWeatherData() {
    console.log("DEBUG: Fetching master weather (precip) data.");
    const weatherDataMap = new Map();

    try {
        const precipMap = await fetchIemrePrecipData();
        for (const [hourTs, precipIn] of precipMap.entries()) {
            weatherDataMap.set(hourTs, { precip: precipIn });
        }
    } catch (error) {
        console.error("DEBUG: Master weather (precip) fetch failed:", error);
        diagState.lastError = `${new Date().toLocaleTimeString()} - Weather fetch: ${error.message}`;
        renderDiagnostics();
    }

    return weatherDataMap;
}

/**
 * Controller function that decides whether to return cached data or fetch new data.
 * All chart functions should call this to get weather data.
 */
/**
 * Controller function that decides whether to return cached data or fetch new data.
 * It now checks three levels: localStorage, in-memory cache, and then fetches from the API.
 */
// Guards against concurrent callers (temp monitor + sump monitor both load
// around the same time on page load) each seeing a stale cache and firing
// their own redundant fetch. Cleared once the in-flight fetch settles.
let masterWeatherFetchPromise = null;

async function getOrFetchMasterWeatherData() {
    const now = Date.now();

    // --- NEW: Step 1 - Check for a valid cache in localStorage ---
    try {
        const cachedItem = localStorage.getItem('masterWeatherCache');
        if (cachedItem) {
            const parsedCache = JSON.parse(cachedItem);
            const isCurrentVersion = parsedCache.version === WEATHER_CACHE_VERSION;
            // Check if the localStorage cache is still valid (less than 30 mins old)
            if (isCurrentVersion && now - parsedCache.timestamp < MASTER_CACHE_DURATION) {
                console.log("DEBUG: Using master weather cache from localStorage.");
                // Restore the Map data structure from the stored array
                masterWeatherCache.data = new Map(parsedCache.data);
                masterWeatherCache.timestamp = parsedCache.timestamp;
                diagState.weatherCacheTimestamp = masterWeatherCache.timestamp;
                renderDiagnostics();
                return masterWeatherCache.data;
            }
            if (!isCurrentVersion) {
                console.log("DEBUG: Cached weather data is from an old data source version, discarding.");
                localStorage.removeItem('masterWeatherCache');
            }
        }
    } catch (error) {
        console.error("DEBUG: Could not read weather cache from localStorage.", error);
    }

    // --- Step 2 - Check the in-memory cache (for the current session) ---
    if (now - masterWeatherCache.timestamp < MASTER_CACHE_DURATION && masterWeatherCache.data.size > 0) {
        console.log("DEBUG: Using master weather cache (in-memory).");
        diagState.weatherCacheTimestamp = masterWeatherCache.timestamp;
        renderDiagnostics();
        return masterWeatherCache.data;
    }

    // --- Step 3 - Fetch new data if all caches are stale or empty ---
    // If a fetch is already in flight (e.g. triggered by another chart a
    // moment ago), piggyback on it instead of starting a second one.
    if (masterWeatherFetchPromise) {
        console.log("DEBUG: Weather fetch already in flight, reusing it.");
        return masterWeatherFetchPromise;
    }

    console.log("DEBUG: Master weather cache is stale or empty. Triggering new fetch.");
    masterWeatherFetchPromise = fetchMasterWeatherData();
    let newWeatherData;
    try {
        newWeatherData = await masterWeatherFetchPromise;
    } finally {
        masterWeatherFetchPromise = null;
    }
    
    if (newWeatherData.size > 0) {
        // Update the in-memory cache
        masterWeatherCache.data = newWeatherData;
        masterWeatherCache.timestamp = Date.now();
        diagState.weatherCacheTimestamp = masterWeatherCache.timestamp;
        renderDiagnostics();

        // --- NEW: Step 4 - Save the newly fetched data to localStorage ---
        try {
            // Convert the Map to an array to make it compatible with JSON.stringify
            const dataToStore = Array.from(masterWeatherCache.data.entries());
            const cacheToSave = {
                data: dataToStore,
                timestamp: masterWeatherCache.timestamp,
                version: WEATHER_CACHE_VERSION
            };
            localStorage.setItem('masterWeatherCache', JSON.stringify(cacheToSave));
            console.log("DEBUG: Saved new weather data to localStorage for future sessions.");
        } catch (error) {
            console.error("DEBUG: Could not save weather cache to localStorage.", error);
        }
    } else {
        console.error("DEBUG: Master weather fetch returned no data. Cache not updated.");
        diagState.lastError = `${new Date().toLocaleTimeString()} - Weather fetch: returned no data`;
        renderDiagnostics();
    }
    
    return masterWeatherCache.data;
}

// ======================= SUMP PUMP ANALYTICS FUNCTIONS =======================

/**
 * Processes raw sump data to calculate runs per day and updates the bar chart.
 * @param {Array} sumpData - An array of objects with { ts, sinceRun, runTime } properties.
 */
function processSumpAnalytics(sumpData) {
    if (sumpData.length === 0) {
        console.warn("DEBUG: No sump data to process for analytics.");
        return;
    }

    const runsByDay = new Map();
    let totalRuns = 0;

    // --- FIX: New, more reliable counting logic ---
    // Iterate over all data points
    for (const current of sumpData) {
        // A "run" is now detected if the runTime for that event is greater than 0.
        if (current.runTime > 0) {
            // Get the date based on the local timezone
            const ts = current.ts;
            const year = ts.getFullYear();
            const month = (ts.getMonth() + 1).toString().padStart(2, '0');
            const dayOfMonth = ts.getDate().toString().padStart(2, '0');
            const day = `${year}-${month}-${dayOfMonth}`;

            const count = (runsByDay.get(day) || 0) + 1;
            runsByDay.set(day, count);
            totalRuns++;
        }
    }
    // --- END OF FIX ---

    console.log(`DEBUG: Processed ${totalRuns} total sump runs across ${runsByDay.size} days.`);

    // Seed "Time Since Last Cycle" / "Previous Cycle Gap" from the CSV
    // history -- this is what makes them show a real value immediately on
    // load rather than waiting for the first live sumpData event, and is
    // also the only source for "Previous Cycle Gap" at all (the device
    // doesn't report that itself).
    const cycleTimestamps = sumpData
        .filter(d => d.runTime > 0)
        .map(d => d.ts.getTime())
        .sort((a, b) => a - b);
    if (cycleTimestamps.length > 0) {
        lastSumpCycleTimestamp = cycleTimestamps[cycleTimestamps.length - 1];
    }
    if (cycleTimestamps.length > 1) {
        previousSumpCycleGapMs = cycleTimestamps[cycleTimestamps.length - 1] - cycleTimestamps[cycleTimestamps.length - 2];
    }
    if (sumpSinceRunElement && lastSumpCycleTimestamp !== null) {
        sumpSinceRunElement.textContent = formatDurationAutoScale(Date.now() - lastSumpCycleTimestamp);
    }
    const previousGapEl = document.getElementById('sump-previous-gap');
    if (previousGapEl) {
        previousGapEl.textContent = formatDurationAutoScale(previousSumpCycleGapMs);
    }

    renderSumpStats(sumpData);

    // Build a DENSE, continuous day-by-day series -- from the earliest day
    // in the fetched window through TODAY (inclusive) -- rather than only
    // the sparse set of days that actually had a cycle. Previously, days
    // with zero cycles never got a runsByDay entry at all, so the chart's
    // x-axis just stopped at the last day with any activity instead of
    // extending to today with zero-height bars -- misleading during a long
    // pump-quiet stretch, since it looked like the data had ended rather
    // than the pump being genuinely idle.
    const allTimestamps = sumpData.map(d => d.ts.getTime());
    const earliestTs = allTimestamps.reduce((min, t) => t < min ? t : min, allTimestamps[0]);
    const startDate = new Date(earliestTs);
    startDate.setHours(0, 0, 0, 0);
    const todayDate = new Date();
    todayDate.setHours(0, 0, 0, 0);

    const labels = [];
    const data = [];
    for (let d = new Date(startDate); d <= todayDate; d.setDate(d.getDate() + 1)) {
        const dayKey = `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}-${d.getDate().toString().padStart(2, '0')}`;
        labels.push(dayKey);
        data.push(runsByDay.get(dayKey) || 0);
    }

    // Average per day now divides by the full dense day count (including
    // zero-cycle days), not just days that had activity -- consistent with
    // what the chart now actually shows.
    const avgRunsPerDay = labels.length > 0 ? (totalRuns / labels.length).toFixed(1) : 0;

    if (sumpRunsPerDayChartInstance) {
        sumpRunsPerDayChartInstance.data.labels = labels;
        sumpRunsPerDayChartInstance.data.datasets[0].data = data;
        sumpRunsPerDayChartInstance.options.plugins.title = {
            display: true,
            text: `Daily Sump Pump Cycle Count (Last 90 Days) Avg: ${avgRunsPerDay} per day`
        };
        sumpRunsPerDayChartInstance.update();
    }
}
function medianOf(values) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Sump statistics cards: cycles and average gap over the last 24 hours, and
// a run-time trend -- the median run time of the 10 most recent cycles
// against the median of the 30 days before them. A pump that takes
// noticeably longer than it used to for the same pit is the early sign of a
// failing pump, a sticking check valve or a partly blocked discharge line.
function renderSumpStats(sumpData) {
    const cycles = sumpData
        .filter(d => d.runTime > 0)
        .sort((a, b) => a.ts.getTime() - b.ts.getTime());
    const now = Date.now();
    const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };

    const last24 = cycles.filter(c => now - c.ts.getTime() <= 24 * 3600000);
    setText('sump-cycles-24h', String(last24.length));
    setText('sump-avg-gap-24h', last24.length >= 2
        ? formatDurationAutoScale((last24[last24.length - 1].ts.getTime() - last24[0].ts.getTime()) / (last24.length - 1))
        : '--');

    // Until the first live event arrives, "Last Run Time" comes from the
    // newest cycle in the sheet.
    if (sumpRuntimeElement && sumpRuntimeElement.textContent.trim() === '--' && cycles.length > 0) {
        sumpRuntimeElement.textContent = cycles[cycles.length - 1].runTime.toFixed(1);
    }

    const RECENT_CYCLES = 10;
    const MIN_BASELINE_CYCLES = 20;
    const trendEl = document.getElementById('sump-runtime-trend');
    if (!trendEl) return;
    const trendCard = trendEl.closest('.temp-card');
    let trendText = '--';
    let warn = false;
    if (cycles.length >= RECENT_CYCLES + MIN_BASELINE_CYCLES) {
        const recent = cycles.slice(-RECENT_CYCLES);
        const baselineEndMs = recent[0].ts.getTime();
        const baseline = cycles.filter(c => {
            const t = c.ts.getTime();
            return t < baselineEndMs && t >= baselineEndMs - 30 * 24 * 3600000;
        });
        if (baseline.length >= MIN_BASELINE_CYCLES) {
            const baseMedian = medianOf(baseline.map(c => c.runTime));
            const recentMedian = medianOf(recent.map(c => c.runTime));
            if (baseMedian > 0) {
                const pct = (recentMedian / baseMedian - 1) * 100;
                const rounded = Math.round(pct); // avoids "-0%"
                trendText = `${rounded > 0 ? '+' : ''}${rounded}%`;
                const warnPct = typeof SUMP_RUNTIME_TREND_WARN_PCT !== 'undefined' ? SUMP_RUNTIME_TREND_WARN_PCT : 25;
                warn = pct > warnPct;
            }
        }
    }
    trendEl.textContent = trendText;
    if (trendCard) trendCard.classList.toggle('limit-high', warn);
}

/**
 * Fetches the full sump history CSV for the last 90 days and processes it.
 * This runs independently of the dropdown-controlled history fetches.
 */
function fetchSumpAnalyticsData() {
    console.log("DEBUG: Fetching full sump pump history for analytics.");

    if (!SUMP_HISTORY_CSV_URL || SUMP_HISTORY_CSV_URL.includes("YOUR_")) {
        console.error("DEBUG: SUMP_HISTORY_CSV_URL not set.");
        return;
    }

    fetchCsvLines(SUMP_HISTORY_CSV_URL, SUMP_CSV_MAX_AGE_MS, { keepDays: 100 })
        .then(lines => {
            if (lines.length <= 1) return;

            const header = lines[0].split(',');
            const tsIdx = header.findIndex(h => h.toLowerCase().includes('timestamp'));
            const sinceRunIdx = header.findIndex(h => h.toLowerCase().includes('timesince'));
            // --- FIX: Also find the sumpRunTime column ---
            const runtimeIdx = header.findIndex(h => h.toLowerCase().includes('sumpruntime'));

            if (tsIdx === -1 || sinceRunIdx === -1 || runtimeIdx === -1) {
                console.error("DEBUG: Analytics requires 'timestamp', 'timeSinceRun', and 'sumpRunTime' columns in sump CSV.");
                return;
            }

            const ninetyDaysAgo = new Date();
            ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);

            const sumpData = lines.map(line => {
                const cols = line.split(',');
                const ts = new Date(cols[tsIdx]);
                // Filter out invalid dates and data older than 90 days
                if (isNaN(ts.getTime()) || ts < ninetyDaysAgo) {
                    return null;
                }
                return {
                    ts: ts,
                    sinceRun: parseFloat(cols[sinceRunIdx]),
                    // --- FIX: Add runTime to the data object ---
                    runTime: parseFloat(cols[runtimeIdx])
                };
            }).filter(item => item !== null); // Remove null entries

            processSumpAnalytics(sumpData);
        })
        .catch(error => {
            console.error("DEBUG: Failed to fetch sump history for analytics:", error);
        });
}

// ================================
// Fridge Heater Control Logic
// ================================
// Goes through the Cloudflare Worker proxy (see cloudflare-worker/) rather
// than calling api.particle.io directly, so the real access token stays
// server-side.

// Get Elements ONCE (global scope)
const fridgeButton = document.getElementById("fridge-toggle-button");
const fridgeStatus = document.getElementById("fridge-toggle-status");

window.addEventListener("load", () => {
  // Add click listener after load
  fridgeButton?.addEventListener("click", toggleFridgeHeater);

  // Initialize state
  fetchFridgeHeaterState();
});

async function fetchFridgeHeaterState() {
  try {
    const resp = await fetch(`${PARTICLE_PROXY_BASE_URL}/fridge-heater-state`);
    if (!resp.ok) {
      const errorText = await resp.text();
      console.error("Error response:", errorText);
      fridgeButton.textContent = "Error Loading State";
      return;
    }
    const data = await resp.json();
    console.log("Fridge Heater State:", data);
    if (data && "result" in data) {
      const isEnabled = data.result;
      updateFridgeButton(isEnabled);
    } else {
      console.error("Invalid response:", data);
      fridgeButton.textContent = "Error Loading State";
    }
  } catch (error) {
    console.error("Error fetching Fridge Heater state:", error);
    fridgeButton.textContent = "Error Loading State";
  }
}

// Lightweight deterrent, not a strong security boundary: prompts for a PIN
// before Reset/Heater-toggle actions and sends it to the Worker, which
// checks it against a server-side secret (ACTION_PIN, see
// cloudflare-worker/README.md). No rate-limiting or lockout on repeated
// guesses -- reasonable for a personal hobby project now that the site is
// on a public domain, not meant to withstand a determined attacker.
// Prompts every time rather than remembering the PIN (e.g. in
// localStorage), so a shared/already-open browser doesn't bypass it.
function promptForActionPin() {
  return prompt("Enter PIN to confirm this action:");
}
// Shown when the Worker has temporarily locked PIN entry after repeated
// wrong guesses (HTTP 429).
const PIN_LOCKED_MESSAGE = "Too many wrong PIN attempts. Try again in 15 minutes.";

function updateFridgeButton(isEnabled) {
  fridgeButton.textContent = isEnabled ? "Disable Fridge Heater" : "Enable Fridge Heater";
  fridgeStatus.textContent = `Fridge Heater is ${isEnabled ? "Enabled" : "Disabled"}`;
  const autoStatusEl = document.getElementById('live-heater-auto-status');
  if (autoStatusEl) autoStatusEl.textContent = isEnabled ? "Enabled" : "Disabled";
}

async function toggleFridgeHeater() {
  // --- THIS LINE IS THE FIX ---
  // If the button text includes "Enable", the action is "on". Otherwise, it's "off".
  const action = fridgeButton.textContent.includes("Enable") ? "on" : "off";

  const pin = promptForActionPin();
  if (pin === null) return; // user cancelled the prompt

  try {
    const resp = await fetch(`${PARTICLE_PROXY_BASE_URL}/fridge-heater-toggle`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Action-Pin": pin,
      },
      body: JSON.stringify({ action })
    });
    if (resp.status === 403) {
      alert("Incorrect PIN.");
      return;
    }
    if (resp.status === 429) {
      alert(PIN_LOCKED_MESSAGE);
      return;
    }
    const data = await resp.json();
    if (data && data.return_value !== undefined) {
      // After a successful command, re-fetch the state to update the button.
      fetchFridgeHeaterState();
    } else {
      console.error("Error or invalid response from function call:", data);
      alert("Error sending command to device.");
    }
  } catch (error) {
    console.error("Error toggling Fridge Heater:", error);
    alert("Error toggling Fridge Heater.");
  }
}

// ===== DEVICE RESET FUNCTIONALITY (Options 1 & 3) =====
const resetButton = document.getElementById("device-reset-button");
const resetStatus = document.getElementById("device-reset-status");
// The button's own label, restored after every attempt (it used to come
// back under a different name than it started with).
const resetButtonLabel = resetButton ? resetButton.textContent.trim() : "";

if (resetButton) {
  console.log("✅ Reset button found and listener attached");
  resetButton.addEventListener("click", async function() {
    console.log("🔘 Reset button clicked!");
    
    if (!confirm("Are you sure you want to reset the Photon device?\n\nThis will:\n• Restart the device (~30 seconds)\n• Interrupt data collection briefly\n• Trigger automatic sensor reconnection if needed\n\nContinue?")) {
      return;
    }

    const pin = promptForActionPin();
    if (pin === null) return; // user cancelled the prompt

    resetButton.disabled = true;
    resetButton.textContent = "🔄 Resetting...";
    resetStatus.textContent = "Reset in progress...";
    resetStatus.style.color = "orange";
    
    try {
      console.log("Sending reset function call to Photon...");
      
      // Call the reset FUNCTION on the device, via the Cloudflare Worker
      // proxy (see cloudflare-worker/) rather than api.particle.io directly.
      const resp = await fetch(`${PARTICLE_PROXY_BASE_URL}/reset-device`, {
        method: "POST",
        headers: {
          "X-Action-Pin": pin,
        },
      });

      if (resp.status === 403) {
        resetStatus.textContent = "❌ Incorrect PIN.";
        resetStatus.style.color = "red";
        resetButton.disabled = false;
        resetButton.textContent = resetButtonLabel;
        return;
      }
      if (resp.status === 429) {
        resetStatus.textContent = "❌ " + PIN_LOCKED_MESSAGE;
        resetStatus.style.color = "red";
        resetButton.disabled = false;
        resetButton.textContent = resetButtonLabel;
        return;
      }
      
      const data = await resp.json();
      console.log("Response from Particle:", data);
      
      // Check if it's a timeout error (which is actually expected during reset)
      if ((resp.ok && data.return_value !== undefined) || data.error === 'Timed out.') {
        resetStatus.textContent = "✅ Reset command sent! Device will restart in ~10-15 seconds...";
        resetStatus.style.color = "green";
        console.log("Reset initiated successfully!");
        
        // Re-enable button after 30 seconds
        setTimeout(() => {
          resetButton.disabled = false;
          resetButton.textContent = resetButtonLabel;
          resetStatus.textContent = "";
        }, 30000);
      } else {
        throw new Error(data.error || "Unknown error from Particle Cloud: " + resp.status);
      }
    } catch (error) {
      console.error("Error resetting device:", error);
      resetStatus.textContent = "❌ Error: " + error.message;
      resetStatus.style.color = "red";
      resetButton.disabled = false;
      resetButton.textContent = resetButtonLabel;
    }
  });
}
// ===== END DEVICE RESET FUNCTIONALITY =====

// ===== AQUARIUM SENSOR RESET =====
const aquariumResetButton = document.getElementById("aquarium-reset-button");
const aquariumResetStatus = document.getElementById("aquarium-reset-status");
const aquariumResetButtonLabel = aquariumResetButton ? aquariumResetButton.textContent.trim() : "";

if (aquariumResetButton) {
  aquariumResetButton.addEventListener("click", async function () {
    if (!confirm("Reset the aquarium Photon?\n\nThe sensor will restart in ~10–15 seconds and resume normal logging.")) {
      return;
    }

    const pin = promptForActionPin();
    if (pin === null) return;

    aquariumResetButton.disabled = true;
    aquariumResetButton.textContent = "↺ Resetting…";
    aquariumResetStatus.textContent = "Sending reset…";
    aquariumResetStatus.style.color = "orange";

    try {
      const resp = await fetch(`${PARTICLE_PROXY_BASE_URL}/reset-aquarium`, {
        method: "POST",
        headers: { "X-Action-Pin": pin },
      });

      if (resp.status === 403) {
        aquariumResetStatus.textContent = "❌ Wrong PIN";
        aquariumResetStatus.style.color = "red";
        aquariumResetButton.disabled = false;
        aquariumResetButton.textContent = aquariumResetButtonLabel;
        return;
      }
      if (resp.status === 429) {
        aquariumResetStatus.textContent = "❌ " + PIN_LOCKED_MESSAGE;
        aquariumResetStatus.style.color = "red";
        aquariumResetButton.disabled = false;
        aquariumResetButton.textContent = aquariumResetButtonLabel;
        return;
      }

      const data = await resp.json();
      if (resp.ok || data.error === "Timed out.") {
        aquariumResetStatus.textContent = "✅ Restarting…";
        aquariumResetStatus.style.color = "green";
        setTimeout(() => {
          aquariumResetButton.disabled = false;
          aquariumResetButton.textContent = aquariumResetButtonLabel;
          aquariumResetStatus.textContent = "";
        }, 30000);
      } else {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
    } catch (err) {
      aquariumResetStatus.textContent = "❌ " + err.message;
      aquariumResetStatus.style.color = "red";
      aquariumResetButton.disabled = false;
      aquariumResetButton.textContent = aquariumResetButtonLabel;
    }
  });
}
// ===== END AQUARIUM SENSOR RESET =====


// ===== TEST ALERT =====
// Sends one test notification through the Worker's alert channel, so the
// path from Worker to phone can be confirmed without waiting for a failure.
const alertTestButton = document.getElementById("alert-test-button");
const alertTestStatus = document.getElementById("alert-test-status");

if (alertTestButton) {
  alertTestButton.addEventListener("click", async function () {
    const pin = promptForActionPin();
    if (pin === null) return;

    alertTestButton.disabled = true;
    alertTestStatus.textContent = "Sending…";
    alertTestStatus.style.color = "orange";
    try {
      const resp = await fetch(`${PARTICLE_PROXY_BASE_URL}/alert-test`, {
        method: "POST",
        headers: { "X-Action-Pin": pin },
      });
      if (resp.status === 403) throw new Error("Wrong PIN");
      if (resp.status === 429) throw new Error(PIN_LOCKED_MESSAGE);
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.sent) throw new Error(data.error || `HTTP ${resp.status}`);
      alertTestStatus.textContent = "✅ Test alert sent. It should reach your phone within a minute.";
      alertTestStatus.style.color = "green";
    } catch (err) {
      alertTestStatus.textContent = "❌ " + err.message;
      alertTestStatus.style.color = "red";
    } finally {
      alertTestButton.disabled = false;
    }
  });
}
// ===== END TEST ALERT =====

// ===== ALARM CONTROL LINK =====
// Opens the sphere.local alarm control page after the Worker accepts the
// PIN (same PIN and same 5-wrong-tries lockout as the other buttons). The
// address is a home-network IP, so it only opens on the home Wi-Fi.
const ALARM_CONTROL_URL = "http://192.168.87.233";
const alarmLinkButton = document.getElementById("alarm-link-button");
const alarmLinkStatus = document.getElementById("alarm-link-status");

if (alarmLinkButton) {
  alarmLinkButton.addEventListener("click", async function () {
    const pin = promptForActionPin();
    if (pin === null) return;

    // Open the tab now, while the click still counts as the user's own
    // action -- a tab opened after waiting for the Worker would be caught by
    // the popup blocker. It is pointed at the alarm page only once the PIN
    // has been accepted, and closed again if it isn't.
    const tab = window.open("", "_blank");
    alarmLinkStatus.textContent = "Checking PIN…";
    alarmLinkStatus.style.color = "orange";
    try {
      const resp = await fetch(`${PARTICLE_PROXY_BASE_URL}/pin-check`, {
        method: "POST",
        headers: { "X-Action-Pin": pin },
      });
      if (resp.status === 403) throw new Error("Wrong PIN");
      if (resp.status === 429) throw new Error(PIN_LOCKED_MESSAGE);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

      if (tab) {
        tab.opener = null;
        tab.location.href = ALARM_CONTROL_URL;
        alarmLinkStatus.textContent = "Opened in a new tab (works on the home Wi-Fi only).";
      } else {
        window.location.href = ALARM_CONTROL_URL; // popup blocked: use this tab
      }
      alarmLinkStatus.style.color = "green";
    } catch (err) {
      if (tab) tab.close();
      alarmLinkStatus.textContent = "❌ " + err.message;
      alarmLinkStatus.style.color = "red";
    }
  });
}
// ===== END ALARM CONTROL LINK =====


// ================================
// Electric and gas meters
// ================================
// Each feed value is one JSON snapshot from the RTL-SDR helper:
//   h  unix time of the post              t  unix time of the meter reading
//   k  meter reading (kWh / cubic feet)
//   w  rate over the last ~10 minutes (watts / cubic feet per hour, null if unknown)
//   d  use per day, oldest first, last entry = the day of t (null = no full record)
//   p  only on a meter's first day: unix time that day's count starts from
const METERS = [
    {
        id: 'electric', url: typeof ELECTRIC_FEED_URL !== 'undefined' ? ELECTRIC_FEED_URL : null,
        rateScale: 1 / 1000, rateDigits: 1, useDigits: 1, colour: '255, 206, 86',
        rateUnit: 'kW', rateTitle: 'Electric Power (kW)', useUnit: 'kWh', useTitle: 'Electric Use per Day (kWh)'
    },
    {
        id: 'gas', url: typeof GAS_FEED_URL !== 'undefined' ? GAS_FEED_URL : null,
        rateScale: 1, rateDigits: 0, useDigits: 0, colour: '75, 192, 192',
        rateUnit: 'ft³/h', rateTitle: 'Gas Flow (ft³/h)', useUnit: 'ft³', useTitle: 'Gas Use per Day (ft³)'
    }
].map(m => ({ ...m, rateChart: null, dailyChart: null, latest: null, error: null, requestId: 0 }));

// Usage cost of one day, in dollars, or null if the use or the rate is unknown.
function meterCost(m, use, day) {
    const r = typeof UTILITY_RATES !== 'undefined' ? UTILITY_RATES[m.id] : null;
    if (!r || !Number.isFinite(use)) return null;
    const summer = r.summerMonths && r.summerMonths.includes(day.getMonth() + 1);
    return use * (summer ? r.summerPerUnit : r.perUnit);
}
// The day shown by entry i of a snapshot's d list (the last entry is the day of t).
function meterDay(snap, i) {
    const last = new Date(snap.t * 1000);
    return new Date(last.getFullYear(), last.getMonth(), last.getDate() - (snap.d.length - 1 - i));
}

function createMeterCharts(m) {
    const rateCtx = document.getElementById(`${m.id}PowerChart`)?.getContext('2d');
    if (rateCtx && !m.rateChart) {
        m.rateChart = new Chart(rateCtx, {
            type: 'line',
            data: { datasets: [{
                label: m.rateUnit, data: [], parsing: false,
                borderColor: `rgb(${m.colour})`, backgroundColor: `rgba(${m.colour}, 0.15)`,
                borderWidth: 2, pointRadius: 0, fill: 'origin', tension: 0.1
            }] },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'nearest', axis: 'x', intersect: false },
                scales: {
                    x: { type: 'time' },
                    y: { beginAtZero: true, title: { display: true, text: m.rateUnit } }
                },
                plugins: { legend: { display: false }, title: { display: true, text: m.rateTitle } }
            }
        });
    }
    const dailyCtx = document.getElementById(`${m.id}DailyChart`)?.getContext('2d');
    if (dailyCtx && !m.dailyChart) {
        m.dailyChart = new Chart(dailyCtx, {
            type: 'bar',
            data: { labels: [], datasets: [{ label: m.useUnit, data: [], backgroundColor: `rgba(${m.colour}, 0.7)` }] },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                scales: { y: { beginAtZero: true, title: { display: true, text: m.useUnit } } },
                plugins: {
                    legend: { display: false },
                    title: { display: true, text: m.useTitle },
                    tooltip: { callbacks: { label: item => {
                        const use = `${item.parsed.y.toFixed(m.useDigits)} ${m.useUnit}`;
                        const cost = m.latest ? meterCost(m, item.parsed.y, meterDay(m.latest, item.dataIndex)) : null;
                        return cost === null ? use : `${use}, $${cost.toFixed(2)}`;
                    } } }
                }
            }
        });
    }
}

function renderMeterStatus(m) {
    const statusEl = document.getElementById(`${m.id}-status`);
    if (!statusEl) return;
    const set = (text, colour) => { statusEl.textContent = text; statusEl.style.color = colour; };
    if (!m.latest) {
        if (m.error) set(m.error, m.error === 'No data yet' ? 'orange' : 'red');
        return;
    }
    const staleMin = typeof METER_STALE_MIN !== 'undefined' ? METER_STALE_MIN : 20;
    const readMs = m.latest.t * 1000;
    const stale = Date.now() - readMs > staleMin * 60000;
    if (stale) set('Stale', 'orange');
    else if (m.error) set(m.error, 'red');
    else set('Live', 'green');
    const show = (name, v, digits) => {
        const el = document.getElementById(`${m.id}-${name}`);
        if (el) el.textContent = Number.isFinite(v) ? v.toFixed(digits) : '--';
    };
    // An old reading says nothing about "now", "today" or "yesterday".
    const sameDay = localDayKeyFromMs(readMs) === localDayKeyFromMs(Date.now());
    const days = m.latest.d;
    show('power', stale || m.latest.w === null ? NaN : m.latest.w * m.rateScale, m.rateDigits);
    show('today', sameDay ? days[days.length - 1] ?? NaN : NaN, m.useDigits);
    show('yesterday', sameDay ? days[days.length - 2] ?? NaN : NaN, m.useDigits);
    const note = (name, i, extra) => {
        const el = document.getElementById(`${m.id}-${name}-note`);
        if (!el) return;
        const cost = sameDay && days[i] !== null ? meterCost(m, days[i], meterDay(m.latest, i)) : null;
        el.textContent = [cost === null ? '' : `$${cost.toFixed(2)}`, extra].filter(Boolean).join(' ');
    };
    note('today', days.length - 1, sameDay && m.latest.p
        ? `since ${new Date(m.latest.p * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '');
    note('yesterday', days.length - 2, '');
    const meterEl = document.getElementById(`${m.id}-meter`);
    if (meterEl) meterEl.textContent = Math.floor(m.latest.k).toLocaleString();
    const updatedEl = document.getElementById(`${m.id}-last-updated`);
    if (updatedEl) updatedEl.textContent = `${new Date(readMs).toLocaleString()} (${formatAgo(readMs)})`;
}
function renderMeterStatuses() { METERS.forEach(renderMeterStatus); }

async function fetchMeter(m, rangeHours) {
    if (!m.url) return;
    const requestId = ++m.requestId;
    createMeterCharts(m);
    const cutoffMs = Date.now() - rangeHours * 3600000;
    try {
        const rows = await fetchAioFeed(m.url, cutoffMs);
        if (requestId !== m.requestId) return; // a newer range was picked meanwhile
        // One snapshot per reading: the helper repeats the last one while it hears nothing new.
        const byTime = new Map();
        for (const row of rows) {
            try {
                const s = JSON.parse(row.value);
                if (Number.isFinite(s.t) && Number.isFinite(s.k) && Array.isArray(s.d)) byTime.set(s.t, s);
            } catch (e) { /* skip a malformed row */ }
        }
        const snaps = [...byTime.values()].sort((a, b) => a.t - b.t);
        m.latest = snaps.length ? snaps[snaps.length - 1] : null;
        m.error = snaps.length ? null : 'No data yet';

        if (m.rateChart) {
            const points = [];
            for (const s of snaps) {
                const x = s.t * 1000;
                if (x < cutoffMs || s.w === null) continue;
                const prev = points[points.length - 1];
                // Break the line where the helper wasn't running.
                if (prev && x - prev.x > 45 * 60000) points.push({ x: prev.x + 1, y: NaN });
                points.push({ x, y: s.w * m.rateScale });
            }
            m.rateChart.data.datasets[0].data = points;
            m.rateChart.options.scales.x.min = cutoffMs;
            m.rateChart.options.scales.x.max = Date.now();
            m.rateChart.update();
        }
        if (m.dailyChart && m.latest) {
            m.dailyChart.data.labels = m.latest.d.map((_, i) => {
                const day = meterDay(m.latest, i);
                return localDayKeyFromMs(day.getTime()) === localDayKeyFromMs(Date.now())
                    ? 'Today' : `${day.getMonth() + 1}/${day.getDate()}`;
            });
            m.dailyChart.data.datasets[0].data = m.latest.d;
            m.dailyChart.update();
        }
    } catch (err) {
        if (requestId !== m.requestId) return;
        // Adafruit IO answers 404 until the helper has created the feed.
        m.error = /HTTP 404/.test(err.message) ? 'No data yet' : 'Error';
        if (m.error === 'Error') {
            console.error(`${m.id} meter fetch failed:`, err);
            logDiagError(`${m.id} meter fetch`, err);
        }
    }
    renderMeterStatus(m);
}
function fetchMeterData(rangeHours = 4) { METERS.forEach(m => fetchMeter(m, rangeHours)); }

// ================================
// Sphere alarm monitor
// ================================
// The ESP32-C6 alarm monitor (sphere.local) publishes its state and its
// alarm log to two public Adafruit IO feeds. The top-bar dot shows the
// Sphere light's colour; tapping it lists the label and active alarms. The
// Alarm Monitor section shows the same plus the log, newest first.
const SPHERE_COLOURS = {
    off: '#4a4a4a',       // all clear
    red: '#e74c3c',
    blue: '#3d8bfd',
    purple: '#9b59b6',
    orange: '#f39c12',
    yellow: '#f1c40f',
    cyan: '#22d3ee',
};
const SPHERE_OFFLINE_COLOUR = '#f0f0f0';  // white: the C6 has stopped reporting
const SPHERE_LOADING_COLOUR = '#777';

let sphereState = null;       // parsed sphere-state value
let sphereError = null;       // last fetch error, if any

function sphereAgeMin() {
    return sphereState && sphereState.t ? (Date.now() / 1000 - sphereState.t) / 60 : null;
}

// What the dot and the section should show right now, from the last
// snapshot. Re-evaluated every 30 s, so "offline" kicks in on time even
// between fetches.
function describeSphere() {
    const offlineMin = typeof SPHERE_OFFLINE_MIN !== 'undefined' ? SPHERE_OFFLINE_MIN : 15;
    if (!sphereState) {
        return { colour: SPHERE_LOADING_COLOUR, glow: false, dim: false,
                 label: sphereError ? 'Alarm monitor unavailable' : 'Loading…', alarms: [], silenced: [], notes: [], offline: false };
    }
    const age = sphereAgeMin();
    if (age === null || age > offlineMin) {
        return { colour: SPHERE_OFFLINE_COLOUR, glow: false, dim: false,
                 label: `No report for ${age === null ? '?' : Math.round(age)} min`,
                 alarms: [], silenced: [], notes: ['The alarm monitor has stopped reporting.'], offline: true };
    }
    const c = String(sphereState.c || 'off').toLowerCase();
    const notes = [];
    if (sphereState.sph === false) notes.push("Can't reach the Sphere light over Bluetooth");
    return {
        colour: SPHERE_COLOURS[c] || SPHERE_LOADING_COLOUR,
        glow: c !== 'off',
        dim: c !== 'off' && Number(sphereState.b) <= 1,
        label: sphereState.lbl || (c === 'off' ? 'All clear' : c),
        alarms: Array.isArray(sphereState.a) ? sphereState.a : [],
        silenced: Array.isArray(sphereState.k) ? sphereState.k : [],
        notes,
        offline: false,
    };
}

function paintSphereSwatch(el, view) {
    if (!el) return;
    el.style.background = view.colour;
    el.style.boxShadow = view.glow ? `0 0 8px ${view.colour}` : 'none';
    el.style.opacity = view.dim ? '0.5' : '1';
}

function updateGlobalStatus() {
    const view = describeSphere();
    const wrap = document.getElementById('global-status');
    const panel = document.getElementById('global-status-panel');

    paintSphereSwatch(document.getElementById('global-status-dot'), view);
    paintSphereSwatch(document.getElementById('sphere-swatch'), view);

    const lines = [view.label, ...view.alarms];
    if (view.silenced.length) lines.push(`Silenced: ${view.silenced.join(', ')}`);
    lines.push(...view.notes);
    if (wrap) {
        wrap.title = lines.join('\n');
        wrap.setAttribute('aria-label', `Alarm monitor: ${lines.join('; ')}`);
    }
    if (panel) {
        panel.style.borderLeftColor = view.colour;
        panel.replaceChildren(...lines.map((text, i) => {
            const row = document.createElement('div');
            row.className = 'global-status-row' + (i === 0 ? ' global-status-title' : '');
            row.textContent = text;
            return row;
        }));
    }

    // Alarm Monitor section
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    set('sphere-label', view.label);
    const alarmsEl = document.getElementById('sphere-alarms');
    if (alarmsEl) {
        alarmsEl.replaceChildren(...view.alarms.map(name => {
            const li = document.createElement('li');
            li.textContent = name;
            return li;
        }));
    }
    set('sphere-silenced', view.silenced.length ? `Silenced: ${view.silenced.join(', ')}` : '');
    set('sphere-note', view.notes.join(' · '));

    const statusEl = document.getElementById('sphere-status');
    if (statusEl) {
        if (view.offline) { statusEl.textContent = 'Offline'; statusEl.style.color = '#e0e0e0'; }
        else if (sphereState) { statusEl.textContent = 'Live'; statusEl.style.color = 'green'; }
        else if (sphereError) { statusEl.textContent = 'Error'; statusEl.style.color = 'red'; }
    }
    set('sphere-updated', sphereState && sphereState.t
        ? `${new Date(sphereState.t * 1000).toLocaleTimeString()} (${formatAgo(sphereState.t * 1000)})`
        : 'Never');
}

async function fetchSphereState() {
    if (typeof SPHERE_STATE_URL === 'undefined') return;
    try {
        const resp = await fetch(SPHERE_STATE_URL, { cache: 'no-store' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const row = await resp.json();
        sphereState = JSON.parse(row.value);
        sphereError = null;
    } catch (err) {
        console.error('Sphere state fetch failed:', err);
        sphereError = err.message;
        logDiagError('Sphere state fetch', err);
    }
    updateGlobalStatus();
}

async function fetchSphereLog() {
    const list = document.getElementById('sphere-log');
    if (!list || typeof SPHERE_LOG_URL === 'undefined') return;
    try {
        const resp = await fetch(SPHERE_LOG_URL, { cache: 'no-store' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const rows = await resp.json();
        rows.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
        if (!rows.length) {
            const li = document.createElement('li');
            li.className = 'sphere-log-empty';
            li.textContent = 'No log entries yet.';
            list.replaceChildren(li);
            return;
        }
        list.replaceChildren(...rows.map(row => {
            const li = document.createElement('li');
            const text = String(row.value || '');
            li.className = /^alarm\b/i.test(text) ? 'log-alarm' : /^(clear|probe ok)\b/i.test(text) ? 'log-clear' : /^(probe stale|temp monitor)\b/i.test(text) ? 'log-warn' : 'log-info';
            const time = document.createElement('time');
            const when = new Date(row.created_at);
            time.dateTime = row.created_at;
            time.textContent = when.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
            const msg = document.createElement('span');
            msg.textContent = text;
            li.append(time, msg);
            return li;
        }));
    } catch (err) {
        console.error('Sphere log fetch failed:', err);
        logDiagError('Sphere log fetch', err);
    }
}

function refreshSphere() {
    fetchSphereState();
    fetchSphereLog();
}

// Tap/click the dot to open the list; tap anywhere else (or press Escape)
// to close it. Hover tooltips don't exist on touch screens, so the title
// attribute alone left phones with no way to see what was wrong.
(function wireStatusPanel() {
    const wrap = document.getElementById('global-status');
    const panel = document.getElementById('global-status-panel');
    if (!wrap || !panel) return;
    const setOpen = open => {
        panel.hidden = !open;
        wrap.setAttribute('aria-expanded', String(open));
    };
    wrap.addEventListener('click', event => {
        event.stopPropagation();
        updateGlobalStatus();
        setOpen(panel.hidden);
    });
    document.addEventListener('click', event => {
        if (!panel.hidden && !panel.contains(event.target)) setOpen(false);
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') setOpen(false);
    });
    // Also close on scroll: a tap on the embedded radar map never reaches
    // this page, so "tap elsewhere" alone can't be relied on there.
    window.addEventListener('scroll', () => { if (!panel.hidden) setOpen(false); }, { passive: true });
})();

// Both feeds every 2 minutes (the C6 posts on every change and every 5 min);
// re-evaluate "offline" every 30 s from the last snapshot.
refreshSphere();
setInterval(refreshSphere, typeof SPHERE_REFRESH_MS !== 'undefined' ? SPHERE_REFRESH_MS : 2 * 60 * 1000);
setInterval(updateGlobalStatus, 30 * 1000);
