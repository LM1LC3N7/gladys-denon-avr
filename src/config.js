// -----------------------------------------------------------------------------
// Integration configuration.
//
// The configuration is filled in by the user in Gladys, from the `config_schema`
// declared in `gladys-assistant-integration.json`. The SDK fetches it for you
// (`gladys.getConfig()`) and notifies you of every change through
// `gladys.onConfigUpdated()`.
//
// Discovery (SSDP) is the primary way an AVR's IP is known — see
// src/denon/discovery.js and src/devices/index.js — so every key here is
// optional: an empty config still works as long as SSDP finds the receiver.
// -----------------------------------------------------------------------------

import { normalizeZone } from './denon/protocol.js';

// Defaults: they MUST stay consistent with the `default` values declared in the
// `config_schema` of the manifest.
export const DEFAULT_CONFIG = {
  // Manual IP/hostname fallback, for networks that block SSDP multicast
  // (VLANs, several NICs on the Gladys host...) or with more receivers than
  // SSDP can reach. One value for the common case; a comma-separated list
  // (e.g. "192.168.1.50, 192.168.1.51") to add several receivers by hand at
  // once — see the `hosts` array below, which is what discovery actually
  // consumes. A single value here behaves exactly as before this field
  // supported a list. Leave empty to rely entirely on discovery.
  host: '',
  // Telnet port. Denon/Marantz AVRs use 23 on every model; exposed as an
  // advanced override rather than hardcoded, in case of a non-standard setup.
  port: 23,
  // Backoff base (seconds) between Telnet reconnect attempts, see
  // src/denon/telnet.js#computeReconnectDelayMs.
  reconnect_interval_seconds: 10,
  // Per-user rename/hide list for the source dropdown, e.g.
  // "SAT/CBL=Chromecast, GAME=" (renames SAT/CBL, hides GAME). See
  // normalizeConfig() for the exact syntax. Leave empty to show every
  // SOURCE_CODES entry under its protocol name, unchanged.
  source_overrides: '',
  // Which zone of a multi-zone receiver the device controls: 'main' (the
  // default — and what every command targets unless changed here), 'zone2'
  // or 'zone3'. See ZONE in src/denon/protocol.js. Anything unknown falls
  // back to 'main'.
  zone: 'main',
  // Radio ad-break detection (src/adbreak/), opt-in: on, it reaches the
  // internet (TuneIn, Deezer, the station's website) and, for the jingles,
  // downloads the radio stream a second time. Publishes the AD_BREAK state...
  ad_break_detection: false,
  // ...and lowers the volume during breaks (off: the state alone is
  // published, for a user-made scene to act on it).
  ad_break_auto_duck: true,
  // Recognize the station's ad jingles by decoding its stream (ffmpeg).
  ad_break_jingles: true,
  // How much lower (HEOS volume levels, 0-100 scale) during a break.
  ad_break_volume_drop: 20,
  // ...but never below this level (0-100), so the ads stay audible.
  ad_break_min_volume: 20,
  // The time zone of the hours learned and shown (ad windows, hours with
  // ads, weekdays vs weekends): Gladys runs integration containers in UTC.
  // An IANA name, see applyTimezone().
  timezone: 'Europe/Paris',
  // "Speak on a speaker" volume, 0-100 % — 0 keeps the receiver's current
  // volume. Gladys drops the volume a scene asks for before it reaches an
  // external integration (see src/devices/announcements.js), hence a
  // setting of our own.
  announcement_volume: 0,
  // Give back the volume, input and power state the receiver had before an
  // announcement, once it is over (src/devices/announcements.js).
  announcement_restore: true,
  // Seconds to wait after the receiver reports its power on before an
  // announcement goes on (forum topic 10722, post 44: an AVR-S650H reports
  // PWON 5 s before its audio output is ready). 0-15.
  wake_delay_seconds: 4,
  // "Reboot HEOS" (scene action, device button — src/devices/reboot.js):
  // off by default, a reboot stops the music and takes HEOS away for about
  // a minute. Read again from Gladys right before the command is sent.
  allow_heos_reboot: false,
  // The music service the Gladys music player searches (src/devices/music.js):
  // `auto` (Qobuz when it is signed in, else every service that can search),
  // `all`, or a service key of src/heos/services.js (`tidal`, `deezer`…).
  music_search_service: 'auto',
};

export const WAKE_DELAY_MAX_SECONDS = 15;

/** The wake delay in seconds: within [0, 15], the default when unreadable or out of bounds. */
function wakeDelaySeconds(raw) {
  const readable = typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '');
  const value = readable ? Number(raw) : NaN;
  return Number.isFinite(value) && value >= 0 && value <= WAKE_DELAY_MAX_SECONDS
    ? value
    : DEFAULT_CONFIG.wake_delay_seconds;
}

/** The pause after the power report, in ms (whole), from a normalized config. */
export function wakeDelayMs(config = {}) {
  return Math.round(wakeDelaySeconds(config?.wake_delay_seconds) * 1000);
}

/** A whole volume level within [min, 100]; `fallback` when not a number. */
function clampLevel(raw, min, fallback) {
  const value = raw === '' || raw == null ? fallback : Number(raw);
  return Math.round(Math.min(100, Math.max(min, Number.isFinite(value) ? value : fallback)));
}

/**
 * Merge the user config with the defaults.
 * @param {Record<string, unknown>} raw config returned by the SDK
 */
export function normalizeConfig(raw = {}) {
  const rawHost = typeof raw.host === 'string' ? raw.host : DEFAULT_CONFIG.host;
  // Comma-separated list -> deduplicated, trimmed, non-empty hosts. A single
  // value with no comma is just a one-element list, so this is a superset of
  // the old single-host behavior, not a breaking change to it.
  const hosts = [
    ...new Set(
      rawHost
        .split(',')
        .map((host) => host.trim())
        .filter(Boolean),
    ),
  ];

  return {
    ...DEFAULT_CONFIG,
    ...raw,
    // Kept for backward compatibility with any code expecting a single
    // `host` string (e.g. the connectDevice() last-resort fallback in
    // src/devices/avr.js): the first configured host, or '' if none.
    host: hosts[0] ?? '',
    // What discovery (src/devices/index.js) actually iterates over.
    hosts,
    port: Number(raw.port ?? DEFAULT_CONFIG.port) || DEFAULT_CONFIG.port,
    reconnect_interval_seconds:
      Number(raw.reconnect_interval_seconds ?? DEFAULT_CONFIG.reconnect_interval_seconds) ||
      DEFAULT_CONFIG.reconnect_interval_seconds,
    zone: normalizeZone(raw.zone),
    ad_break_detection: raw.ad_break_detection === true,
    ad_break_auto_duck: raw.ad_break_auto_duck !== false,
    ad_break_jingles: raw.ad_break_jingles !== false,
    ad_break_volume_drop: clampLevel(
      raw.ad_break_volume_drop,
      1,
      DEFAULT_CONFIG.ad_break_volume_drop,
    ),
    ad_break_min_volume: clampLevel(raw.ad_break_min_volume, 0, DEFAULT_CONFIG.ad_break_min_volume),
    timezone:
      typeof raw.timezone === 'string' && raw.timezone.trim()
        ? raw.timezone.trim()
        : DEFAULT_CONFIG.timezone,
    announcement_volume: Math.round(
      Math.max(0, Math.min(100, Number(raw.announcement_volume ?? 0) || 0)),
    ),
    announcement_restore: raw.announcement_restore !== false,
    wake_delay_seconds: wakeDelaySeconds(raw.wake_delay_seconds),
    // Only the boolean true allows it: a string, a number or anything
    // unreadable keeps the reboot off.
    allow_heos_reboot: raw.allow_heos_reboot === true,
    music_search_service:
      typeof raw.music_search_service === 'string' && raw.music_search_service.trim()
        ? raw.music_search_service.trim().toLowerCase()
        : DEFAULT_CONFIG.music_search_service,
    sourceOverrides: parseSourceOverrides(
      typeof raw.source_overrides === 'string'
        ? raw.source_overrides
        : DEFAULT_CONFIG.source_overrides,
    ),
  };
}

/**
 * Make `timezone` (an IANA name like "Europe/Paris") the process's local
 * time zone: every local-time computation of the integration (the minute,
 * hour and day of an ad break, their display) then follows the user's
 * clock instead of the container's UTC. Node applies a new `TZ` at once.
 * @returns {boolean} false (and nothing changed) for an unknown time zone
 */
export function applyTimezone(timezone) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    return false;
  }
  process.env.TZ = timezone;
  return true;
}

/**
 * Whether a config change affects the AVR sessions already open: each
 * Telnet/HEOS session captures the zone (line parsing, HEOS player pick), the
 * port, the reconnect backoff and the source overrides (source_index
 * publishing) when it opens — see connectDevice() in src/devices/avr.js — so
 * any of them changing means reopening every session for the change to apply
 * right away instead of at the next container restart.
 * @param {ReturnType<typeof normalizeConfig>} previous
 * @param {ReturnType<typeof normalizeConfig>} next
 */
export function sessionConfigChanged(previous, next) {
  return (
    previous.zone !== next.zone ||
    previous.port !== next.port ||
    previous.reconnect_interval_seconds !== next.reconnect_interval_seconds ||
    JSON.stringify(previous.sourceOverrides) !== JSON.stringify(next.sourceOverrides)
  );
}

/**
 * Parse the `source_overrides` string into `{ [SI code]: label }`, consumed
 * by src/devices/avr.js#buildFeatures() to build the source dropdown's
 * `supported_options`. Syntax: comma-separated `CODE=Label` pairs.
 *   - "SAT/CBL=Chromecast"  -> renames SAT/CBL to "Chromecast" in the dropdown
 *   - "GAME="               -> hides GAME from the dropdown entirely
 * The code is matched case-insensitively against SOURCE_CODES (normalized
 * to uppercase here); the label keeps whatever case the user typed. An
 * entry with no "=" is ignored (nothing to key it on).
 */
function parseSourceOverrides(raw) {
  const overrides = {};
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) {
      continue;
    }
    const equalsIndex = trimmed.indexOf('=');
    if (equalsIndex === -1) {
      continue;
    }
    const code = trimmed.slice(0, equalsIndex).trim().toUpperCase();
    if (!code) {
      continue;
    }
    overrides[code] = trimmed.slice(equalsIndex + 1).trim();
  }
  return overrides;
}
