'use strict';

// Sonos describes recurrence either with a keyword or as "ON_" followed by
// weekday numbers, where 0 is Sunday. Both forms must go in and out of the Flow cards.

const { translate } = require('./i18n');

const KEYWORDS = ['ONCE', 'DAILY', 'WEEKDAYS', 'WEEKENDS'];

// Indexed by the weekday numbers Sonos uses, where 0 is Sunday. The labels
// themselves live in locales/, in the same group the pairing view reads, so the
// two can never drift apart.
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// The presets in the device settings. "custom" means that the seven day choices
// apply as they are; it is the default value, so a stored preset never overrides
// days the user has set themselves.
const DAY_PRESETS = {
  daily: [0, 1, 2, 3, 4, 5, 6],
  weekdays: [1, 2, 3, 4, 5],
  weekends: [0, 6],
};

function daysForPreset(preset) {
  const days = DAY_PRESETS[String(preset || '').toLowerCase()];
  return days ? days.slice() : null;
}

function isValidRecurrence(value) {
  const text = String(value || '').toUpperCase();
  if (KEYWORDS.includes(text)) return true;
  return /^ON_[0-6]{1,7}$/.test(text) && !hasRepeatedDay(text.slice(3));
}

function hasRepeatedDay(digits) {
  return new Set(digits).size !== digits.length;
}

// The days are sorted and deduplicated. Sonos accepts "ON_51" but reports it back
// in its own order, and then the device would look changed on the next poll even
// though nothing had changed.
function daysToRecurrence(days) {
  const unique = [...new Set(
    (days || [])
      .map((day) => Number(day))
      .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6),
  )].sort((a, b) => a - b);

  if (unique.length === 0) return null;
  if (unique.length === 7) return 'DAILY';
  return `ON_${unique.join('')}`;
}

function recurrenceToDays(recurrence) {
  const text = String(recurrence || '').toUpperCase();
  if (text === 'DAILY') return [0, 1, 2, 3, 4, 5, 6];
  if (text === 'WEEKDAYS') return [1, 2, 3, 4, 5];
  if (text === 'WEEKENDS') return [0, 6];
  if (text === 'ONCE') return [];
  const match = /^ON_([0-6]{1,7})$/.exec(text);
  if (!match) return [];
  return [...new Set(match[1].split('').map(Number))].sort((a, b) => a - b);
}

// The order of the week as it is READ. Sonos numbers Sunday as 0, and a plain
// sort gave "Sun, Fri, Sat" for a Friday-to-Sunday alarm. Here the week starts on
// Monday, as it does in Norway and the rest of Europe.
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

// The patterns Sonos has its own keywords for. The app always writes the ON_ form
// (daysToRecurrence never produces WEEKDAYS or WEEKENDS), so without this lookup
// "Weekdays" would never be shown, only the five days written out in full.
function matchKeyword(days) {
  const set = new Set(days);
  const is = (list) => set.size === list.length && list.every((day) => set.has(day));

  if (is([0, 1, 2, 3, 4, 5, 6])) return 'DAILY';
  if (is([1, 2, 3, 4, 5])) return 'WEEKDAYS';
  if (is([0, 6])) return 'WEEKENDS';
  return null;
}

// The shortest possible description that is still unambiguous. A sensor tile in
// Homey shows about twenty characters, and anything beyond that vanishes without
// a word, so length is not cosmetics: it decides whether the value is readable at
// all.
function describeDays(days, lang) {
  const set = new Set(days);
  const ordered = WEEK_ORDER.filter((day) => set.has(day));
  if (ordered.length === 0) return '';

  const labels = DAY_KEYS.map((key) => translate(lang, `days.${key}`));
  const parts = [];
  let run = [ordered[0]];

  // Three or more days in a row are written as a range. Two get no shorter with a
  // dash, and "Mon-Tue" would also read as a range without being one.
  const flush = () => {
    if (run.length >= 3) parts.push(`${labels[run[0]]}–${labels[run[run.length - 1]]}`);
    else for (const day of run) parts.push(labels[day]);
  };

  for (let i = 1; i < ordered.length; i += 1) {
    const adjacent = WEEK_ORDER.indexOf(ordered[i]) === WEEK_ORDER.indexOf(ordered[i - 1]) + 1;
    if (adjacent) { run.push(ordered[i]); continue; }
    flush();
    run = [ordered[i]];
  }
  flush();

  return parts.join(', ');
}

function describeRecurrence(recurrence, language = 'en') {
  const text = String(recurrence || '').toUpperCase();

  // translate() falls back to English on its own, so an unknown language needs no
  // special case here.
  if (KEYWORDS.includes(text)) return translate(language, `recurrence.${text.toLowerCase()}`);

  const days = recurrenceToDays(text);
  if (days.length === 0) return text || '';

  const keyword = matchKeyword(days);
  if (keyword) return translate(language, `recurrence.${keyword.toLowerCase()}`);

  return describeDays(days, language);
}

module.exports = {
  KEYWORDS,
  WEEK_ORDER,
  matchKeyword,
  describeDays,
  DAY_PRESETS,
  daysForPreset,
  isValidRecurrence,
  daysToRecurrence,
  recurrenceToDays,
  describeRecurrence,
};
