'use strict';

const Homey = require('homey');
const { describeSource } = require('../../lib/favorites');
const { normalizeTime } = require('../../lib/alarm-clock');
const { describeRecurrence } = require('../../lib/recurrence');
const { sortedByTime } = require('../../lib/room-summary');

class RoomDriver extends Homey.Driver {
  // No pairing view of its own: the rooms come from the topology, and the app finds
  // a speaker itself. The list_devices template is the first view here, so Homey
  // calls onPairListDevices on its own.
  // The repair view is the ONLY place on an already added device where a dropdown
  // can be filled at runtime. Device settings have static dropdowns compiled into
  // the manifest; here it is our own HTML with handlers.
  async onRepair(session, device) {
    session.setHandler('getSources', async () => {
      const sources = await this.homey.app.listSources();
      const language = this.homey.i18n.getLanguage();
      return sources.map((source) => ({
        id: source.id,
        title: source.title,
        label: describeSource(source, language),
      }));
    });

    // The view starts from where the template on the device is, instead of resetting
    // the choices the user has already made in the settings.
    session.setHandler('getTemplate', () => {
      const settings = device.getSettings();
      const days = [
        settings.newSunday ? '0' : '', settings.newMonday ? '1' : '',
        settings.newTuesday ? '2' : '', settings.newWednesday ? '3' : '',
        settings.newThursday ? '4' : '', settings.newFriday ? '5' : '',
        settings.newSaturday ? '6' : '',
      ].join('');

      return {
        time: normalizeTime(settings.newTime),
        volume: Number(settings.newVolume),
        days,
      };
    });

    // The alarms in the room, ready-worded. Device settings can only show two lines
    // of a label, so the whole list belongs here, and here each alarm can have its
    // own button instead of a slot number that shifts when something is deleted.
    session.setHandler('listAlarms', async () => {
      const language = this.homey.i18n.getLanguage();
      const mine = await this.homey.app.alarmsInRoom(String(device.getData().id));

      return sortedByTime(mine).map((alarm) => ({
        id: alarm.id,
        time: String(alarm.startTime || '').slice(0, 5),
        when: describeRecurrence(alarm.recurrence, language),
        enabled: alarm.enabled,
      }));
    });

    session.setHandler('deleteAlarm', async ({ id }) => {
      this.log('Deleting alarm ' + id + ' from the repair view');
      await this.homey.app.deleteAlarm(String(id));
      return { ok: true };
    });

    session.setHandler('createAlarm', async (input) => {
      this.log('createAlarm from repair:', JSON.stringify(input));
      const created = await this.homey.app.createAlarm({
        roomUUID: String(device.getData().id),
        startTime: input.startTime,
        recurrence: input.recurrence,
        volume: Number(input.volume),
        enabled: true,
        sourceId: input.sourceId,
      });
      return { id: created.id };
    });
  }

  async onPairListDevices() {
    const rooms = await this.homey.app.listRooms();
    const known = new Set(this.getDevices().map((device) => String(device.getData().id)));

    const fresh = rooms.filter((room) => !known.has(room.uuid));
    this.log(`Found ${rooms.length} rooms, ${fresh.length} not added before`);

    return fresh.map((room) => ({
      name: room.name,
      data: {
        // The coordinator's UUID is the room's identity. It is stable for as long as the
        // room exists, and survives alarms coming and going.
        id: room.uuid,
      },
    }));
  }
}

module.exports = RoomDriver;
