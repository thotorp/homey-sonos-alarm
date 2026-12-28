'use strict';

const Homey = require('homey');
const EventEmitter = require('events');
const { SonosClient } = require('./lib/sonos-client');
const { discoverSpeakers } = require('./lib/discovery');
const { daysToRecurrence, describeRecurrence } = require('./lib/recurrence');
const { mergeAlarm, BUZZER_URI } = require('./lib/alarm-clock');
const { findSource, describeSource } = require('./lib/favorites');
const {
  coordinatorHosts, coordinatorFor, ownerOf, knowsRoom, listRooms, roomName,
} = require('./lib/zone-topology');
const {
  SETTING_HOST, SETTING_POLL, isValidHost, resolveHost, resolvePollSeconds, sortHosts,
} = require('./lib/speaker-config');

// How many fetches in a row must fail before we suspect that the address is wrong
// and not just a network hiccup. The client is cached for the lifetime of the app,
// so a speaker that got a new IP from DHCP (or was replaced) would otherwise have
// silenced the app until someone restarted it. Three rounds ride out a single
// hiccup, and at the default polling rate it is six minutes before we search again.
const FAILURES_BEFORE_REDISCOVERY = 3;

class SonosAlarmApp extends Homey.App {
  async onInit() {
    this._client = null;
    this._clientPromise = null;
    this._host = null;
    this._timer = null;
    this._failures = 0;
    // All writes go through one queue, and every publish is tagged with the order in
    // which its read started. See _write() and _publish().
    this._writes = Promise.resolve();
    this._seq = 0;
    this._published = 0;
    this._topologyXml = null;
    this._topologyAt = 0;
    // The devices listen here instead of polling separately. With one alarm per
    // device, N devices would mean N calls to the same speaker for the same answer.
    this.alarms = new EventEmitter();
    this.alarms.setMaxListeners(0);

    this.registerFlowCards();

    this.homey.settings.on('set', (key) => {
      if (key === SETTING_HOST) this.resetClient();
      if (key === SETTING_POLL) this.restartPolling();
    });

    this.restartPolling();
    this.log(`Sonos Alarm v${this.manifest.version} started`);
  }

  async onUninit() {
    this.stopPolling();
  }

  // ---- connection ----

  // The address can come from the settings or from SSDP. The alarm list is
  // household-wide, so any speaker will do as the entry point.
  async getClient() {
    if (this._client) return this._client;

    // The lookup can take seconds: SSDP alone uses five. Without remembering the
    // attempt in progress, every device started its own search at startup: seven
    // devices gave seven parallel SSDP scans and seven clients, six of which were
    // thrown away. Everyone who asks therefore waits for the same answer.
    if (!this._clientPromise) {
      this._clientPromise = this._connect()
        .finally(() => { this._clientPromise = null; });
    }

    return this._clientPromise;
  }

  async _connect() {
    const { host, source } = resolveHost(this.homey.settings);
    let address = host;

    if (!address) {
      const found = await discoverSpeakers({
        durationMs: 5000,
        log: (...args) => this.log('[ssdp]', ...args),
      });
      if (found.length === 0) throw new Error(this.homey.__('error.noSpeakers'));
      address = await this._pickSpeaker(found);
    }

    this._host = address;
    this._client = new SonosClient({
      host: address,
      log: (...args) => this.log('[sonos]', ...args),
    });
    this.log(`Client created for ${address} (${source})`);
    return this._client;
  }

  // All writes go through this queue. Two Flow cards changing the same alarm at
  // once both read the old state and each wrote its own full structure, and one of
  // the changes disappeared without a trace. Sequential writing also removes the
  // sporadic 402s Sonos returns when two UpdateAlarm calls arrive together.
  _write(task) {
    const run = this._writes.then(() => task());
    // The chain must survive a failed write, otherwise one error would stop all
    // later writes for the rest of the app's lifetime.
    this._writes = run.then(() => {}, () => {});
    return run;
  }

  // Publish tagged with the order in which the read started. A poll that began
  // before a write could otherwise come back afterwards and broadcast the old
  // state: the switch jumps back in the app, and Homey fires a Flow card for a
  // change that never happened.
  _publish(alarms, seq) {
    if (seq < this._published) return;
    this._published = seq;
    this.alarms.emit('alarms', alarms);
  }

  // SSDP replies arrive in random order, and among the responders are bonded subs
  // and surround speakers. They work technically (the alarm list is
  // household-wide), but a standalone speaker is a steadier entry point. The
  // topology knows who is coordinator, so we ask the first one that replies.
  async _pickSpeaker(found) {
    const [first] = sortHosts(found);

    try {
      const xml = await new SonosClient({ host: first, timeoutMs: 5000 }).zoneGroupState();
      const [coordinator] = sortHosts(coordinatorHosts(xml));
      if (coordinator) {
        this.log(`Using coordinator ${coordinator} of ${found.length} discovered speakers`);
        return coordinator;
      }
    } catch (error) {
      // Not worth aborting over: the discovered address answers for the alarms all the
      // same, and a worse choice is better than no app.
      this.error('Could not read the topology, using the discovered address', error);
    }

    this.log(`Using ${first} of ${found.length} discovered speakers`);
    return first;
  }

  // The address in use right now, or null. Deliberately triggers no discovery: the
  // caller wants to know whether we already have one, not wait for a search.
  currentHost() {
    return this._host;
  }

  // Called both when the user changes the address and when the speaker has stopped
  // answering. Both cases need the same thing: forget everything that belonged to
  // the old address, and let the next call find its way again.
  resetClient() {
    this._client = null;
    // A lookup in progress belongs to the old address and must not become the answer
    // to the next request.
    this._clientPromise = null;
    this._host = null;
    // Reset here too, otherwise the counter would stay above the limit and trigger a
    // new rediscovery on every single failure afterwards.
    this._failures = 0;
    // The topology and the favourites belong to the old speaker and may come from a
    // different system if the address was changed.
    this._topologyXml = null;
    this._topologyAt = 0;
    this._sources = null;
    this._sourcesAt = 0;
    this.log('The client will be rebuilt on the next call');
  }

  // Used by both the settings page and pairing, so that both reject an address on
  // the same grounds.
  async testSpeaker(host) {
    if (!isValidHost(host)) throw new Error(this.homey.__('error.badAddress'));
    const client = new SonosClient({ host: String(host).trim(), timeoutMs: 6000 });
    const rooms = await client.listRooms();
    const alarms = await client.listAlarms();
    return { rooms, alarmCount: alarms.length };
  }

  // ---- polling ----

  restartPolling() {
    this.stopPolling();
    const seconds = resolvePollSeconds(this.homey.settings);
    this._timer = this.homey.setInterval(
      () => this.refresh().catch((error) => this.error('Polling failed', error)),
      seconds * 1000,
    );
    this.log(`Polling the alarm list every ${seconds} s`);
    // First fetch right away, otherwise the devices have no values until the first
    // interval has passed: up to an hour with the highest setting.
    this.refresh().catch((error) => this.error('First fetch failed', error));
  }

  stopPolling() {
    if (!this._timer) return;
    this.homey.clearInterval(this._timer);
    this._timer = null;
  }

  async refresh() {
    const seq = this._seq + 1;
    this._seq = seq;

    try {
      const client = await this.getClient();
      const alarms = await client.listAlarms();
      this._failures = 0;
      this._publish(alarms, seq);
      return alarms;
    } catch (error) {
      this._failures += 1;

      // Only reading is resumed this way. Writes are never retried automatically:
      // CreateAlarm and DestroyAlarm are not idempotent, and a reply that was lost on
      // the way does not mean the call did not arrive.
      if (this._failures >= FAILURES_BEFORE_REDISCOVERY && this._client) {
        this.error(
          `${this._failures} fetches in a row failed against ${this._host}`
          + ', rediscovering the speaker on the next attempt',
        );
        this.resetClient();
      }

      throw error;
    }
  }

  // ---- changes ----

  // All write paths lead here. UpdateAlarm overwrites every field, so the current
  // alarm must be fetched first and the changes laid on top. Otherwise e.g. the
  // sound source is reset when you only wanted to move the time.
  async applyChange(alarmId, changes) {
    const client = await this.getClient();

    // The whole read-merge-write sits inside the queue. If the read happened outside
    // it, two concurrent cards could both read the old alarm and each write its own
    // full structure on top of the other.
    const { updated, alarms, seq } = await this._write(async () => {
      const current = await client.listAlarms();
      const existing = current.find((alarm) => alarm.id === String(alarmId));
      if (!existing) throw new Error(`${this.homey.__('error.unknownAlarm')} ${alarmId}`);

      const next = mergeAlarm(existing, changes);
      this._seq += 1;
      await client.updateAlarm(next);
      return { updated: next, alarms: current, seq: this._seq };
    });

    this.log(`Alarm ${alarmId} updated`, changes);

    // Push the new values to the devices at once instead of waiting for the next
    // poll, otherwise the switch jumps back in the app.
    this._publish(alarms.map((a) => (a.id === updated.id ? updated : a)), seq);
    return updated;
  }

  // Only buzzer alarms can be made from scratch. A music alarm's ProgramMetaData
  // contains an account-bound token reference that cannot be constructed: it has to
  // be copied from an alarm or favourite that already exists.
  // The sources are your favourites plus the built-in chime. They are cached: the
  // list only changes when you star something in the Sonos app.
  async listSources({ maxAgeMs = 300000 } = {}) {
    const age = this._sourcesAt ? Date.now() - this._sourcesAt : Infinity;
    if (this._sources && age < maxAgeMs) return this._sources;

    const client = await this.getClient();
    this._sources = await client.listSources(this.homey.i18n.getLanguage());
    this._sourcesAt = Date.now();
    this.log(`${this._sources.length} alarm source(s) available`);
    return this._sources;
  }

  async createAlarm({
    roomUUID, startTime, recurrence = 'DAILY', volume = 30, enabled = true,
    duration = '02:00:00', sourceId = 'buzzer',
  }) {
    const client = await this.getClient();

    // A music or radio source cannot be constructed, but the favourite carries both
    // URI and metadata, and we copy them verbatim.
    const source = findSource(await this.listSources(), sourceId);
    if (!source) throw new Error(`${this.homey.__('error.unknownSource')} ${sourceId}`);

    const created = await this._write(() => client.createAlarm({
      startTime,
      duration,
      recurrence,
      enabled,
      roomUUID,
      programURI: source.uri,
      programMetaData: source.metadata,
      // Radio is a continuous stream where SHUFFLE makes no sense, and a playlist is
      // usually wanted in random order.
      playMode: source.uri === BUZZER_URI || source.radio ? 'NORMAL' : 'SHUFFLE',
      volume,
      includeLinkedZones: false,
    }));

    this.log(
      `Alarm ${created.id} created ${created.startTime} (${created.recurrence})`
      + `, source: ${source.title}`,
    );
    await this.refresh().catch((error) => this.error('Fetch after creation failed', error));
    return created;
  }

  // Applies to ALL alarms in the household, including those not added as devices in
  // Homey: that is the whole point of the card.
  async setAllEnabled(enabled) {
    const client = await this.getClient();
    const alarms = await client.listAlarms();
    const targets = alarms.filter((alarm) => alarm.enabled !== enabled);

    if (targets.length === 0) {
      this.log(`All ${alarms.length} alarm(s) are already ${enabled ? 'on' : 'off'}`);
      return { changed: 0, total: alarms.length };
    }

    const failed = [];
    // Deliberately in sequence, not in parallel: every UpdateAlarm writes to the same
    // household list, and concurrent writes give sporadic 402s.
    for (const alarm of targets) {
      try {
        await this._write(() => client.updateAlarm({ ...alarm, enabled }));
      } catch (error) {
        failed.push(alarm.id);
        this.error(`Could not set alarm ${alarm.id}`, error);
      }
    }

    await this.refresh().catch((error) => this.error('Fetch after change failed', error));

    if (failed.length > 0) {
      // The text goes straight into the Flow card's error message in the Homey app, so
      // it has to go through translation. The count says how much actually went
      // through: "failed" alone would hide that most were changed.
      throw new Error(
        `${this.homey.__('error.partial')} ${failed.join(', ')}`
        + ` (${targets.length - failed.length}/${targets.length})`,
      );
    }

    this.log(`${targets.length} alarm(s) turned ${enabled ? 'on' : 'off'}`);
    return { changed: targets.length, total: alarms.length };
  }

  async listRooms() {
    const client = await this.getClient();
    return client.listRooms();
  }

  // The sources, ready-labelled for a user interface. Lives here and not in api.js
  // because the app has a `homey` with i18n; the object an API call receives is not
  // the same one, and a lookup there gave an empty list on the settings page while
  // the repair view, which goes through the driver, worked.
  async listSourcesForUi() {
    const sources = await this.listSources();
    const language = this.homey.i18n.getLanguage();

    return sources.map((source) => ({
      id: source.id,
      title: source.title,
      label: describeSource(source, language),
      radio: source.radio,
    }));
  }

  async deleteAlarm(id) {
    const client = await this.getClient();
    await this._write(() => client.destroyAlarm(id));
    this.log(`Alarm ${id} deleted`);
    // The device that pointed here becomes unavailable on the next round, not
    // deleted. Removing the user's Homey device automatically would take with it the
    // Flows it is used in, without the user asking for that.
    await this.refresh().catch((error) => this.error('Fetch after deletion failed', error));
  }

  // Everything the settings page needs in one call: the alarms, their rooms, and
  // which room each alarm belongs to. Three separate calls would give the page
  // three different snapshots to stitch together.
  async overview() {
    const client = await this.getClient();
    const [alarms, topology] = await Promise.all([
      client.listAlarms(),
      this.getTopology({ maxAgeMs: 30000 }),
    ]);

    const rooms = listRooms(topology);
    const language = this.homey.i18n.getLanguage();

    return {
      rooms,
      alarms: alarms.map((alarm) => ({
        id: alarm.id,
        time: (alarm.startTime || '').slice(0, 5),
        enabled: alarm.enabled,
        volume: alarm.volume,
        duration: alarm.duration,
        recurrence: alarm.recurrence,
        recurrenceLabel: describeRecurrence(alarm.recurrence, language),
        roomUUID: alarm.roomUUID,
        roomName: roomName(topology, alarm.roomUUID),
        // The URI is the source's id in the list, so the form can preselect the right
        // sound when an alarm is opened for editing.
        sourceId: alarm.programURI,
        // Grouping is on the coordinator, not on RoomUUID: two alarms in the same room
        // can point to different speakers in the group.
        groupUUID: coordinatorFor(topology, alarm.roomUUID),
        music: alarm.programURI !== BUZZER_URI,
      })),
    };
  }

  // The topology is cached: it only changes when you move speakers or reconfigure a
  // room, but the room devices need it on every poll.
  async getTopology({ maxAgeMs = 300000 } = {}) {
    const age = this._topologyAt ? Date.now() - this._topologyAt : Infinity;
    if (this._topologyXml && age < maxAgeMs) return this._topologyXml;

    const client = await this.getClient();
    this._topologyXml = await client.zoneGroupState();
    this._topologyAt = Date.now();
    return this._topologyXml;
  }

  // Which speaker a UUID belongs to. The room devices use it to gather their own
  // alarms, since an alarm often points to a satellite.
  //
  // This used to go through the coordinator. That broke as soon as two rooms were
  // grouped in the Sonos app: they then got one shared coordinator, one room took
  // over the other's alarms, and "delete the alarms in this room" deleted the
  // neighbour's too.
  async roomResolver() {
    const xml = await this.getTopology();
    return (uuid) => ownerOf(xml, uuid);
  }

  // Whether the topology knows the room at all. Separates "the room is missing from
  // the reply right now" from "the room has no alarms".
  async knowsRoom(uuid) {
    return knowsRoom(await this.getTopology(), uuid);
  }

  // The alarms in one room. Membership is decided by which speaker the UUID belongs
  // to, not by equality: an alarm often points to a satellite.
  async alarmsInRoom(roomUUID) {
    const client = await this.getClient();
    const resolve = await this.roomResolver();
    const alarms = await client.listAlarms();
    return alarms.filter((alarm) => resolve(alarm.roomUUID) === roomUUID);
  }

  // Deletion cannot be undone: Sonos has no recycle bin. The count is logged and
  // returned so that a Flow at least leaves a trace of what disappeared.
  async deleteAlarms(alarms, what) {
    const client = await this.getClient();
    const failed = [];

    // Sequential: concurrent writes to the same household list give sporadic 402s.
    for (const alarm of alarms) {
      try {
        await this._write(() => client.destroyAlarm(alarm.id));
        this.log(`Alarm ${alarm.id} (${alarm.startTime}) deleted`);
      } catch (error) {
        failed.push(alarm.id);
        this.error(`Could not delete alarm ${alarm.id}`, error);
      }
    }

    await this.refresh().catch((error) => this.error('Fetch after deletion failed', error));

    if (failed.length > 0) {
      // `what` stays in the log, not in the error message: it is an internal name for
      // the scope and has no translation.
      throw new Error(
        `${this.homey.__('error.partialDelete')} ${failed.join(', ')}`
        + ` (${alarms.length - failed.length}/${alarms.length})`,
      );
    }

    this.log(`${alarms.length} alarm(s) deleted from ${what}`);
    return alarms.length;
  }

  async deleteAlarmsInRoom(coordinatorUUID, roomLabel) {
    return this.deleteAlarms(await this.alarmsInRoom(coordinatorUUID), roomLabel || 'the room');
  }

  async deleteAllAlarms() {
    const client = await this.getClient();
    return this.deleteAlarms(await client.listAlarms(), 'the whole household');
  }

  async setRoomEnabled(roomUUID, enabled) {
    const client = await this.getClient();
    const resolve = await this.roomResolver();
    const alarms = await client.listAlarms();
    const mine = alarms.filter((alarm) => resolve(alarm.roomUUID) === roomUUID);
    const targets = mine.filter((alarm) => alarm.enabled !== enabled);

    // Same pattern as setAllEnabled. Without it the loop stopped at the first error:
    // the rest of the room was never attempted, the fetch below was skipped, and the
    // device was left with values that did not match the speaker.
    const failed = [];
    for (const alarm of targets) {
      try {
        await this._write(() => client.updateAlarm({ ...alarm, enabled }));
      } catch (error) {
        failed.push(alarm.id);
        this.error(`Could not set alarm ${alarm.id}`, error);
      }
    }

    await this.refresh().catch((error) => this.error('Fetch after room change failed', error));

    if (failed.length > 0) {
      throw new Error(
        `${this.homey.__('error.partial')} ${failed.join(', ')}`
        + ` (${targets.length - failed.length}/${targets.length})`,
      );
    }

    return mine.length;
  }

  registerFlowCards() {
    this.homey.flow
      .getActionCard('sonos_alarm_set_time')
      .registerRunListener(({ device, time }) => device.setTime(time));

    this.homey.flow
      .getActionCard('sonos_alarm_set_volume')
      .registerRunListener(({ device, volume }) => device.setVolume(Number(volume)));

    this.homey.flow
      .getActionCard('sonos_alarm_set_recurrence')
      .registerRunListener(({ device, recurrence }) => device.setRecurrence(recurrence));

    this.homey.flow
      .getActionCard('sonos_alarm_set_days')
      .registerRunListener(({
        device, monday, tuesday, wednesday, thursday, friday, saturday, sunday,
      }) => {
        const days = [
          sunday === 'yes' ? 0 : null,
          monday === 'yes' ? 1 : null,
          tuesday === 'yes' ? 2 : null,
          wednesday === 'yes' ? 3 : null,
          thursday === 'yes' ? 4 : null,
          friday === 'yes' ? 5 : null,
          saturday === 'yes' ? 6 : null,
        ].filter((day) => day !== null);

        const recurrence = daysToRecurrence(days);
        if (!recurrence) throw new Error(this.homey.__('error.noDays'));
        return device.setRecurrence(recurrence);
      });

    // Creation is app-wide and therefore has no device argument: there is no Homey
    // device yet when the card runs. The alarm shows up as a device the next time you
    // pair.
    const create = this.homey.flow.getActionCard('sonos_alarm_create');

    create.registerArgumentAutocompleteListener('room', async (query) => {
      const rooms = await this.listRooms();
      return rooms
        .filter((room) => room.name.toLowerCase().includes(String(query || '').toLowerCase()))
        .map((room) => ({ name: room.name, id: room.uuid }));
    });

    create.registerArgumentAutocompleteListener('source', async (query) => {
      const sources = await this.listSources();
      const text = String(query || '').toLowerCase();
      return sources
        .filter((source) => source.title.toLowerCase().includes(text))
        .map((source) => ({
          name: source.title,
          description: source.radio ? 'Radio' : undefined,
          id: source.id,
        }));
    });

    // No tokens out: an action card that returns tokens is locked to Advanced Flow,
    // and the card must be usable in a standard Flow too. The ID is logged instead,
    // so it can be found if something needs tracing.
    create.registerRunListener(async ({ room, time, recurrence, volume, source }) => {
      await this.createAlarm({
        roomUUID: room.id,
        startTime: time,
        recurrence,
        volume: Number(volume),
        enabled: true,
        // The source is optional in the card: with none chosen it is the built-in chime,
        // which is what people expect from "alarm".
        sourceId: source ? source.id : 'buzzer',
      });
    });

    this.homey.flow
      .getActionCard('sonos_alarm_enable_all')
      .registerRunListener(() => this.setAllEnabled(true));

    this.homey.flow
      .getActionCard('sonos_alarm_disable_all')
      .registerRunListener(() => this.setAllEnabled(false));

    // The room cards share the same autocomplete. The value stored in the Flow is the
    // coordinator's UUID, not the name: names can change in the Sonos app, and a Flow
    // pointing to "Soverom" would then go quiet without failing.
    const roomAutocomplete = async (query) => {
      const rooms = await this.listRooms();
      return rooms
        .filter((room) => room.name.toLowerCase().includes(String(query || '').toLowerCase()))
        .map((room) => ({ name: room.name, id: room.uuid }));
    };

    // The room cards point to a Sonos room device, not to a name from a list. That
    // gives them the driver's icon (Flow cards without a device inherit the app icon,
    // and a per-card `icon` is ignored), and it is also the device the user has
    // already added. The device's data id IS the room's coordinator UUID.
    const roomOf = (device) => String(device.getData().id);

    const roomCards = [
      ['sonos_alarm_enable_room', ({ device }) => this.setRoomEnabled(roomOf(device), true)],
      ['sonos_alarm_disable_room', ({ device }) => this.setRoomEnabled(roomOf(device), false)],
      ['sonos_alarm_delete_room',
        ({ device }) => this.deleteAlarmsInRoom(roomOf(device), device.getName())],
    ];

    for (const [id, run] of roomCards) {
      this.homey.flow.getActionCard(id).registerRunListener(run);
    }

    this.homey.flow
      .getActionCard('sonos_alarm_delete_all')
      .registerRunListener(() => this.deleteAllAlarms());

    this.homey.flow
      .getConditionCard('sonos_alarm_is_enabled')
      .registerRunListener(({ device }) => device.getCapabilityValue('onoff') === true);
  }
}

module.exports = SonosAlarmApp;
