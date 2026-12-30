'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { describeAlarm } = require('../lib/alarm-name');
const { BUZZER_URI } = require('../lib/alarm-clock');

const buzzer = {
  id: '34', startTime: '08:30:00', recurrence: 'DAILY', programURI: BUZZER_URI,
};
const music = {
  id: '12', startTime: '09:00:00', recurrence: 'WEEKDAYS', programURI: 'x-rincon-cpcontainer:1006',
};

test('the room comes first, then the time', () => {
  // "Alarm 08:30 daily" and "Music alarm 09:00" were impossible to tell apart when
  // the room was missing and half of the lines started the same way.
  assert.strictEqual(describeAlarm(buzzer, 'Soverom', 'no'), 'Soverom 08:30 (Daglig)');
});

test('music alarms are marked as music', () => {
  assert.strictEqual(describeAlarm(music, 'Soverom', 'no'), 'Soverom 09:00 (Ukedager, musikk)');
  assert.strictEqual(describeAlarm(music, 'Bedroom', 'en'), 'Bedroom 09:00 (Weekdays, music)');
});

test('two alarms in different rooms get different names', () => {
  assert.notStrictEqual(
    describeAlarm(buzzer, 'Soverom', 'no'),
    describeAlarm(buzzer, 'Kontor', 'no'),
  );
});

test('falls back to the ID when both room and time are missing', () => {
  const broken = { id: '99', startTime: '', recurrence: '', programURI: BUZZER_URI };
  assert.strictEqual(describeAlarm(broken, '', 'no'), 'Alarm 99');
});

test('manages without a room, but keeps the time', () => {
  assert.strictEqual(describeAlarm(buzzer, '', 'no'), '08:30 (Daglig)');
});
