'use strict';

const { extractElement, decodeEntities, parseAttributes } = require('./soap');

// An alarm's RoomUUID must point to the zone's coordinator. The room name in
// /xml/device_description.xml will not do: bonded pairs and surround speakers
// share a name, and only one of them is coordinator.
//
// Two pitfalls, both confirmed against real XML from a system with soundbar,
// surround and sub:
//
//   1. <ZoneGroupMember> is self-closing when the speaker stands alone, but a
//      container with <Satellite> children when it has surround or a sub attached.
//      Match only the self-closing form and every single group with a home theatre
//      setup disappears.
//   2. The satellites have their own UUIDs, and an alarm can well point to one of
//      them. So they must be part of the lookup, not just the group members.

// Catches the opening tag of both element types, whether or not it closes itself.
const MEMBER_PATTERN = /<(ZoneGroupMember|Satellite)\b([^>]*?)\/?>/g;

function parseZoneGroups(xml) {
  const state = extractElement(xml, 'ZoneGroupState');
  const inner = state ? decodeEntities(state) : (xml || '');

  const groups = [];
  const groupPattern = /<ZoneGroup\b([^>]*?)>([\s\S]*?)<\/ZoneGroup>/g;
  let match = groupPattern.exec(inner);

  while (match) {
    const attributes = parseAttributes(match[1]);
    groups.push({
      coordinator: attributes.Coordinator || '',
      id: attributes.ID || '',
      members: parseMembers(match[2]),
    });
    match = groupPattern.exec(inner);
  }

  return groups;
}

function parseMembers(content) {
  const members = [];
  MEMBER_PATTERN.lastIndex = 0;
  let match = MEMBER_PATTERN.exec(content);

  while (match) {
    const [, tag, rawAttributes] = match;
    const fields = parseAttributes(rawAttributes);
    if (fields.UUID) {
      members.push({
        uuid: fields.UUID,
        name: fields.ZoneName || '',
        // Location is a full URL to the device description. The IP from it saves us a
        // lookup of our own when we want to talk to a specific speaker.
        host: hostFromLocation(fields.Location),
        satellite: tag === 'Satellite',
        // Bonded units (sub, surround, the other half of a stereo pair) are invisible and
        // must never be offered as a room for a new alarm. Satellites are so by
        // definition, whatever the attribute says.
        invisible: fields.Invisible === '1' || tag === 'Satellite',
      });
    }
    match = MEMBER_PATTERN.exec(content);
  }

  return members;
}

function hostFromLocation(location) {
  const match = /^https?:\/\/([\d.]+):\d+\//.exec(String(location || ''));
  return match ? match[1] : '';
}

// The addresses of the visible coordinators. The app uses the lowest one as the
// entry point: a bonded sub or surround speaker does answer just as well, but is
// a worse choice to tie to than a standalone speaker.
function coordinatorHosts(xml) {
  return parseZoneGroups(xml)
    .map((group) => group.members.find((member) => member.uuid === group.coordinator))
    .filter((member) => member && member.host)
    .map((member) => member.host);
}

// One selectable room per group, named after the coordinator.
function listRooms(xml) {
  return parseZoneGroups(xml)
    .map((group) => {
      const coordinator = group.members.find((member) => member.uuid === group.coordinator);
      if (!coordinator) return null;
      return { uuid: coordinator.uuid, name: coordinator.name };
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Alarms often point to a satellite or an invisible member; that is what happens
// when a room is bonded into a home theatre setup after the alarm was made. The
// name must therefore be looked up on the member, not on the coordinator.
function roomName(xml, uuid) {
  for (const group of parseZoneGroups(xml)) {
    const member = group.members.find((candidate) => candidate.uuid === uuid);
    if (member) return member.name;
  }
  return '';
}

// Which visible speaker a UUID belongs to. A satellite (surround speaker, sub, or
// the other half of a stereo pair) belongs to the member it sits inside. A normal
// member belongs to itself.
//
// This is deliberately NOT the coordinator. Group two rooms in the Sonos app and
// they get one shared coordinator, and ownership based on it lets one room take
// over the other's alarms: "delete the alarms in this room" then takes the
// neighbour's too, while the neighbour's own device reports zero alarms. Sonos
// does not rewrite the alarm's RoomUUID when you group, so ownership should follow
// the speaker and not the group.
const MEMBER_BLOCK = /<ZoneGroupMember\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ZoneGroupMember>)/g;
const SATELLITE_TAG = /<Satellite\b([^>]*?)\/?>/g;

function roomOwners(xml) {
  const state = extractElement(xml, 'ZoneGroupState');
  const inner = state ? decodeEntities(state) : (xml || '');

  const owners = new Map();
  MEMBER_BLOCK.lastIndex = 0;
  let match = MEMBER_BLOCK.exec(inner);

  while (match) {
    const parent = parseAttributes(match[1]).UUID;
    if (parent) {
      owners.set(parent, parent);

      SATELLITE_TAG.lastIndex = 0;
      let satellite = SATELLITE_TAG.exec(match[2] || '');
      while (satellite) {
        const uuid = parseAttributes(satellite[1]).UUID;
        if (uuid) owners.set(uuid, parent);
        satellite = SATELLITE_TAG.exec(match[2] || '');
      }
    }
    match = MEMBER_BLOCK.exec(inner);
  }

  return owners;
}

// Empty string when the UUID is not in the topology at all. The caller should read
// that as "do not know", not as "belongs to another room".
function ownerOf(xml, uuid) {
  return roomOwners(xml).get(uuid) || '';
}

// Whether the topology knows this speaker at all. A room that is temporarily
// missing (during a restart, or in a half-finished reply) must not be read as a
// room without alarms.
function knowsRoom(xml, uuid) {
  return roomOwners(xml).has(uuid);
}

// The alarm is played by the coordinator of the group the UUID belongs to. Needed
// when making a new alarm: point it at a satellite and it is never heard.
function coordinatorFor(xml, uuid) {
  for (const group of parseZoneGroups(xml)) {
    if (group.members.some((member) => member.uuid === uuid)) return group.coordinator;
  }
  return '';
}

module.exports = {
  parseZoneGroups,
  parseMembers,
  listRooms,
  roomName,
  roomOwners,
  ownerOf,
  knowsRoom,
  coordinatorFor,
  coordinatorHosts,
  hostFromLocation,
};
