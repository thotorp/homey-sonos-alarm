'use strict';

const { translate } = require('./i18n');

const { describeRecurrence } = require('./recurrence');
const { BUZZER_URI } = require('./alarm-clock');

// The name is all the user has to tell alarms apart in the pairing list, so the
// room must come first: "Soverom 08:30" reads faster than "Alarm 08:30" when half
// of the lines start the same way.
//
// The room MUST always be included. Looked up against the coordinators alone it
// is empty for alarms that point to a satellite (the usual case when the room has
// surround or a sub), and then two alarms in different rooms look identical.

function describeAlarm(alarm, room, language = 'en') {
  const time = (alarm.startTime || '').slice(0, 5);
  const when = describeRecurrence(alarm.recurrence, language);
  const music = alarm.programURI && alarm.programURI !== BUZZER_URI;

  const detail = [when, music ? musicLabel(language) : null]
    .filter(Boolean)
    .join(', ');

  const head = [room, time].filter(Boolean).join(' ');
  const name = detail ? `${head} (${detail})` : head;

  // With neither room nor time we are left with an empty name, and Homey would show
  // a nameless device. The ID is ugly, but at least it is unambiguous.
  return name.trim() || `${fallbackLabel(language)} ${alarm.id}`;
}

function musicLabel(language) {
  return translate(language, 'alarm.music');
}

function fallbackLabel(language) {
  return translate(language, 'alarm.fallback');
}

module.exports = { describeAlarm };
