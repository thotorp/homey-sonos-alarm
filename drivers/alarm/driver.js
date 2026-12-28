'use strict';

const Homey = require('homey');
const { discoverSpeakers } = require('../../lib/discovery');
const { describeAlarm } = require('../../lib/alarm-name');
const { describeSource } = require('../../lib/favorites');
const { roomName } = require('../../lib/zone-topology');
const { SETTING_HOST, isValidHost } = require('../../lib/speaker-config');

class AlarmDriver extends Homey.Driver {
  async onPair(session) {
    // The address the app already uses, without triggering a new search. Saves six
    // seconds every time pairing is opened with a speaker that is already known.
    session.setHandler('currentSpeaker', () => ({ host: this.homey.app.currentHost() }));

    session.setHandler('discover', async () => {
      const hosts = await discoverSpeakers({
        durationMs: 6000,
        log: (...args) => this.log('[ssdp]', ...args),
      });
      return { hosts };
    });

    session.setHandler('saveHost', async ({ host }) => {
      if (!isValidHost(host)) throw new Error(this.homey.__('error.badAddress'));

      // The address is tried BEFORE it is saved. Saved first, a dead IP stayed in the
      // settings even though the test failed, and a saved address overrides discovery,
      // so the app could never find the speaker again on its own.
      const result = await this.homey.app.testSpeaker(host);
      await this.homey.settings.set(SETTING_HOST, String(host).trim());
      return result;
    });

    // Logged at both ends: a handler call that hangs shows up in the view as
    // "Loading …" forever, without a single line anywhere.
    session.setHandler('getSources', async () => {
      const sources = await this.homey.app.listSources();
      // Only what the view needs: the metadata blobs are big and have no business in a
      // dropdown.
      const language = this.homey.i18n.getLanguage();
      return sources.map((source) => ({
        id: source.id,
        title: source.title,
        // Ready-translated label: the view should not have to know the category keys or
        // which language applies.
        label: describeSource(source, language),
        radio: source.radio,
      }));
    });

    session.setHandler('getRooms', async () => {
      this.log('getRooms: fetching rooms …');
      try {
        const rooms = await this.homey.app.listRooms();
        this.log(`getRooms: ${rooms.length} rooms`);
        return rooms;
      } catch (error) {
        this.error('getRooms failed', error);
        // Rethrown as plain text: an error that is not serialised gets lost on the way to
        // the view, and then the call hangs instead of failing.
        throw new Error(error.message || this.homey.__('error.roomsFailed'));
      }
    });

    // Creates the alarm in Sonos and returns the device description, so that the view
    // can call Homey.createDevice and finish in one operation.
    session.setHandler('createAlarm', async (input) => {
      // Logged on entry: without this, "pressed the button, nothing happened" cannot be
      // told apart from "the call never arrived".
      this.log('createAlarm from pairing:', JSON.stringify(input));
      const created = await this.homey.app.createAlarm(input);
      const client = await this.homey.app.getClient();
      // Same lookup as in the list, so a newly made alarm gets the same name as one
      // added later.
      const room = roomName(await client.zoneGroupState(), created.roomUUID);
      return {
        name: this._describe(created, room),
        data: { id: created.id },
        store: { roomUUID: created.roomUUID },
      };
    });

    // MUST be registered explicitly. If you reach the list_devices template from a
    // view of your own, it does not call onPairListDevices itself: it just shows an
    // empty list, with no error anywhere.
    session.setHandler('list_devices', () => this.onPairListDevices());
  }

  async onPairListDevices() {
    const client = await this.homey.app.getClient();
    // The whole topology, not just the coordinators: alarms often point to a
    // satellite, and then the UUID is not in the room list.
    const [alarms, topology] = await Promise.all([
      client.listAlarms(),
      client.zoneGroupState(),
    ]);

    const known = new Set(this.getDevices().map((device) => String(device.getData().id)));
    const fresh = alarms.filter((alarm) => !known.has(alarm.id));

    this.log(`Found ${alarms.length} alarm(s), ${fresh.length} not added before`);

    return fresh.map((alarm) => ({
      name: this._describe(alarm, roomName(topology, alarm.roomUUID)),
      data: {
        // The alarm ID is stable within the household and is the only thing Sonos gives
        // us as identity. If the alarm is deleted in the Sonos app, the Homey device
        // becomes unavailable instead of pointing to some other alarm.
        id: alarm.id,
      },
      store: {
        roomUUID: alarm.roomUUID,
      },
    }));
  }

  _describe(alarm, room) {
    return describeAlarm(alarm, room, this.homey.i18n.getLanguage());
  }
}

module.exports = AlarmDriver;
