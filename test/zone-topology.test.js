'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  parseZoneGroups, listRooms, roomName, coordinatorFor, coordinatorHosts, hostFromLocation,
  roomOwners, ownerOf, knowsRoom,
} = require('../lib/zone-topology');
const { ZONE_GROUP_STATE } = require('./fixtures');

// Two rooms grouped together in the Sonos app: Bad is coordinator for both.
// Stue also has a satellite, the way a stereo pair or a surround setup looks in
// the topology.
const GROUPED = '<ZoneGroupState><ZoneGroups>'
  + '<ZoneGroup Coordinator="RINCON_BAD" ID="RINCON_BAD:1">'
  + '<ZoneGroupMember UUID="RINCON_BAD" ZoneName="Bad"'
  + ' Location="http://192.168.1.20:1400/xml/device_description.xml"/>'
  + '<ZoneGroupMember UUID="RINCON_STUE" ZoneName="Stue"'
  + ' Location="http://192.168.1.21:1400/xml/device_description.xml">'
  + '<Satellite UUID="RINCON_STUE_SAT" ZoneName="Stue"'
  + ' Location="http://192.168.1.22:1400/xml/device_description.xml"/>'
  + '</ZoneGroupMember>'
  + '</ZoneGroup></ZoneGroups></ZoneGroupState>';

test('parses all the zone groups', () => {
  assert.strictEqual(parseZoneGroups(ZONE_GROUP_STATE).length, 3);
});

test('does not lose groups where the member is a container with satellites', () => {
  // This is the bug the smoke test against real speakers revealed: only 2 of 5
  // rooms came through, because every home theatre setup has a ZoneGroupMember
  // that does not close itself.
  const rooms = listRooms(ZONE_GROUP_STATE).map((room) => room.name);
  assert.deepStrictEqual(rooms, ['Bad', 'Soverom', 'Stue']);
});

test('reads the satellites as members of the group', () => {
  const soverom = parseZoneGroups(ZONE_GROUP_STATE)
    .find((group) => group.coordinator === 'RINCON_48A6B8BB557B01400');
  assert.strictEqual(soverom.members.length, 4);
  assert.strictEqual(soverom.members.filter((member) => member.satellite).length, 3);
});

test('satellites are always invisible', () => {
  const soverom = parseZoneGroups(ZONE_GROUP_STATE)
    .find((group) => group.coordinator === 'RINCON_48A6B8BB557B01400');
  assert.ok(soverom.members.filter((m) => m.satellite).every((m) => m.invisible));
});

test('a stereo pair has two members, one invisible', () => {
  const bad = parseZoneGroups(ZONE_GROUP_STATE)
    .find((group) => group.coordinator === 'RINCON_7828CAF57DC601400');
  assert.strictEqual(bad.members.length, 2);
  assert.strictEqual(bad.members.filter((member) => member.invisible).length, 1);
});

test('the room list has one room per group, not one per speaker', () => {
  const rooms = listRooms(ZONE_GROUP_STATE);
  assert.strictEqual(rooms.length, 3);
  assert.ok(rooms.every((room) => room.uuid && room.name));
});

test('looks up the room name for a satellite the alarm points to', () => {
  // Alarms 485 and 575 both point to this UUID, which is a surround speaker and
  // not a group member. Without satellite support the name came out empty.
  assert.strictEqual(roomName(ZONE_GROUP_STATE, 'RINCON_7828CA8108D001400'), 'Soverom');
});

test('looks up the room name for the invisible half of a stereo pair', () => {
  assert.strictEqual(roomName(ZONE_GROUP_STATE, 'RINCON_7828CAF6B25001400'), 'Bad');
});

test('finds the coordinator a satellite belongs to', () => {
  assert.strictEqual(
    coordinatorFor(ZONE_GROUP_STATE, 'RINCON_7828CA8108D001400'),
    'RINCON_48A6B8BB557B01400',
  );
});

test('picks the IP out of Location', () => {
  assert.strictEqual(
    hostFromLocation('http://192.168.10.87:1400/xml/device_description.xml'),
    '192.168.10.87',
  );
  assert.strictEqual(hostFromLocation(''), '');
  assert.strictEqual(hostFromLocation(undefined), '');
});

test('lists the addresses of the coordinators, not of the satellites', () => {
  // The sub in the bedroom replies to SSDP, but is a satellite and
  // must not be the app's entry point.
  const hosts = coordinatorHosts(ZONE_GROUP_STATE);
  assert.ok(hosts.includes('192.168.10.87'));
  assert.ok(!hosts.includes('192.168.10.124'));
});

test('an unknown UUID gives an empty string, not an error', () => {
  assert.strictEqual(roomName(ZONE_GROUP_STATE, 'RINCON_TULL'), '');
  assert.strictEqual(coordinatorFor(ZONE_GROUP_STATE, 'RINCON_TULL'), '');
});

// ---- ownership: which speaker an alarm belongs to ----
//
// This is deliberately separate from the coordinator. Group two rooms in the
// Sonos app and they get one shared coordinator, and ownership based on it let one
// room take over the other's alarms.

test('a satellite belongs to the speaker it sits inside', () => {
  assert.strictEqual(ownerOf(GROUPED, 'RINCON_STUE_SAT'), 'RINCON_STUE');
  assert.strictEqual(ownerOf(GROUPED, 'RINCON_STUE'), 'RINCON_STUE');
  assert.strictEqual(ownerOf(GROUPED, 'RINCON_BAD'), 'RINCON_BAD');
});

test('grouping does not move ownership of the alarms', () => {
  // The coordinator for both is Bad, but Stue still owns its own alarms.
  assert.strictEqual(coordinatorFor(GROUPED, 'RINCON_STUE'), 'RINCON_BAD');
  assert.notStrictEqual(ownerOf(GROUPED, 'RINCON_STUE'), 'RINCON_BAD');
});

test('an unknown UUID gives an empty string, not a random room', () => {
  assert.strictEqual(ownerOf(GROUPED, 'RINCON_FINNES_IKKE'), '');
  assert.strictEqual(ownerOf('', 'RINCON_BAD'), '');
});

test('knowsRoom separates "missing from the reply" from "no alarms"', () => {
  assert.strictEqual(knowsRoom(GROUPED, 'RINCON_STUE'), true);
  assert.strictEqual(knowsRoom(GROUPED, 'RINCON_STUE_SAT'), true);
  assert.strictEqual(knowsRoom(GROUPED, 'RINCON_FINNES_IKKE'), false);
  assert.strictEqual(knowsRoom('', 'RINCON_BAD'), false);
});

test('ownership covers the whole real system', () => {
  // Same XML as the rest of the tests: all members and satellites should have an owner.
  const owners = roomOwners(ZONE_GROUP_STATE);
  assert.ok(owners.size >= parseZoneGroups(ZONE_GROUP_STATE).length);
  for (const [uuid, owner] of owners) {
    assert.ok(owner, `${uuid} has no owner`);
  }
});
