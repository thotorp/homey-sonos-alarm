'use strict';

const { translate } = require('./i18n');

const { recurrenceToDays, describeRecurrence } = require('./recurrence');

// The room overview is deliberately read-only apart from on/off for the whole
// room. The alternative, numbered alarm slots with a switch each, would give
// Flows that point to the wrong alarm as soon as an alarm is deleted in Sonos and
// the others move up. The precision lives in one-device-per-alarm; this is the
// overview.

// The alarms that belong to the room. An alarm can point to a satellite, so
// membership is decided by which group the UUID is in, not by equality.
function alarmsForRoom(alarms, coordinatorOf, coordinatorUUID) {
  return (alarms || []).filter((alarm) => coordinatorOf(alarm.roomUUID) === coordinatorUUID);
}

// Sonos stores StartLocalTime as WALL CLOCK in the speaker's zone: "07:00" is
// 07:00 as the clock on the wall shows it, not a point on the timeline.
//
// Homey apps run with process.env.TZ set to UTC in SDK v3, so getHours(),
// setHours() and getDay() compute in UTC. Without an explicit zone the
// calculation is off by the whole time zone difference. The error is invisible in
// the time shown (it propagates as much in as out), but it moves the boundary for
// "has it already rung today", and around midnight the alarm then lands on the
// wrong weekday.
//
// We therefore compute in one frame: the wall clock is put into a Date as if it
// were UTC, and everything from there uses the UTC getters. formatTime() reads
// the same frame.
function wallClock(now, timeZone) {
  try {
    return wallClockIn(now, timeZone);
  } catch (error) {
    // Intl throws on a zone name it does not know. One unusable zone must not take
    // down the whole update of the room: the user would then lose the alarm overview,
    // not just the time zone.
    return timeZone ? wallClockIn(now, null) : new Date(now.getTime());
  }
}

function wallClockIn(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    // Without timeZone, Intl resolves to the process's own zone, which is exactly the
    // previous behaviour. Nothing changes for callers that give no zone.
    ...(timeZone ? { timeZone } : {}),
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(now).reduce((acc, part) => {
    if (part.type !== 'literal') acc[part.type] = part.value;
    return acc;
  }, {});

  return new Date(Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    // Some ICU versions give "24" for midnight with hour12: false.
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  ));
}

// The next time one of the alarms actually rings. Only enabled alarms count: a
// disabled alarm shown as "next" would be directly misleading.
function nextAlarm(alarms, now, timeZone = null) {
  const enabled = (alarms || []).filter((alarm) => alarm.enabled);
  let best = null;

  for (const alarm of enabled) {
    const at = nextOccurrence(alarm, now, timeZone);
    if (at && (!best || at < best.at)) best = { alarm, at };
  }

  return best;
}

// Returns a wall-clock time: the fields are read with the UTC getters, and
// formatTime() does exactly that.
function nextOccurrence(alarm, now, timeZone = null) {
  const parts = /^(\d{2}):(\d{2})/.exec(alarm.startTime || '');
  if (!parts) return null;

  const hours = Number(parts[1]);
  const minutes = Number(parts[2]);
  const days = recurrenceToDays(alarm.recurrence);
  // ONCE gives an empty day list: it rings the next time the time of day passes,
  // whatever the weekday.
  const once = days.length === 0;

  const base = wallClock(now, timeZone);

  // Eight days ahead covers any weekly recurrence, also when today's time has
  // already passed.
  for (let offset = 0; offset <= 8; offset += 1) {
    const candidate = new Date(base.getTime());
    candidate.setUTCDate(candidate.getUTCDate() + offset);
    candidate.setUTCHours(hours, minutes, 0, 0);

    if (candidate <= base) continue;
    if (once || days.includes(candidate.getUTCDay())) return candidate;
  }

  return null;
}

// The summary for the room card. The tile shows about twenty characters, so it
// cannot hold the whole list: with several alarms the text was cut off after the
// first one however they were separated. It therefore shows one alarm with its
// recurrence, and how many more there are. The whole list is in the device settings.
// `lead` is the alarm to put first: the one that actually rings next. Without it
// the earliest ON THE CLOCK would top the list, and an early one-off alarm
// would overshadow the whole weekly schedule behind it, even after Sonos has
// turned it off. If no alarm is active, we fall back to the earliest.
function describeRoom(alarms, language = 'en', lead = null) {
  const list = sortedByTime(alarms);
  if (list.length === 0) return translate(language, 'summary.noAlarms');

  const first = list.find((alarm) => lead && alarm.id === lead.id) || list[0];
  const time = String(first.startTime || '').slice(0, 5);
  const when = describeRecurrence(first.recurrence, language);
  // No on/off marker here. It would only describe the first alarm while "+4" could
  // be anything, and the room's own switch already says whether something is on.
  // Two characters saved, and the ambiguity gone.
  const more = list.length > 1 ? ` +${list.length - 1}` : '';

  return `${time} ${when}${more}`;
}

// The alarms in the room in a fixed, predictable order. Sorting by time is the
// only stable choice: Sonos returns them in arbitrary order, and the ID order
// changes as alarms are deleted and created.
function sortedByTime(alarms) {
  return (alarms || []).slice()
    .sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
}

// Reads the same frame nextOccurrence builds: the wall clock is in the UTC
// fields. With the local getters the time would be shifted by the process's own
// zone and show the wrong time on the device.
function formatTime(date) {
  if (!date) return '';
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

module.exports = {
  alarmsForRoom,
  nextAlarm,
  nextOccurrence,
  describeRoom,
  formatTime,
  sortedByTime,
};
