// config.js - Configuration for Particle Dashboard
// config.js

// -- Weather (National Weather Service / NOAA, api.weather.gov) --
// Coordinates of the monitored property. Used once on load to resolve the
// nearest NWS observation station (for current conditions + historical
// precip) and forecast gridpoint (for the daily high/low + synopsis text).
// No API key needed -- api.weather.gov is free, public, and unauthenticated.
const NWS_LATITUDE = 44.925639;
const NWS_LONGITUDE = -97.101472;

// -- Particle Cloud proxy --
// All Particle API calls (event streams, heater control, device reset) go
// through a small Cloudflare Worker instead of api.particle.io directly, so
// the real access token stays server-side instead of sitting in this public
// file. See cloudflare-worker/README.md for setup. Replace this with your
// deployed Worker's URL (no trailing slash).
const PARTICLE_PROXY_BASE_URL = "https://ethome.etilberg.workers.dev";

// -- Device 1: Fridge/Freezer Monitor --
const TEMP_MONITOR_DEVICE_ID = "240039000e47353136383631";

// -- Device 2: Sump Pump Monitor --
const SUMP_MONITOR_DEVICE_ID = "3b0055000851353531343431";

// --- Other Shared Configuration ---
const TEMP_MONITOR_EVENT_NAME = "GarageWebHook"; // As per your config (1).js
const SUMP_MONITOR_EVENT_NAME = "sumpData";
const MAX_HISTORY_POINTS = 1440; // Max points for LIVE data appending to charts

// --- Historical Data URLs (CSV from Google Sheets "Publish to web") ---
// This was GOOGLE_APPS_SCRIPT_URL, assuming it's the CSV link for Temp Monitor
//const GOOGLE_APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbyInmR24-KePk5B61OqiCAEbm6ZkMKqDdK3Hb8EPxvjaj8AWS1OOxoLaHlXHMjbFF0AIQ/exec';
const TEMP_MONITOR_HISTORY_CSV_URL = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRph0sdeOMbpa_5nOIC36yVgte5zWbxEXCVy6GMzB6ehhkV49_M_KMJAMx2HHM8XAi9hN2KvO83aR9b/pub?gid=0&single=true&output=csv'; // <<< VERIFY/REPLACE THIS with your actual Temp Monitor CSV publish URL
const SUMP_HISTORY_CSV_URL = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQ0LM82FFJEkD7h0B5FFjA34S-WS7CKgr3zaOLBAA7n8ybLrZ60NbBoDQl-pukkckuesAmlQOfnbbyI/pub?output=csv'; // <<< REPLACE THIS with the URL from "Publish to web" for Sump Pump data
 /* the CSV_URL is from:
  Publish your Google Sheet to the web
  Open the sheet
  Click File > Share > Publish to Web
  Select the correct sheet and CSV format*/

// -- Aquarium Monitor (BL602 / Adafruit IO) --
// Make your feeds public in Adafruit IO (Feed → Feed Info → Visibility → Public)
// Replace "your_adafruit_username" with your actual AIO username.
// Using the /api/v2/ endpoint (not the /feeds/name/csv web-download URL) because
// the API endpoint returns Access-Control-Allow-Origin: * headers, which the
// web-download URL does not — without CORS headers the browser blocks the fetch.
// Requires the feeds to be set to Public in Adafruit IO (Feed Info → Visibility).
// Particle device ID for the aquarium Photon — used by the /reset-aquarium Worker route.
// Find it at particle.io → Devices → click the device → Device ID.
const AQUARIUM_DEVICE_ID = '230043001347353136383631';

const AQUARIUM_WATER_CSV_URL   = 'https://io.adafruit.com/api/v2/etilberg/feeds/aquarium-water-temp/data';
const AQUARIUM_AMBIENT_CSV_URL = 'https://io.adafruit.com/api/v2/etilberg/feeds/aquarium-ambient-temp/data';

// Legacy thresholds, no longer read by the dashboard -- the card colour and
// the chart limit lines both come from CARD_LIMITS.aquariumWater below.
const AQUARIUM_WATER_HIGH_F  = 81.0;
const AQUARIUM_WATER_LOW_F   = 77.0;

// Sentinel value the firmware posts when a sensor is offline
const AQUARIUM_OFFLINE_VALUE = -999;

// Rate-of-change alert — shows a warning on the card when water temp changes
// more than AQUARIUM_ROC_THRESHOLD_F degrees within AQUARIUM_ROC_WINDOW_MIN minutes.
const AQUARIUM_ROC_WINDOW_MIN    = 30;   // look-back window in minutes
const AQUARIUM_ROC_THRESHOLD_F   = 1.0;  // minimum change (°F) to show the indicator

// Logging interval (minutes) — used by the staleness indicator
const LOG_INTERVAL_MIN = 5;

// --- End of Configuration ---
console.log("DEBUG: config.js loaded.");
if (typeof GOOGLE_APPS_SCRIPT_URL !== 'undefined') { // Cleanup if old variable exists
    console.warn("DEBUG: Old GOOGLE_APPS_SCRIPT_URL found in config.js, consider removing it if TEMP_MONITOR_HISTORY_CSV_URL is used for CSV fetching.");
}


// -- Analog card limits ------------------------------------------------------
// Card background turns BLUE when the value is below `low` and RED when above
// `high`; inside the range it keeps the normal background. Use null to skip a side.
// Edit the numbers here to tune; no other code changes are needed.
const CARD_LIMITS = {
  fridge:         { low: 32.8,  high: 41  },  // deg F
  freezer:        { low: -15, high: 0  },  // deg F, chest freezer (the original)
  freezer2:       { low: -15, high: 0  },  // deg F, freezer beside the fridge
  garage:         { low: 0,   high: 100 },  // deg F
  sumpTemp:       { low: 60,  high: 75  },  // deg F, basement
  sumpPower:      { low: 5,    high: 7   },  // volts
  nestTemp:       { low: 62,  high: 78  },  // deg F, indoor
  nestHumidity:   { low: 25,  high: 60  },  // % RH
  aquariumWater:  { low: 77,  high: 81  },  // deg F
  aquariumAmbient:{ low: 62,  high: 78  }   // deg F
};

// -- Sphere alarm monitor (top-bar dot + Alarm Monitor section) ----------------
// Published by the ESP32-C6 alarm monitor (sphere.local) to public Adafruit IO feeds.
const SPHERE_STATE_URL = 'https://io.adafruit.com/api/v2/etilberg/feeds/sphere-state/data/last';
const SPHERE_LOG_URL   = 'https://io.adafruit.com/api/v2/etilberg/feeds/sphere-log/data?limit=50';
const SPHERE_OFFLINE_MIN = 15;              // no report for this long -> white "offline" dot
const SPHERE_REFRESH_MS  = 2 * 60 * 1000;   // how often the page re-reads both feeds

// Indoor Climate section shows "Stale" when the Worker's newest Nest reading is older than this.
const STATUS_NEST_STALE_MIN = 20;

// -- Electric and gas meters -----------------------------------------------------------
// Public Adafruit IO feeds, posted every 5 minutes by the RTL-SDR helper on the
// Windows PC, which listens to the utility meters' own radio broadcasts.
const ELECTRIC_FEED_URL  = 'https://io.adafruit.com/api/v2/etilberg/feeds/electric-meter/data';
const GAS_FEED_URL       = 'https://io.adafruit.com/api/v2/etilberg/feeds/gas-meter/data';
const METER_STALE_MIN    = 20;   // no meter reading for this long -> "Stale"

// Watertown Municipal Utilities usage rates, for the cost shown with each day's
// use. Usage only: monthly base charges and taxes are not included.
const UTILITY_RATES = {
  electric: { perUnit: 0.074, summerPerUnit: 0.091, summerMonths: [7, 8, 9] },  // $ per kWh; summer = July-September
  gas:      { perUnit: 0.637 / 100 },   // $ per cubic foot ($0.637 per CCF, 1 CCF = 100 cubic feet)
  water:    { perUnit: 4.42 / 100 },    // $ per cubic foot ($4.42 per CCF), for when water is added
};

// -- Sump run-time trend -------------------------------------------------------
// The "Run Time Trend" card turns red when the median run time of the 10 most
// recent cycles is more than this many percent above the 30-day median.
const SUMP_RUNTIME_TREND_WARN_PCT = 25;
