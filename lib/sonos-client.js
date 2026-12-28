'use strict';

const http = require('http');
const {
  buildEnvelope, soapAction, parseFault, hasFault,
} = require('./soap');
const {
  ALARM_FIELDS, CREATE_FIELDS, parseAlarms, alarmToArgs, normalizeAlarm,
} = require('./alarm-clock');
const { listRooms, roomName } = require('./zone-topology');
const { FAVORITES_OBJECT_ID, PLAYLISTS_OBJECT_ID, listSources } = require('./favorites');

const PORT = 1400;

const SERVICES = {
  alarmClock: {
    service: 'AlarmClock:1',
    path: '/AlarmClock/Control',
  },
  topology: {
    service: 'ZoneGroupTopology:1',
    path: '/ZoneGroupTopology/Control',
  },
  content: {
    service: 'ContentDirectory:1',
    path: '/MediaServer/ContentDirectory/Control',
  },
};

// No authentication anywhere in this file, and that is not an oversight: the UPnP
// interface on port 1400 trusts everyone on the LAN. That is exactly why the app
// needs no OAuth or token renewal.
class SonosClient {
  constructor({ host, timeoutMs = 8000, log = () => {} } = {}) {
    this.host = host;
    this.timeoutMs = timeoutMs;
    this.log = log;
  }

  async request(target, action, args = []) {
    const { service, path } = SERVICES[target];
    const body = buildEnvelope(service, action, args);

    const response = await this._post(path, body, soapAction(service, action));

    if (response.statusCode !== 200) {
      const fault = parseFault(response.body);
      const detail = fault ? `${fault.message} (UPnP ${fault.code})` : `HTTP ${response.statusCode}`;
      throw new Error(`${action} failed: ${detail}`);
    }

    // The status code alone is no proof that the call went through. If a fault body
    // arrives with 200 (from something in between, or from a future firmware), it
    // must be treated as an error. The alternative is CreateAlarm reporting success
    // without any alarm being made.
    if (hasFault(response.body)) {
      const fault = parseFault(response.body);
      const detail = fault ? `${fault.message} (UPnP ${fault.code})` : 'SOAP fault in a 200 response';
      throw new Error(`${action} failed: ${detail}`);
    }

    return response.body;
  }

  _post(path, body, action) {
    return new Promise((resolve, reject) => {
      // The promise must be settled exactly once. Without the flag both 'end' and a
      // subsequent 'error' could fire, and a rejection after a resolution is silently
      // lost, while the opposite order would hide an error.
      let settled = false;
      const done = (error, value) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve(value);
      };

      const payload = Buffer.from(body, 'utf8');
      const request = http.request({
        host: this.host,
        port: PORT,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset="utf-8"',
          'Content-Length': payload.length,
          SOAPACTION: action,
        },
        timeout: this.timeoutMs,
      }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => done(null, {
          statusCode: response.statusCode,
          body: Buffer.concat(chunks).toString('utf8'),
        }));

        // If the speaker cuts the connection in the middle of the body (it restarts after
        // a firmware update, for example), neither 'end' nor an error on the request
        // itself arrives. Without these two the promise hung forever, and a write loop
        // stopped on that one item without failing, without logging and without moving
        // on.
        response.on('aborted', () => done(new Error(`${this.host} closed the connection mid-response`)));
        response.on('error', (error) => done(error));
      });

      // 'timeout' does not abort the request by itself: without destroy() the promise
      // hangs until TCP gives up, which can take minutes.
      request.on('timeout', () => {
        request.destroy(new Error(`Timed out contacting ${this.host}`));
      });
      request.on('error', (error) => done(error));
      request.end(payload);
    });
  }

  async listAlarms() {
    return parseAlarms(await this.request('alarmClock', 'ListAlarms'));
  }

  async updateAlarm(alarm) {
    const normalized = normalizeAlarm(alarm);
    await this.request('alarmClock', 'UpdateAlarm', alarmToArgs(normalized, ALARM_FIELDS));
    return normalized;
  }

  async createAlarm(alarm) {
    const normalized = normalizeAlarm(alarm);
    const xml = await this.request(
      'alarmClock', 'CreateAlarm', alarmToArgs(normalized, CREATE_FIELDS),
    );
    // AssignedID is confirmed as an out parameter in the SCPD. Without it we do not
    // know which alarm we just made, and the device cannot be tied to it.
    const assigned = /<AssignedID>(\d+)<\/AssignedID>/.exec(xml);
    if (!assigned) throw new Error('Sonos returned no AssignedID for the new alarm');
    return { ...normalized, id: assigned[1] };
  }

  async destroyAlarm(id) {
    await this.request('alarmClock', 'DestroyAlarm', [['ID', String(id)]]);
  }

  // The favourites are the alarm sources. The argument order is from the SCPD for
  // ContentDirectory and is as strict as AlarmClock's.
  async browse(objectId, count = 100) {
    return this.request('content', 'Browse', [
      ['ObjectID', objectId],
      ['BrowseFlag', 'BrowseDirectChildren'],
      ['Filter', '*'],
      ['StartingIndex', '0'],
      ['RequestedCount', String(count)],
      ['SortCriteria', ''],
    ]);
  }

  async browseFavorites() {
    return this.browse(FAVORITES_OBJECT_ID);
  }

  async browsePlaylists() {
    return this.browse(PLAYLISTS_OBJECT_ID);
  }

  async listSources(language = 'en') {
    // The playlists are fetched alongside the favourites. If one fails, the whole
    // source list must not be lost.
    const [favoritesXml, playlistsXml] = await Promise.all([
      this.browseFavorites().catch(() => ''),
      this.browsePlaylists().catch(() => ''),
    ]);
    return listSources({ favoritesXml, playlistsXml }, language);
  }

  async zoneGroupState() {
    return this.request('topology', 'GetZoneGroupState');
  }

  async listRooms() {
    return listRooms(await this.zoneGroupState());
  }

  async roomName(uuid) {
    return roomName(await this.zoneGroupState(), uuid);
  }
}

module.exports = { SonosClient, PORT, SERVICES };
