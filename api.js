'use strict';

const { discoverSpeakers } = require('./lib/discovery');

// The settings page reaches the app through this. The logic lives in app.js and
// not here, so that pairing and settings behave the same.
module.exports = {
  async testSpeaker({ homey, body }) {
    return homey.app.testSpeaker(body && body.host);
  },

  async discover() {
    return { hosts: await discoverSpeakers({ durationMs: 6000 }) };
  },

  // Everything the page needs in one call: rooms, alarms and group membership.
  async overview({ homey }) {
    return homey.app.overview();
  },

  async setEnabled({ homey, body }) {
    await homey.app.applyChange(body.id, { enabled: body.enabled === true });
    return { ok: true };
  },

  async updateAlarm({ homey, body }) {
    homey.app.log('updateAlarm from settings:', JSON.stringify(body));
    const changes = {};
    if (body.time) changes.startTime = body.time;
    if (body.recurrence) changes.recurrence = body.recurrence;
    if (body.volume !== undefined) changes.volume = Number(body.volume);
    if (body.duration) changes.duration = body.duration;

    // The sound source can be changed on an existing alarm. The whole block has to be
    // rewritten, not just the URI: the metadata carries the service reference, and a
    // URI without matching metadata gives an alarm that looks right but is silent.
    if (body.sourceId) {
      const { findSource } = require('./lib/favorites');
      const sources = await homey.app.listSources();
      const source = findSource(sources, body.sourceId);

      if (source) {
        changes.programURI = source.uri;
        changes.programMetaData = source.metadata;
        changes.playMode = source.radio || source.id === 'buzzer' ? 'NORMAL' : 'SHUFFLE';
      } else if (body.sourceId !== body.currentSourceId) {
        // An unknown sound that is not the one the alarm already plays: that is a real
        // error, and we must not guess.
        throw new Error(`${homey.__('error.unknownSource')} ${body.sourceId}`);
      }
      // Otherwise: the alarm plays something that is no longer among the favourites (an
      // unstarred playlist, or something chosen in the Sonos app). The metadata is bound
      // to the service and cannot be recreated, so the sound fields are left alone and
      // the user can change time, days and volume without losing the music.
    }

    await homey.app.applyChange(body.id, changes);
    return { ok: true };
  },

  async listSources({ homey }) {
    // Without uri and metadata: the page only shows the names, and the blobs are big.
    const sources = await homey.app.listSourcesForUi();
    homey.app.log(`listSources: ${sources.length} source(s) for the settings page`);
    return sources;
  },

  async createAlarm({ homey, body }) {
    homey.app.log('createAlarm from settings:', JSON.stringify(body));
    const created = await homey.app.createAlarm({
      roomUUID: body.roomUUID,
      startTime: body.time,
      recurrence: body.recurrence,
      volume: Number(body.volume),
      enabled: body.enabled !== false,
      sourceId: body.sourceId || 'buzzer',
    });
    return { id: created.id };
  },

  async deleteAlarm({ homey, body }) {
    await homey.app.deleteAlarm(body.id);
    return { ok: true };
  },
};
