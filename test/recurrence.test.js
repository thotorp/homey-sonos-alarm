'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  isValidRecurrence, daysToRecurrence, recurrenceToDays, describeRecurrence, daysForPreset,
} = require('../lib/recurrence');

test('accepts the keywords Sonos uses', () => {
  for (const value of ['ONCE', 'DAILY', 'WEEKDAYS', 'WEEKENDS']) {
    assert.ok(isValidRecurrence(value), value);
  }
});

test('accepts the ON_ form', () => {
  assert.ok(isValidRecurrence('ON_135'));
  assert.ok(isValidRecurrence('ON_0'));
});

test('rejects nonsense and repeated days', () => {
  for (const value of ['SOMETIMES', 'ON_', 'ON_7', 'ON_112', '', null]) {
    assert.ok(!isValidRecurrence(value), `should have rejected ${value}`);
  }
});

test('sorts and deduplicates days', () => {
  // Sonos reports the days in its own order. Without sorting, the device would
  // look changed on every poll.
  assert.strictEqual(daysToRecurrence([5, 1, 1, 3]), 'ON_135');
});

test('all seven days become DAILY, not ON_0123456', () => {
  assert.strictEqual(daysToRecurrence([0, 1, 2, 3, 4, 5, 6]), 'DAILY');
});

test('no days give null so that the call can be rejected', () => {
  assert.strictEqual(daysToRecurrence([]), null);
  assert.strictEqual(daysToRecurrence(['tull']), null);
});

test('translates keywords to days, with Sunday as 0', () => {
  assert.deepStrictEqual(recurrenceToDays('WEEKDAYS'), [1, 2, 3, 4, 5]);
  assert.deepStrictEqual(recurrenceToDays('WEEKENDS'), [0, 6]);
  assert.deepStrictEqual(recurrenceToDays('DAILY'), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepStrictEqual(recurrenceToDays('ONCE'), []);
});

test('a round trip through days preserves the value', () => {
  assert.strictEqual(daysToRecurrence(recurrenceToDays('ON_135')), 'ON_135');
  assert.strictEqual(daysToRecurrence(recurrenceToDays('WEEKDAYS')), 'ON_12345');
});

test('the presets give the right days', () => {
  assert.deepStrictEqual(daysForPreset('daily'), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepStrictEqual(daysForPreset('weekdays'), [1, 2, 3, 4, 5]);
  assert.deepStrictEqual(daysForPreset('weekends'), [0, 6]);
});

test('custom and unknown presets give null, not empty days', () => {
  // Null means "do not touch the days". An empty list would clear all seven.
  assert.strictEqual(daysForPreset('custom'), null);
  assert.strictEqual(daysForPreset(''), null);
  assert.strictEqual(daysForPreset(undefined), null);
  assert.strictEqual(daysForPreset('tull'), null);
});

test('presets cannot be changed from outside', () => {
  // If the internal list is returned directly, a caller can mutate the table for
  // all later lookups.
  const first = daysForPreset('weekdays');
  first.push(6);
  assert.deepStrictEqual(daysForPreset('weekdays'), [1, 2, 3, 4, 5]);
});

test('presets and recurrence agree with each other', () => {
  assert.strictEqual(daysToRecurrence(daysForPreset('daily')), 'DAILY');
  assert.strictEqual(daysToRecurrence(daysForPreset('weekdays')), 'ON_12345');
  assert.strictEqual(daysToRecurrence(daysForPreset('weekends')), 'ON_06');
});

test('describes recurrence in both languages', () => {
  assert.strictEqual(describeRecurrence('DAILY', 'no'), 'Daglig');
  assert.strictEqual(describeRecurrence('DAILY', 'en'), 'Daily');
  assert.strictEqual(describeRecurrence('ON_15', 'no'), 'man, fre');
  assert.strictEqual(describeRecurrence('ON_15', 'en'), 'Mon, Fri');
});

test('falls back to English for an unknown language', () => {
  assert.strictEqual(describeRecurrence('DAILY', 'de'), 'Daily');
});

// ---- as short as possible, but still unambiguous ----
//
// A sensor tile in Homey shows about twenty characters. "man, tir, ons, tor, fre"
// is twenty-three, and the rest vanished without a word, so length is a
// requirement here, not cosmetics. At the same time no abbreviation may collapse
// two different sets of days into the same text.

test('patterns Sonos has keywords for are recognised in the ON_ form', () => {
  // daysToRecurrence always produces the ON_ form, never WEEKDAYS. Without the
  // lookup "Weekdays" would never be shown.
  assert.strictEqual(describeRecurrence(daysToRecurrence([1, 2, 3, 4, 5]), 'no'), 'Ukedager');
  assert.strictEqual(describeRecurrence(daysToRecurrence([1, 2, 3, 4, 5]), 'en'), 'Weekdays');
  assert.strictEqual(describeRecurrence(daysToRecurrence([0, 6]), 'no'), 'Helg');
  assert.strictEqual(describeRecurrence(daysToRecurrence([0, 6]), 'en'), 'Weekends');
  assert.strictEqual(describeRecurrence(daysToRecurrence([0, 1, 2, 3, 4, 5, 6]), 'no'), 'Daglig');
});

test('the week starts on Monday, not on Sunday', () => {
  // Sonos numbers Sunday as 0. A plain sort gave "Sun, Fri, Sat".
  assert.strictEqual(describeRecurrence('ON_056', 'no'), 'fre–søn');
  assert.strictEqual(describeRecurrence('ON_01', 'no'), 'man, søn');
  assert.strictEqual(describeRecurrence('ON_012345', 'no'), 'man–fre, søn');
});

test('three or more days in a row are written as a range', () => {
  assert.strictEqual(describeRecurrence('ON_123', 'no'), 'man–ons');
  assert.strictEqual(describeRecurrence('ON_1234', 'no'), 'man–tor');
  assert.strictEqual(describeRecurrence('ON_23456', 'en'), 'Tue–Sat');
});

test('two days are listed, since a dash does not make them shorter', () => {
  assert.strictEqual(describeRecurrence('ON_12', 'no'), 'man, tir');
  assert.strictEqual(describeRecurrence('ON_25', 'no'), 'tir, fre');
});

test('scattered days are listed individually', () => {
  assert.strictEqual(describeRecurrence('ON_135', 'no'), 'man, ons, fre');
  assert.strictEqual(describeRecurrence('ON_1', 'no'), 'man');
});

test('several ranges in the same week are separated by commas', () => {
  // Monday to Wednesday, and Friday to Sunday: two runs, no Thursday.
  assert.strictEqual(describeRecurrence('ON_0123 56'.replace(' ', ''), 'no'), 'man–ons, fre–søn');
});

test('no two day combinations get the same text', () => {
  // The most important property: the abbreviation should save space, not lose
  // information. All 127 non-empty combinations, in both languages.
  for (const language of ['no', 'en']) {
    const seen = new Map();

    for (let mask = 1; mask < 128; mask += 1) {
      const days = [0, 1, 2, 3, 4, 5, 6].filter((day) => mask & (1 << day));
      const recurrence = daysToRecurrence(days);

      // The recurrence must also be readable back to exactly the same days.
      assert.deepStrictEqual(recurrenceToDays(recurrence), days, recurrence);

      const label = describeRecurrence(recurrence, language);
      const key = days.join(',');
      const clash = seen.get(label);
      assert.ok(clash === undefined || clash === key,
        `"${label}" is used by both ${clash} and ${key}`);
      seen.set(label, key);
    }
  }
});

test('no common combination is longer than a tile can hold', () => {
  // Weekdays, weekend, daily, single days and contiguous runs are what people
  // actually choose. They must all fit.
  const common = [[1, 2, 3, 4, 5], [0, 6], [0, 1, 2, 3, 4, 5, 6], [1], [6],
    [1, 2, 3], [1, 2, 3, 4], [2, 3, 4, 5, 6], [5, 6, 0]];

  for (const days of common) {
    const label = describeRecurrence(daysToRecurrence(days), 'no');
    assert.ok(label.length <= 12, `${days} gave "${label}" (${label.length} characters)`);
  }
});
