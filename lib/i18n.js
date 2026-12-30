'use strict';

// Every user-facing string belongs in locales/<language>.json, including the ones
// lib/ produces. lib/ has no `homey` and therefore no homey.__(), so it reads the
// same files directly. The point is that adding a language is adding a file and
// listing it here, never editing the code that builds the text.
//
// The files are required rather than read from disk so that they are resolved once,
// at load, and a missing or malformed file fails loudly during validation instead of
// at the moment a user with that language opens the app.

const LOCALES = {
  en: require('../locales/en.json'),
  no: require('../locales/no.json'),
  nl: require('../locales/nl.json'),
  de: require('../locales/de.json'),
  fr: require('../locales/fr.json'),
  it: require('../locales/it.json'),
  sv: require('../locales/sv.json'),
  es: require('../locales/es.json'),
  da: require('../locales/da.json'),
  ru: require('../locales/ru.json'),
  pl: require('../locales/pl.json'),
  ko: require('../locales/ko.json'),
  ar: require('../locales/ar.json'),
};

// English is what Homey itself falls back on, so it is what we fall back on too.
const FALLBACK = 'en';

function lookup(table, key) {
  return String(key).split('.').reduce(
    (node, part) => (node && typeof node === 'object' ? node[part] : undefined),
    table,
  );
}

// __name__ is Homey's own placeholder syntax. Using it here too means a string can
// be moved between homey.__() and this function without being rewritten.
function fill(text, vars) {
  if (!vars) return text;
  return text.replace(/__([A-Za-z0-9_]+)__/g, (match, name) => (
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
  ));
}

// An unknown language falls back to English, and so does a key the language is
// missing. A key no language has returns the key itself: visible in testing, but it
// never throws in front of a user.
function translate(language, key, vars) {
  const table = LOCALES[language] || LOCALES[FALLBACK];
  let text = lookup(table, key);
  if (typeof text !== 'string') text = lookup(LOCALES[FALLBACK], key);
  if (typeof text !== 'string') return String(key);
  return fill(text, vars);
}

function languages() {
  return Object.keys(LOCALES);
}

function has(language) {
  return Object.prototype.hasOwnProperty.call(LOCALES, language);
}

module.exports = {
  FALLBACK,
  has,
  languages,
  translate,
};
