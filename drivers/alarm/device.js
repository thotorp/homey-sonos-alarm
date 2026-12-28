'use strict';

const Homey = require('homey');
const { describeRecurrence } = require('../../lib/recurrence');
const { normalizeTime } = require('../../lib/alarm-clock');
const { roomName } = require('../../lib/zone-topology');

// How long a looked-up room name is kept. Rooms are rarely renamed, but it
// happens, and an hour is short enough for the change to arrive on its own.
const ROOM_NAME_MAX_AGE_MS = 60 * 60 * 1000;

class AlarmDevice extends Homey.Device {
  async onInit() {
    this.alarmId = String(this.getData().id);

    this.registerCapabilityListener('onoff', (value) =>
      this._change({ enabled: value === true }));

    this.registerCapabilityListener('sonos_alarm_volume', (value) =>
      this._change({ volume: Number(value) }));

    this._onAlarms = (alarms) => {
      this._apply(alarms).catch((error) => this.error('Update failed', error));
    };
    this.homey.app.alarms.on('alarms', this._onAlarms);

    // The app polls anyway, but a device that was just added should not sit empty
    // until the next round.
    this.homey.app.refresh().catch((error) => this.error('First fetch failed', error));

    this.log(`Alarm ${this.alarmId} initialised`);
  }

  async onUninit() {
    this._detach();
  }

  // onUninit covers the app stopping. If the user deletes the device, onDeleted is
  // what arrives, and without it the listener stayed behind and wrote to a device
  // that no longer existed, for as long as the app ran.
  async onDeleted() {
    this._detach();
  }

  _detach() {
    if (!this._onAlarms) return;
    this.homey.app.alarms.off('alarms', this._onAlarms);
    this._onAlarms = null;
  }

  async _apply(alarms) {
    const alarm = alarms.find((candidate) => candidate.id === this.alarmId);

    if (!alarm) {
      // The alarm has been deleted in the Sonos app. Leaving the device with old values
      // would be worse: Flows would still "work" without hitting anything.
      await this.setUnavailable(this.homey.__('device.missing'));
      return;
    }

    await this.setAvailable();

    const room = await this._roomName(alarm.roomUUID);

    await this._set('onoff', alarm.enabled);
    await this._set('sonos_alarm_time', (alarm.startTime || '').slice(0, 5));
    await this._set('sonos_alarm_volume', alarm.volume);
    await this._set('sonos_alarm_recurrence',
      describeRecurrence(alarm.recurrence, this.homey.i18n.getLanguage()));
    await this._set('sonos_alarm_room', room);
  }

  // The room name needs a lookup in the topology, so it is cached. Rooms are rarely
  // renamed, and this runs on every poll.
  //
  // The cache has a lifetime. Without it the name stayed forever: an alarm's
  // RoomUUID never changes, so the hit was permanent, and a room you renamed in the
  // Sonos app kept its old name until the app was restarted. The lookup also goes
  // through the app's own topology cache instead of a separate call per device.
  async _roomName(uuid) {
    const fresh = this._roomCache
      && this._roomCache.uuid === uuid
      && Date.now() - this._roomCache.at < ROOM_NAME_MAX_AGE_MS;
    if (fresh) return this._roomCache.name;

    try {
      const name = roomName(await this.homey.app.getTopology(), uuid);
      this._roomCache = { uuid, name, at: Date.now() };
      return name;
    } catch (error) {
      this.error('Could not look up the room name', error);
      return this._roomCache ? this._roomCache.name : '';
    }
  }

  async _set(capability, value) {
    if (!this.hasCapability(capability)) return;
    if (this.getCapabilityValue(capability) === value) return;
    await this.setCapabilityValue(capability, value)
      .catch((error) => this.error(`Could not set ${capability}`, error));
  }

  async _change(changes) {
    return this.homey.app.applyChange(this.alarmId, changes);
  }

  // ---- used by the Flow cards ----

  async setTime(time) {
    const normalized = normalizeTime(time);
    if (!normalized) throw new Error(`${this.homey.__('error.badTime')} ${time}`);
    return this._change({ startTime: normalized });
  }

  async setVolume(volume) {
    if (!Number.isFinite(volume)) throw new Error(this.homey.__('error.badVolume'));
    return this._change({ volume });
  }

  async setRecurrence(recurrence) {
    return this._change({ recurrence });
  }
}

module.exports = AlarmDevice;
