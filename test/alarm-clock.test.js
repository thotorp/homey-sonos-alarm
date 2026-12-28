'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  parseAlarms, normalizeTime, clampVolume, alarmToArgs, validateAlarm, normalizeAlarm,
  mergeAlarm, findEquivalentAlarm, ALARM_FIELDS, CREATE_FIELDS, BUZZER_URI,
} = require('../lib/alarm-clock');
const { LIST_ALARMS_RESPONSE } = require('./fixtures');

test('parses all the alarms from a real ListAlarms reply', () => {
  const alarms = parseAlarms(LIST_ALARMS_RESPONSE);
  assert.strictEqual(alarms.length, 3);
  assert.deepStrictEqual(alarms.map((a) => a.id), ['485', '575', '2587']);
});

test('does not lose alarms that are containers with a Content child', () => {
  // Alarms made in the Sonos app are written as <Alarm …><Content …/></Alarm>,
  // not self-closing. They disappeared silently, and it was the user's OWN alarms
  // that went missing while the ones the app had made itself came through.
  const container = parseAlarms(LIST_ALARMS_RESPONSE).find((a) => a.id === '2587');
  assert.ok(container, 'alarm 2587 should be included');
  assert.strictEqual(container.startTime, '07:00:00');
  assert.strictEqual(container.enabled, true);
  assert.strictEqual(container.volume, 20);
});

test('counts as many alarms as there are Alarm elements', () => {
  // The guard against the whole class of bug: if these two differ, the parser drops something.
  const raw = (LIST_ALARMS_RESPONSE.match(/&lt;Alarm\b/g) || []).length;
  assert.strictEqual(parseAlarms(LIST_ALARMS_RESPONSE).length, raw);
});

test('reads StartTime out even though the field is called StartLocalTime in', () => {
  const [first] = parseAlarms(LIST_ALARMS_RESPONSE);
  assert.strictEqual(first.startTime, '10:00:00');
});

test('interprets Enabled and IncludeLinkedZones as booleans', () => {
  const [first] = parseAlarms(LIST_ALARMS_RESPONSE);
  assert.strictEqual(first.enabled, false);
  assert.strictEqual(first.includeLinkedZones, false);
});

test('decodes the ampersand in the Spotify URI correctly', () => {
  const [first] = parseAlarms(LIST_ALARMS_RESPONSE);
  assert.ok(first.programURI.includes('&flags=10860'));
  assert.ok(!first.programURI.includes('&amp;'));
});

test('the buzzer alarm has empty metadata', () => {
  const buzzer = parseAlarms(LIST_ALARMS_RESPONSE).find((a) => a.id === '575');
  assert.strictEqual(buzzer.programURI, BUZZER_URI);
  assert.strictEqual(buzzer.programMetaData, '');
});

test('normalises times to HH:MM:SS', () => {
  assert.strictEqual(normalizeTime('7:30'), '07:30:00');
  assert.strictEqual(normalizeTime('07:30'), '07:30:00');
  assert.strictEqual(normalizeTime('23:59:59'), '23:59:59');
});

test('accepts a time without a colon', () => {
  // The field is filled in by hand; demanding a colon is needless tyranny.
  assert.strictEqual(normalizeTime('0700'), '07:00:00');
  assert.strictEqual(normalizeTime('700'), '07:00:00');
  assert.strictEqual(normalizeTime('0730'), '07:30:00');
  assert.strictEqual(normalizeTime('730'), '07:30:00');
  assert.strictEqual(normalizeTime('2359'), '23:59:00');
});

test('two digits or fewer are hours, not minutes', () => {
  // "7" must be seven in the morning, not seven minutes past midnight.
  assert.strictEqual(normalizeTime('7'), '07:00:00');
  assert.strictEqual(normalizeTime('07'), '07:00:00');
  assert.strictEqual(normalizeTime('23'), '23:00:00');
});

test('accepts period, hyphen and space as separators', () => {
  assert.strictEqual(normalizeTime('07.30'), '07:30:00');
  assert.strictEqual(normalizeTime('7.5'), '07:05:00');
  assert.strictEqual(normalizeTime('07-30'), '07:30:00');
  assert.strictEqual(normalizeTime('07 30'), '07:30:00');
  assert.strictEqual(normalizeTime('  07:30  '), '07:30:00');
  // A double-typed colon reads unambiguously as 07:30: no reason to reject an
  // obvious slip when the meaning is clear.
  assert.strictEqual(normalizeTime('07::30'), '07:30:00');
});

test('seconds are kept when present', () => {
  assert.strictEqual(normalizeTime('073045'), '07:30:45');
  assert.strictEqual(normalizeTime('73045'), '07:30:45');
  assert.strictEqual(normalizeTime('07:30:45'), '07:30:45');
});

test('rejects invalid times', () => {
  const bad = [
    '24:00', '12:60', 'sju', '', null, undefined,
    '2400', '0760', '9999', // valid form, impossible time of day
    '1234567', '07:30:45:12', 'kl 7', '7:3o',
  ];
  for (const value of bad) {
    assert.strictEqual(normalizeTime(value), null, `should have rejected ${JSON.stringify(value)}`);
  }
});

test('clamps volume into 0–100', () => {
  assert.strictEqual(clampVolume(-5), 0);
  assert.strictEqual(clampVolume(150), 100);
  assert.strictEqual(clampVolume('51'), 51);
  assert.strictEqual(clampVolume('tull'), 0);
});

test('argument names have no Desired prefix', () => {
  // This is the bug that gave UPnP 402 during the trials. The test exists so that
  // it cannot sneak back in.
  const [alarm] = parseAlarms(LIST_ALARMS_RESPONSE);
  const names = alarmToArgs(alarm).map(([name]) => name);
  assert.deepStrictEqual(names, ALARM_FIELDS);
  assert.ok(names.every((name) => !name.startsWith('Desired')));
});

test('CreateAlarm does not send ID', () => {
  const [alarm] = parseAlarms(LIST_ALARMS_RESPONSE);
  const names = alarmToArgs(alarm, CREATE_FIELDS).map(([name]) => name);
  assert.ok(!names.includes('ID'));
  assert.strictEqual(names.length, ALARM_FIELDS.length - 1);
});

test('serialises boolean fields as 1 and 0', () => {
  const [alarm] = parseAlarms(LIST_ALARMS_RESPONSE);
  const args = new Map(alarmToArgs({ ...alarm, enabled: true }));
  assert.strictEqual(args.get('Enabled'), '1');
  assert.strictEqual(args.get('IncludeLinkedZones'), '0');
});

test('validation rejects a missing room', () => {
  const [alarm] = parseAlarms(LIST_ALARMS_RESPONSE);
  // The messages in lib/ are English: the module has no access to homey.__(), and
  // English is mandatory in the App Store.
  assert.throws(() => validateAlarm({ ...alarm, roomUUID: '' }), /no room/i);
});

test('merge keeps fields that are not changed', () => {
  const [alarm] = parseAlarms(LIST_ALARMS_RESPONSE);
  const merged = mergeAlarm(alarm, { startTime: '6:15' });
  assert.strictEqual(merged.startTime, '06:15:00');
  // This is exactly the point of merge: UpdateAlarm overwrites everything, so the
  // sound source must survive a pure time change.
  assert.strictEqual(merged.programURI, alarm.programURI);
  assert.strictEqual(merged.volume, alarm.volume);
});

test('merge validates the result, not just the change', () => {
  const [alarm] = parseAlarms(LIST_ALARMS_RESPONSE);
  assert.throws(() => mergeAlarm(alarm, { recurrence: 'SOMETIMES' }), /recurrence/i);
});

test('normalisation rewrites the time, it does not just approve it', () => {
  // This is the bug that gave UPnP 402 on CreateAlarm: validateAlarm confirmed that
  // "09:15" COULD be normalised, but the value went on the wire untouched.
  const normalized = normalizeAlarm({
    startTime: '9:15',
    duration: '1:00',
    recurrence: 'daily',
    volume: 150,
    roomUUID: 'RINCON_TEST',
    programURI: BUZZER_URI,
  });
  assert.strictEqual(normalized.startTime, '09:15:00');
  assert.strictEqual(normalized.duration, '01:00:00');
  assert.strictEqual(normalized.recurrence, 'DAILY');
  assert.strictEqual(normalized.volume, 100);
});

test('normalisation leaves the original alone', () => {
  const original = {
    startTime: '9:15',
    duration: '1:00',
    recurrence: 'DAILY',
    volume: 20,
    roomUUID: 'RINCON_TEST',
    programURI: BUZZER_URI,
  };
  normalizeAlarm(original);
  assert.strictEqual(original.startTime, '9:15');
});

test('the arguments sent are always HH:MM:SS', () => {
  const args = new Map(alarmToArgs(normalizeAlarm({
    startTime: '7:05',
    duration: '2:00',
    recurrence: 'ONCE',
    volume: 20,
    roomUUID: 'RINCON_TEST',
    programURI: BUZZER_URI,
  })));
  assert.strictEqual(args.get('StartLocalTime'), '07:05:00');
  assert.strictEqual(args.get('Duration'), '02:00:00');
});

test('finds an existing alarm, whatever the volume and on/off', () => {
  // "Apply when saving" is always on, so without this lookup every volume
  // adjustment would become a new alarm instead of a change to the old one.
  const alarms = parseAlarms(LIST_ALARMS_RESPONSE);
  const buzzer = alarms.find((alarm) => alarm.id === '575');
  const match = findEquivalentAlarm(alarms, {
    startTime: '8:00',
    recurrence: 'daily',
    programURI: BUZZER_URI,
  }, () => true);
  assert.strictEqual(match.id, buzzer.id);
});

test('only the time separates alarms in the same room', () => {
  // Sonos does not allow two alarms at the same start time in the same room: trying
  // gives UPnP 801, whatever the days and sound. So neither recurrence nor source
  // counts: they are things you CHANGE on the alarm already there.
  const alarms = parseAlarms(LIST_ALARMS_RESPONSE);
  const base = { startTime: '08:00', recurrence: 'DAILY', programURI: BUZZER_URI };

  assert.strictEqual(findEquivalentAlarm(alarms, { ...base, recurrence: 'ONCE' }, () => true).id, '575');
  assert.strictEqual(findEquivalentAlarm(alarms, { ...base, programURI: 'x-other:1' }, () => true).id, '575');
  assert.strictEqual(findEquivalentAlarm(alarms, { ...base, startTime: '08:30' }, () => true), null);
});

test('an alarm in another room does not count as the same one', () => {
  const alarms = parseAlarms(LIST_ALARMS_RESPONSE);
  const match = findEquivalentAlarm(alarms, {
    startTime: '08:00',
    recurrence: 'DAILY',
    programURI: BUZZER_URI,
  }, () => false);
  assert.strictEqual(match, null);
});

test('an empty list gives an empty result instead of throwing', () => {
  assert.deepStrictEqual(parseAlarms('<CurrentAlarmList></CurrentAlarmList>'), []);
  assert.deepStrictEqual(parseAlarms(''), []);
});
