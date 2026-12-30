'use strict';

const SETTING_HOST = 'speakerHost';
const SETTING_POLL = 'pollSeconds';

const DEFAULT_POLL_SECONDS = 120;
const MIN_POLL_SECONDS = 30;
const MAX_POLL_SECONDS = 3600;

function isValidHost(value) {
  const text = String(value || '').trim();
  if (!text) return false;
  // IPv4 only. Sonos always announces LOCATION with an IP, never a hostname, and a
  // name that cannot be resolved would give a far more cryptic error later.
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(text)
    && text.split('.').every((part) => Number(part) <= 255);
}

// Polling is the only way to catch changes made in the Sonos app: AlarmClock
// sends no events we can subscribe to without a callback server of our own. The
// default is deliberately calm; alarms rarely change, and Homey Pro has little
// RAM to spare.
function resolvePollSeconds(settings) {
  const stored = settings.get(SETTING_POLL);
  // Homey's settings.get() gives null for an unset value, and Number(null) is 0,
  // not NaN. Without this check the default is lost and zero is clamped to the
  // lower limit instead, which gave four times more frequent polling than intended.
  if (stored === null || stored === undefined || stored === '') return DEFAULT_POLL_SECONDS;

  const raw = Number(stored);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_POLL_SECONDS;
  return Math.min(MAX_POLL_SECONDS, Math.max(MIN_POLL_SECONDS, Math.round(raw)));
}

// IPs have to be compared octet by octet. String sorting puts ".118" before
// ".35", which made the app pick an arbitrary speaker instead of the lowest one,
// and the choice was also unstable across restarts.
function compareHosts(a, b) {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);
  for (let i = 0; i < 4; i += 1) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

function sortHosts(hosts) {
  return [...hosts].sort(compareHosts);
}

function resolveHost(settings) {
  const configured = String(settings.get(SETTING_HOST) || '').trim();
  if (isValidHost(configured)) return { host: configured, source: 'settings' };
  return { host: null, source: 'discovery' };
}

module.exports = {
  SETTING_HOST,
  SETTING_POLL,
  DEFAULT_POLL_SECONDS,
  MIN_POLL_SECONDS,
  MAX_POLL_SECONDS,
  isValidHost,
  resolveHost,
  resolvePollSeconds,
  compareHosts,
  sortHosts,
};
