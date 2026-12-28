'use strict';

const {
  extractElement, parseAttributes, decodeEntities,
} = require('./soap');
const { isValidRecurrence } = require('./recurrence');

// The order is taken from the SCPD on the speaker (/xml/AlarmClock1.xml). Note
// that the arguments do NOT have a "Desired" prefix, unlike e.g.
// RenderingControl's SetVolume. Wrong names give UPnP error 402.
const ALARM_FIELDS = [
  'ID',
  'StartLocalTime',
  'Duration',
  'Recurrence',
  'Enabled',
  'RoomUUID',
  'ProgramURI',
  'ProgramMetaData',
  'PlayMode',
  'Volume',
  'IncludeLinkedZones',
];

// CreateAlarm takes the same fields, but without ID, which Sonos assigns.
const CREATE_FIELDS = ALARM_FIELDS.filter((field) => field !== 'ID');

// The built-in buzzer sound. ProgramMetaData must be empty for this one, which is
// why alarms can be made from scratch without an account-bound DIDL blob.
const BUZZER_URI = 'x-rincon-buzzer:0';

// <Alarm> is self-closing for alarms made over UPnP, but a CONTAINER with a
// <Content> child for alarms made in the Sonos app on newer firmware:
//
//   <Alarm ID="2589" ... IncludeLinkedZones="0"/>
//   <Alarm ID="2587" ... IncludeLinkedZones="0">
//       <Content type="other" serviceId="buzzer" objectId="0"/>
//   </Alarm>
//
// An expression that only matches the self-closing form drops alarms silently,
// and it is precisely the user's own alarms that disappear. Same trap as
// ZoneGroupMember in zone-topology.js; both forms have to be handled.
const ALARM_PATTERN = /<Alarm\b([^>]*?)\/?>/g;

function parseAlarms(xml) {
  const list = extractElement(xml, 'CurrentAlarmList');
  // The list is escaped XML inside CurrentAlarmList.
  const inner = list ? decodeEntities(list) : (xml || '');

  const alarms = [];
  ALARM_PATTERN.lastIndex = 0;
  let match = ALARM_PATTERN.exec(inner);
  while (match) {
    const attributes = parseAttributes(match[1]);
    // The opening tag matches once in either form, but without an ID it is not an
    // alarm we can do anything with.
    if (attributes.ID) alarms.push(toAlarm(attributes));
    match = ALARM_PATTERN.exec(inner);
  }
  return alarms;
}

function toAlarm(attributes) {
  return {
    id: String(attributes.ID || ''),
    // The attribute is called StartTime on the way out, but StartLocalTime on the way
    // in. Sonos is not symmetric here, and it is easy to think the field is lost.
    startTime: normalizeTime(attributes.StartTime || attributes.StartLocalTime),
    duration: attributes.Duration || '02:00:00',
    recurrence: (attributes.Recurrence || 'ONCE').toUpperCase(),
    enabled: attributes.Enabled === '1',
    roomUUID: attributes.RoomUUID || '',
    programURI: attributes.ProgramURI || BUZZER_URI,
    programMetaData: attributes.ProgramMetaData || '',
    playMode: attributes.PlayMode || 'NORMAL',
    volume: clampVolume(attributes.Volume),
    includeLinkedZones: attributes.IncludeLinkedZones === '1',
  };
}

// Always returns HH:MM:SS, the only thing Sonos accepts, but is lenient about
// what it takes in. The field is filled in by hand, and it is unreasonable to
// demand a colon from someone who just wants to type "0700".
//
// Accepts:
//   7  07            → 07:00:00
//   730  0730        → 07:30:00
//   073045           → 07:30:45
//   7:30  07.30      → 07:30:00
//   07:30:45         → 07:30:45
//
// Still rejects real nonsense: letters, 2400, 0760, empty fields.
function normalizeTime(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;

  let parts;
  if (/[:.\-\s]/.test(text)) {
    // The separator can be any of colon, period, hyphen or space: Norwegian
    // keyboards tend to give a period.
    parts = text.split(/[:.\-\s]+/).filter((part) => part !== '');
    if (parts.length < 2 || parts.length > 3) return null;
    if (!parts.every((part) => /^\d{1,2}$/.test(part))) return null;
  } else {
    if (!/^\d+$/.test(text)) return null;
    // Digits without a separator are read from the back: the last two are minutes,
    // the rest are hours. "730" becomes 7:30, not 73:0.
    switch (text.length) {
      case 1:
      case 2: parts = [text, '0']; break;
      case 3: parts = [text.slice(0, 1), text.slice(1)]; break;
      case 4: parts = [text.slice(0, 2), text.slice(2)]; break;
      case 5: parts = [text.slice(0, 1), text.slice(1, 3), text.slice(3)]; break;
      case 6: parts = [text.slice(0, 2), text.slice(2, 4), text.slice(4)]; break;
      default: return null;
    }
  }

  const hours = Number(parts[0]);
  const minutes = Number(parts[1]);
  const seconds = Number(parts[2] || 0);
  if (![hours, minutes, seconds].every(Number.isInteger)) return null;
  if (hours > 23 || minutes > 59 || seconds > 59) return null;

  return [hours, minutes, seconds]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function clampVolume(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return 0;
  return Math.min(100, Math.max(0, number));
}

function alarmToArgs(alarm, fields = ALARM_FIELDS) {
  const values = {
    ID: alarm.id,
    StartLocalTime: alarm.startTime,
    Duration: alarm.duration,
    Recurrence: alarm.recurrence,
    Enabled: alarm.enabled ? '1' : '0',
    RoomUUID: alarm.roomUUID,
    ProgramURI: alarm.programURI,
    ProgramMetaData: alarm.programMetaData,
    PlayMode: alarm.playMode,
    Volume: String(clampVolume(alarm.volume)),
    IncludeLinkedZones: alarm.includeLinkedZones ? '1' : '0',
  };
  return fields.map((field) => [field, values[field]]);
}

// Validation alone is not enough: it only confirms that the values CAN be
// normalised. Pass "09:15" on untouched and Sonos rejects it with 402, since the
// field must be HH:MM:SS. All write paths must therefore go through this first.
function normalizeAlarm(alarm) {
  validateAlarm(alarm);
  return {
    ...alarm,
    startTime: normalizeTime(alarm.startTime),
    duration: normalizeTime(alarm.duration),
    recurrence: String(alarm.recurrence).toUpperCase(),
    volume: clampVolume(alarm.volume),
  };
}

// Thrown before the network call. Sonos only answers "402" no matter what is
// wrong, so a precise error message has to be made here.
function validateAlarm(alarm) {
  if (!normalizeTime(alarm.startTime)) {
    throw new Error(`Invalid start time: ${alarm.startTime}`);
  }
  if (!normalizeTime(alarm.duration)) {
    throw new Error(`Invalid duration: ${alarm.duration}`);
  }
  if (!isValidRecurrence(alarm.recurrence)) {
    throw new Error(`Invalid recurrence: ${alarm.recurrence}`);
  }
  if (!alarm.roomUUID) {
    throw new Error('The alarm has no room (RoomUUID)');
  }
  if (!alarm.programURI) {
    throw new Error('The alarm has no sound (ProgramURI)');
  }
  return true;
}

// A change must never send partial fields: UpdateAlarm overwrites ALL fields, so
// an omitted field is reset instead of kept.
function mergeAlarm(existing, changes) {
  return normalizeAlarm({ ...existing, ...changes });
}

// "The same alarm" is the START TIME in the same room, nothing more.
//
// This is Sonos' own rule, not a choice: a room cannot have two alarms at the
// same time of day. Trying gives UPnP 801, even if days or sound source differ.
// If days and source were part of the comparison, a change to them would look
// like a new alarm, and creation would fail with 801 instead of updating the
// existing one.
function findEquivalentAlarm(alarms, candidate, belongsToRoom) {
  const time = normalizeTime(candidate.startTime);

  return (alarms || []).find((alarm) => alarm.startTime === time
    && belongsToRoom(alarm)) || null;
}

module.exports = {
  ALARM_FIELDS,
  CREATE_FIELDS,
  BUZZER_URI,
  parseAlarms,
  normalizeTime,
  clampVolume,
  alarmToArgs,
  validateAlarm,
  normalizeAlarm,
  mergeAlarm,
  findEquivalentAlarm,
};
