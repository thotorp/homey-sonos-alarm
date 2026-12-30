'use strict';

const Homey = require('homey');
const {
  alarmsForRoom, nextAlarm, describeRoom, formatTime,
} = require('../../lib/room-summary');
const { normalizeTime, findEquivalentAlarm, BUZZER_URI } = require('../../lib/alarm-clock');
const { daysToRecurrence, daysForPreset } = require('../../lib/recurrence');
const { findSourceByTitle, describeSource } = require('../../lib/favorites');
const { translate } = require('../../lib/i18n');

class RoomDevice extends Homey.Device {
  // Capabilities removed from the manifest are NOT removed from devices that
  // already have them. The device keeps the button, the code registers no listener,
  // and a press gives "Missing Capability Listener". It has to be cleaned up here.
  static REMOVED_CAPABILITIES = ['button.create_alarm'];

  async _removeOldCapabilities() {
    for (const capability of RoomDevice.REMOVED_CAPABILITIES) {
      if (!this.hasCapability(capability)) continue;
      this.log(`Removing obsolete capability ${capability}`);
      await this.removeCapability(capability).catch((error) =>
        this.error(`Could not remove ${capability}`, error));
    }
  }

  async onInit() {
    this.roomUUID = String(this.getData().id);

    // Before anything else: a leftover button must not be pressable while the rest of
    // the startup is running.
    await this._removeOldCapabilities();

    // On/off applies to the whole room. Deliberately no switch per alarm: numbered
    // slots shift when an alarm is deleted in Sonos, and a Flow would then point to
    // the wrong alarm without saying so. The precision lives in the alarm devices.
    this.registerCapabilityListener('onoff', async (value) => {
      const count = await this.homey.app.setRoomEnabled(this.roomUUID, value === true);
      // With no alarms there is nothing to turn on, and the switch would jump back on
      // the next poll without saying why. An error is more honest.
      if (count === 0) throw new Error(this.homey.__('error.roomEmpty'));
      this.log(`${count} alarm(s) in the room set to ${value ? 'on' : 'off'}`);
    });

    this._onAlarms = (alarms) => {
      this._apply(alarms).catch((error) => this.error('Update failed', error));
    };
    this.homey.app.alarms.on('alarms', this._onAlarms);

    this.homey.app.refresh().catch((error) => this.error('First fetch failed', error));
    this._fillMissingSettings().catch((error) => this.error('Could not fill in defaults', error));
    this._refreshSourceList().catch((error) => this.error('Could not list sound sources', error));
    this.log(`Room ${this.roomUUID} initialised`);
  }

  async onSettings({ newSettings, changedKeys }) {
    this.log('Settings saved, changed:', changedKeys.join(', '));
    if (newSettings.applyOnSave === false) return;

    // Only changes to the alarm itself should trigger anything. Without this, a
    // change to a completely unrelated setting would have written to Sonos.
    const relevant = [
      'newTime', 'newSource', 'newVolume', 'applyOnSave', 'daysPreset',
      'newMonday', 'newTuesday', 'newWednesday', 'newThursday',
      'newFriday', 'newSaturday', 'newSunday',
    ];
    if (!changedKeys.some((key) => relevant.includes(key))) return;

    // Runs AFTER Homey has finished saving: setSettings inside onSettings throws.
    this.homey.setTimeout(() => {
      this._applySettings(newSettings)
        .catch((error) => this.error('Could not apply the settings', error));
    }, 500);
  }

  // The day choices in settings are seven separate fields, so the preset must be
  // written into them before the alarm is made. Otherwise creation would use the
  // old days.
  async _applyDaysPreset(preset) {
    const days = daysForPreset(preset);
    if (!days) return;

    const keys = ['newSunday', 'newMonday', 'newTuesday', 'newWednesday',
      'newThursday', 'newFriday', 'newSaturday'];

    const flags = {};
    keys.forEach((key, day) => { flags[key] = days.includes(day); });

    // Back to "custom" right away: if the preset stayed, it would override individual
    // days the user sets in the next save.
    flags.daysPreset = 'custom';

    this.log(`Preset "${preset}" set the days ${days.join(', ')}`);
    await this.setSettings(flags);
  }

  async _applySettings(settings) {
    // Deletion no longer happens from here. Device settings can only show two lines
    // of a label, so the list of alarms was cut off, and a slot number pointed to the
    // wrong alarm anyway as soon as another was deleted and the rest moved up. The
    // Repair view has the whole list and a button per alarm.
    if (settings.daysPreset && settings.daysPreset !== 'custom') {
      await this._applyDaysPreset(settings.daysPreset).catch((error) =>
        this.error('Could not apply the preset', error));
    }

    if (settings.applyOnSave === false) return;

    // Errors from a save occur after Homey has answered "saved", so without a warning
    // on the device the user would see success and no alarm.
    try {
      await this._createFromSettings();
      await this.unsetWarning().catch(() => {});
    } catch (error) {
      this.error('Could not apply the settings', error);
      await this.setWarning(error.message).catch(() => {});
    }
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

  // Devices paired BEFORE these settings existed do not get them backfilled by
  // Homey. The fields are then empty on exactly the devices that have been there
  // longest, and "Create alarm" fails on a time that was never set.
  async _fillMissingSettings() {
    const defaults = {
      applyOnSave: true,
      daysPreset: 'custom',
      newTime: '07:00',
      newSource: 'Sonos chime',
      newVolume: 30,
      newMonday: true,
      newTuesday: true,
      newWednesday: true,
      newThursday: true,
      newFriday: true,
      newSaturday: false,
      newSunday: false,
    };

    const current = this.getSettings();
    const missing = {};
    for (const key of Object.keys(defaults)) {
      if (current[key] === undefined || current[key] === null || current[key] === '') {
        missing[key] = defaults[key];
      }
    }

    if (Object.keys(missing).length === 0) return;
    this.log('Filling in missing default settings:', Object.keys(missing).join(', '));
    await this.setSettings(missing);
  }

  // The names of the sounds you can type into the "Sound" field above.
  //
  // Compact and with a count, because Homey shows only TWO LINES of a label field:
  // with one line per sound only the first two were visible, and the rest did not
  // exist for the reader. The "(radio)" service tag is left out here: it takes up
  // space without being part of the name you have to type.
  async _refreshSourceList() {
    const sources = await this.homey.app.listSources();
    const language = this.homey.i18n.getLanguage();

    const names = sources.map((source) => source.displayTitle || source.title);
    // The count comes FIRST. Put last, it is exactly what gets clipped off, and the
    // list then looks complete even when it is not.
    const count = translate(language, 'summary.sounds', { count: names.length });
    const listing = `${count} ${names.join(', ')}`;

    if (this.getSettings().availableSources !== listing) {
      await this.setSettings({ availableSources: listing })
        .catch((error) => this.error('Could not update the sound list', error));
    }
  }
  async _createFromSettings() {
    const settings = this.getSettings();
    this.log('Create alarm, settings:', JSON.stringify(settings));

    const time = normalizeTime(settings.newTime);
    if (!time) {
      throw new Error(`${this.homey.__('error.badTime')} ${settings.newTime}`);
    }

    const days = [
      settings.newSunday ? 0 : null,
      settings.newMonday ? 1 : null,
      settings.newTuesday ? 2 : null,
      settings.newWednesday ? 3 : null,
      settings.newThursday ? 4 : null,
      settings.newFriday ? 5 : null,
      settings.newSaturday ? 6 : null,
    ].filter((day) => day !== null);

    const recurrence = daysToRecurrence(days);
    if (!recurrence) throw new Error(this.homey.__('error.noDays'));

    // The source is typed as text because dropdowns in device settings must be
    // declared statically, and the list of favourites is not known in advance.
    const sources = await this.homey.app.listSources();
    const source = findSourceByTitle(sources, settings.newSource);
    if (!source) {
      // The whole list in the error message: the user should not have to guess what is
      // valid when the name did not match.
      const names = sources.map((candidate) => candidate.title).join(', ');
      throw new Error(`${this.homey.__('error.unknownSource')} ${names}`);
    }

    // Saving must always apply, without the user having to remember a checkbox. So
    // creation MUST be idempotent: without this, every volume adjustment would become
    // a new alarm instead of a change to the one that already exists.
    const client = await this.homey.app.getClient();
    const resolve = await this.homey.app.roomResolver();
    const existing = findEquivalentAlarm(
      await client.listAlarms(),
      { startTime: time, recurrence, programURI: source.uri },
      (alarm) => resolve(alarm.roomUUID) === this.roomUUID,
    );

    if (existing) {
      // The room already has an alarm at this time, and Sonos does not allow two. It is
      // updated with everything from the template instead, otherwise creation would
      // fail with UPnP 801.
      await this.homey.app.applyChange(existing.id, {
        recurrence,
        volume: Number(settings.newVolume),
        enabled: true,
        programURI: source.uri,
        programMetaData: source.metadata,
        playMode: source.uri === BUZZER_URI || source.radio ? 'NORMAL' : 'SHUFFLE',
      });
      this.log(`Alarm ${existing.id} already existed at ${time}, updated instead of duplicated`);
      return;
    }

    const created = await this.homey.app.createAlarm({
      roomUUID: this.roomUUID,
      startTime: time,
      recurrence,
      volume: Number(settings.newVolume),
      enabled: true,
      sourceId: source.id,
    });

    this.log(`Alarm ${created.id} created from the room device (${source.title})`);
  }

  async _apply(alarms) {
    // If the room is missing from the topology right now (in the middle of a restart,
    // or in a half-finished reply), we do not know which alarms belong to it. Writing
    // "no alarms" then would turn off the switch and fire a Flow card for a change
    // that never happened.
    if (!await this.homey.app.knowsRoom(this.roomUUID)) {
      this.log('The room is not in the topology right now, keeping the values');
      await this.setUnavailable(this.homey.__('error.roomMissing')).catch(() => {});
      return;
    }
    await this.setAvailable().catch(() => {});

    const resolve = await this.homey.app.roomResolver();
    const mine = alarmsForRoom(alarms, resolve, this.roomUUID);

    const language = this.homey.i18n.getLanguage();
    // Sonos times are wall clock in the household's zone, while the app runs with
    // TZ=UTC. Without Homey's own zone, "next alarm" would be computed in UTC and put
    // the alarm on the wrong weekday for anything close to midnight.
    const next = nextAlarm(mine, new Date(), this._timeZone());

    // "On" means that at least one alarm in the room is active. Requiring all of them
    // to be on would turn the switch off in the common case where one of several
    // times is disabled.
    await this._set('onoff', mine.some((alarm) => alarm.enabled));
    await this._set('sonos_room_count', mine.length);
    await this._set('sonos_room_summary', describeRoom(mine, language, next && next.alarm));
    await this._set('sonos_room_next', next
      ? formatTime(next.at)
      : translate(language, 'summary.none'));

    // The label is updated on every poll, so the numbers in the dropdown always match
    // something that actually exists. Labels can be set at runtime, dropdowns cannot,
    // and that is the whole reason it is a number and not a name.
    // The sound list used to be filled only at startup, so a favourite you starred
    // afterwards was missing from exactly the list the hint asks you to copy from.
    // The sources are cached in the app, so this costs nothing between fetches.
    await this._refreshSourceList().catch((error) => this.error('Could not list sound sources', error));
  }

  // The zone Homey is in. If the lookup fails, or returns something other than a
  // string, we fall back to the process's own zone, the same behaviour as before
  // this existed. A missing zone must never stop the room from updating.
  _timeZone() {
    try {
      const zone = this.homey.clock.getTimezone();
      if (typeof zone !== 'string' || !zone) return null;
      // Intl throws on a zone name it does not know, and that throw would abort the
      // whole update of the room. We try it here, where a failure only costs us the
      // time zone.
      Intl.DateTimeFormat(undefined, { timeZone: zone });
      return zone;
    } catch (error) {
      this.error('Unusable time zone from Homey, computing in the process zone', error);
      return null;
    }
  }

  async _set(capability, value) {
    if (!this.hasCapability(capability)) return;
    if (this.getCapabilityValue(capability) === value) return;
    await this.setCapabilityValue(capability, value)
      .catch((error) => this.error(`Could not set ${capability}`, error));
  }
}

module.exports = RoomDevice;
