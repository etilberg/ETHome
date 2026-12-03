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
  fridge:         { low: 34,  high: 41  },  // deg F
  freezer:        { low: -15, high: 0  },  // deg F
  garage:         { low: 0,   high: 100 },  // deg F
  sumpTemp:       { low: 60,  high: 75  },  // deg F, basement
  sumpPower:      { low: 5,    high: 7   },  // volts
  nestTemp:       { low: 62,  high: 78  },  // deg F, indoor
  nestHumidity:   { low: 25,  high: 60  },  // % RH
  aquariumWater:  { low: 77,  high: 81  },  // deg F
  aquariumAmbient:{ low: 62,  high: 78  }   // deg F
};

// -- Global status dot (top bar) ---------------------------------------------
// Dot goes red if any card is out of its limits, a connection is lost/errored,
// or a data source has gone quiet for longer than these thresholds (minutes).
const STATUS_TEMP_MONITOR_STALE_MIN = 15;   // fridge/freezer/garage live feed (publishes every 2 min)
const STATUS_SUMP_STALE_MIN         = 10;   // sump live feed (publishes every 2 min)
// 3x the logging interval: the page only polls Adafruit IO every 5 minutes,
// so a perfectly healthy reading can look almost 10 minutes old.
const STATUS_AQUARIUM_STALE_MIN     = 3 * LOG_INTERVAL_MIN;
const STATUS_NEST_STALE_MIN         = 20;   // Worker stores a Nest reading every 5 min
const STATUS_CONN_GRACE_SEC         = 60;   // a connection must stay down this long to count
const STATUS_STARTUP_GRACE_SEC      = 30;   // stay grey while connections come up

// -- Sump run-time trend -------------------------------------------------------
// The "Run Time Trend" card turns red when the median run time of the 10 most
// recent cycles is more than this many percent above the 30-day median.
const SUMP_RUNTIME_TREND_WARN_PCT = 25;

// -- EV charger (ChargePoint Home Flex) ----------------------------------------
// Published to Adafruit IO by tools/ev_charger/ev_charger.py on the PrinterPi.
const EV_LIVE_URL  = 'https://io.adafruit.com/api/v2/etilberg/feeds/ev-live/data/last';
const EV_DAILY_URL = 'https://io.adafruit.com/api/v2/etilberg/feeds/ev-daily/data/last';
const STATUS_EV_STALE_MIN = 20;   // the reader publishes every 5 minutes
