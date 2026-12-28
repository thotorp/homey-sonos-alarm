'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  alarmsForRoom, nextAlarm, nextOccurrence, describeRoom, formatTime,
  sortedByTime,
} = require('../lib/room-summary');

const BUZZER = 'x-rincon-buzzer:0';

function alarm(overrides) {
  return {
    id: '1', startTime: '07:00:00', recurrence: 'DAILY', enabled: true,
    roomUUID: 'RINCON_SAT', programURI: BUZZER, ...overrides,
  };
}

// Wednesday 2026-08-19, 09:00 local time.
const WEDNESDAY = new Date(2026, 7, 19, 9, 0, 0);

// nextOccurrence returns a WALL-CLOCK time: date and time of day sit in the UTC
// fields whatever zone the process runs in. The tests must therefore read it with
// the UTC getters: read with the local ones, you measure the process's zone
// instead of what the function actually answered, and the test gives different
// results on a developer machine and on Homey.
const dayOfMonth = (date) => date.getUTCDate();
const weekday = (date) => date.getUTCDay();

test('collects the alarms that belong to the room, also via a satellite', () => {
  const coordinatorOf = (uuid) => (uuid === 'RINCON_SAT' ? 'RINCON_COORD' : 'RINCON_OTHER');
  const alarms = [alarm({ id: '1' }), alarm({ id: '2', roomUUID: 'RINCON_ELSEWHERE' })];
  const mine = alarmsForRoom(alarms, coordinatorOf, 'RINCON_COORD');
  assert.deepStrictEqual(mine.map((a) => a.id), ['1']);
});

test('a daily alarm that has already rung today hits tomorrow', () => {
  const at = nextOccurrence(alarm({ startTime: '07:00:00' }), WEDNESDAY);
  assert.strictEqual(dayOfMonth(at), 20);
  assert.strictEqual(formatTime(at), '07:00');
});

test('a daily alarm later today hits today', () => {
  const at = nextOccurrence(alarm({ startTime: '22:00:00' }), WEDNESDAY);
  assert.strictEqual(dayOfMonth(at), 19);
});

test('a Friday alarm skips to Friday', () => {
  // Friday the 21st at 07:00 is next, not Saturday.
  const at = nextOccurrence(alarm({ recurrence: 'ON_5', startTime: '07:00:00' }), WEDNESDAY);
  assert.strictEqual(dayOfMonth(at), 21);
  assert.strictEqual(weekday(at), 5);
});

test('a weekend alarm from Wednesday hits Saturday', () => {
  const at = nextOccurrence(alarm({ recurrence: 'WEEKENDS' }), WEDNESDAY);
  assert.strictEqual(weekday(at), 6);
});

test('ONCE rings the next time the time of day passes', () => {
  const at = nextOccurrence(alarm({ recurrence: 'ONCE', startTime: '06:00:00' }), WEDNESDAY);
  assert.strictEqual(dayOfMonth(at), 20);
});

test('next alarm ignores disabled ones', () => {
  const alarms = [
    alarm({ id: 'av', startTime: '10:00:00', enabled: false }),
    alarm({ id: 'paa', startTime: '18:00:00', enabled: true }),
  ];
  assert.strictEqual(nextAlarm(alarms, WEDNESDAY).alarm.id, 'paa');
});

test('no enabled alarms gives null', () => {
  assert.strictEqual(nextAlarm([alarm({ enabled: false })], WEDNESDAY), null);
  assert.strictEqual(nextAlarm([], WEDNESDAY), null);
});

test('picks the earliest of several enabled ones', () => {
  const alarms = [
    alarm({ id: 'sen', startTime: '20:00:00' }),
    alarm({ id: 'tidlig', startTime: '11:00:00' }),
  ];
  assert.strictEqual(nextAlarm(alarms, WEDNESDAY).alarm.id, 'tidlig');
});

test('an invalid time gives null instead of throwing', () => {
  assert.strictEqual(nextOccurrence(alarm({ startTime: '' }), WEDNESDAY), null);
});

test('the summary shows the earliest and how many more there are', () => {
  // The tile on the room card shows about twenty characters. The whole list never
  // fitted, whatever the separator: it is in the device settings instead.
  const alarms = [
    alarm({ startTime: '10:00:00', recurrence: 'WEEKDAYS', enabled: false }),
    alarm({ startTime: '08:00:00', recurrence: 'DAILY', enabled: true }),
  ];
  assert.strictEqual(describeRoom(alarms, 'no'), '08:00 Daglig +1');
});

test('a single alarm gets no counter', () => {
  assert.strictEqual(describeRoom([alarm({ startTime: '09:15:00', recurrence: 'ONCE' })], 'no'),
    '09:15 Én gang');
});

test('the summary fits the tile however many alarms the room has', () => {
  // Five weekday alarms is the real case from the bedroom.
  const many = ['07:00', '07:30', '07:35', '07:45', '08:00']
    .map((time) => alarm({ startTime: `${time}:00`, recurrence: 'ON_12345' }));

  const label = describeRoom(many, 'no');
  assert.strictEqual(label, '07:00 Ukedager +4');
  assert.ok(label.length <= 20, `${label} is ${label.length} characters`);
});





test('sorting does not change the list passed in', () => {
  const alarms = [alarm({ id: 'b', startTime: '22:00:00' }), alarm({ id: 'a', startTime: '06:00:00' })];
  sortedByTime(alarms);
  assert.strictEqual(alarms[0].id, 'b');
});

test('an empty room says so clearly', () => {
  assert.strictEqual(describeRoom([], 'no'), 'Ingen alarmer');
  assert.strictEqual(describeRoom([], 'en'), 'No alarms');
});

// ---- time zone, midnight and daylight saving ----
//
// Sonos stores StartLocalTime as wall clock in the household's zone. Homey apps
// run with TZ=UTC, so without an explicit zone everything is computed in UTC. The
// tests below use fixed UTC instants and give the zone themselves, so that they
// answer the same on a developer machine and on Homey.

const OSLO = 'Europe/Oslo';

// 2026-08-16T22:30Z is Monday 00:30 in Oslo, but still Sunday 22:30 in UTC.
// This is exactly where the two ways of computing part company.
const PAST_MIDNIGHT = new Date('2026-08-16T22:30:00Z');

test('an alarm around midnight follows the household zone, not UTC', () => {
  const sundayAlarm = alarm({ startTime: '23:00:00', recurrence: 'ON_0' });

  // In Oslo it is Monday 00:30. Sunday's 23:00 rang an hour and a half ago, so the
  // next time is the following Sunday.
  const zoned = nextOccurrence(sundayAlarm, PAST_MIDNIGHT, OSLO);
  assert.strictEqual(dayOfMonth(zoned), 23);
  assert.strictEqual(weekday(zoned), 0);

  // Computed in UTC it is still Sunday 22:30, and then the same alarm seems to come
  // in half an hour instead of in a week.
  const naive = nextOccurrence(sundayAlarm, PAST_MIDNIGHT, 'UTC');
  assert.strictEqual(dayOfMonth(naive), 16);
});

test('the zone decides which alarm is shown as the next', () => {
  // This is the difference the user actually sees on the room card.
  const alarms = [
    alarm({ id: 'sondag', startTime: '23:00:00', recurrence: 'ON_0' }),
    alarm({ id: 'daglig', startTime: '08:00:00', recurrence: 'DAILY' }),
  ];

  const zoned = nextAlarm(alarms, PAST_MIDNIGHT, OSLO);
  assert.strictEqual(zoned.alarm.id, 'daglig');
  assert.strictEqual(formatTime(zoned.at), '08:00');

  const naive = nextAlarm(alarms, PAST_MIDNIGHT, 'UTC');
  assert.strictEqual(naive.alarm.id, 'sondag');
  assert.strictEqual(formatTime(naive.at), '23:00');
});

test('midnight counts as the next day, not as passed', () => {
  // Wednesday 23:30 in Oslo: 00:00 is half an hour away.
  const late = new Date('2026-08-19T21:30:00Z');
  const at = nextOccurrence(alarm({ startTime: '00:00:00' }), late, OSLO);

  assert.strictEqual(dayOfMonth(at), 20);
  assert.strictEqual(formatTime(at), '00:00');
});

test('23:59 the same evening counts as today', () => {
  const late = new Date('2026-08-19T21:30:00Z');
  const at = nextOccurrence(alarm({ startTime: '23:59:00' }), late, OSLO);

  assert.strictEqual(dayOfMonth(at), 19);
  assert.strictEqual(formatTime(at), '23:59');
});

test('Sunday evening rolls over to the Monday weekday alarm', () => {
  // Sunday 2026-08-16 at 20:00 in Oslo.
  const sundayEvening = new Date('2026-08-16T18:00:00Z');
  const at = nextOccurrence(
    alarm({ startTime: '06:30:00', recurrence: 'WEEKDAYS' }), sundayEvening, OSLO,
  );

  assert.strictEqual(dayOfMonth(at), 17);
  assert.strictEqual(weekday(at), 1);
  assert.strictEqual(formatTime(at), '06:30');
});

test('the change to daylight saving time does not move the alarm', () => {
  // Saturday 2026-03-28 at 22:00 in Oslo. During the night the clock jumps forward
  // from 02:00 to 03:00, but the wall clock shows 07:00 all the same.
  const before = new Date('2026-03-28T21:00:00Z');
  const at = nextOccurrence(alarm({ startTime: '07:00:00' }), before, OSLO);

  assert.strictEqual(dayOfMonth(at), 29);
  assert.strictEqual(formatTime(at), '07:00');
});

test('the change back to standard time does not move the alarm', () => {
  // Saturday 2026-10-24 at 22:00 in Oslo. During the night the clock is set back.
  const before = new Date('2026-10-24T20:00:00Z');
  const at = nextOccurrence(alarm({ startTime: '07:00:00' }), before, OSLO);

  assert.strictEqual(dayOfMonth(at), 25);
  assert.strictEqual(formatTime(at), '07:00');
});

test('two alarms at the same time give one of them, not none', () => {
  const alarms = [
    alarm({ id: 'a', startTime: '07:00:00' }),
    alarm({ id: 'b', startTime: '07:00:00' }),
  ];
  const best = nextAlarm(alarms, PAST_MIDNIGHT, OSLO);

  assert.ok(best);
  assert.ok(['a', 'b'].includes(best.alarm.id));
  assert.strictEqual(formatTime(best.at), '07:00');
});

test('disabled alarms do not count, however many there are', () => {
  const alarms = [
    alarm({ id: 'av-tidlig', startTime: '05:00:00', enabled: false }),
    alarm({ id: 'av-sen', startTime: '06:00:00', enabled: false }),
    alarm({ id: 'paa', startTime: '09:30:00', enabled: true }),
  ];

  assert.strictEqual(nextAlarm(alarms, PAST_MIDNIGHT, OSLO).alarm.id, 'paa');
});

test('a room without alarms has no next one', () => {
  assert.strictEqual(nextAlarm([], PAST_MIDNIGHT, OSLO), null);
});

test('an unknown time zone falls back instead of throwing', () => {
  // Intl throws on a zone name it does not know. If that happens we should lose the
  // time zone, not the whole alarm overview for the room.
  const daily = alarm({ startTime: '07:00:00' });

  assert.doesNotThrow(() => nextOccurrence(daily, PAST_MIDNIGHT, 'Bogus/Zone'));
  assert.strictEqual(formatTime(nextOccurrence(daily, PAST_MIDNIGHT, 'Bogus/Zone')), '07:00');
  assert.doesNotThrow(() => nextAlarm([daily], PAST_MIDNIGHT, 'Bogus/Zone'));
});

test('the summary leads with the one that actually rings next', () => {
  // Earliest ON THE CLOCK is the wrong rule. A one-off alarm at 06:00 would top the
  // tile and hide the whole weekly schedule behind "+4", even after it has rung and
  // Sonos has turned it off.
  const set = [
    alarm({ id: 'engangs', startTime: '06:00:00', recurrence: 'ONCE' }),
    alarm({ id: 'man1', startTime: '07:00:00', recurrence: 'ON_12345' }),
    alarm({ id: 'man2', startTime: '07:30:00', recurrence: 'ON_12345' }),
  ];

  // At 05:00 in Oslo the one-off alarm really is the next one.
  const tidlig = nextAlarm(set, new Date('2026-08-19T03:00:00Z'), OSLO);
  assert.strictEqual(describeRoom(set, 'no', tidlig.alarm), '06:00 Én gang +2');

  // At 07:00 it has rung, and the weekday alarm should lead.
  const senere = nextAlarm(set, new Date('2026-08-19T05:00:00Z'), OSLO);
  assert.strictEqual(describeRoom(set, 'no', senere.alarm), '07:30 Ukedager +2');
});

test('with no active alarm the summary falls back to the earliest', () => {
  const av = [
    alarm({ id: 'a', startTime: '08:00:00', recurrence: 'DAILY', enabled: false }),
    alarm({ id: 'b', startTime: '07:00:00', recurrence: 'ON_12345', enabled: false }),
  ];
  assert.strictEqual(nextAlarm(av, PAST_MIDNIGHT, OSLO), null);
  assert.strictEqual(describeRoom(av, 'no', null), '07:00 Ukedager +1');
});
