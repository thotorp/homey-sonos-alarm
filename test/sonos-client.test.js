'use strict';

const test = require('node:test');
const assert = require('node:assert');

const http = require('http');
const { EventEmitter } = require('events');

const { SonosClient } = require('../lib/sonos-client');

// _post looks up http.request on the module object on every call, so a temporary
// replacement here reaches the real code without touching it.
async function withFakeHttp(handle, run) {
  const original = http.request;
  http.request = (options, callback) => {
    const request = new EventEmitter();
    request.destroy = (error) => request.emit('error', error);
    request.end = () => handle(callback, request);
    return request;
  };

  try {
    return await run();
  } finally {
    http.request = original;
  }
}

function respond(callback, emit) {
  setImmediate(() => {
    const response = new EventEmitter();
    response.statusCode = 200;
    callback(response);
    setImmediate(() => emit(response));
  });
}

// The client is tested without a speaker by replacing _post. Everything above it
// (error checking, argument building and that writes are not repeated) is pure logic.
function stub(responses) {
  const client = new SonosClient({ host: '192.168.1.10' });
  const calls = [];

  client._post = async (path, body, action) => {
    calls.push({ path, body, action });
    const next = Array.isArray(responses) ? responses.shift() : responses;
    if (next instanceof Error) throw next;
    return next;
  };

  return { client, calls };
}

const OK_BODY = '<s:Envelope><s:Body><u:CreateAlarmResponse>'
  + '<AssignedID>4711</AssignedID></u:CreateAlarmResponse></s:Body></s:Envelope>';

const FAULT_BODY = '<s:Envelope><s:Body><s:Fault><faultcode>s:Client</faultcode>'
  + '<detail><UPnPError><errorCode>402</errorCode></UPnPError></detail>'
  + '</s:Fault></s:Body></s:Envelope>';

const VALID_ALARM = {
  startTime: '07:00:00',
  duration: '02:00:00',
  recurrence: 'DAILY',
  enabled: true,
  roomUUID: 'RINCON_1',
  programURI: 'x-rincon-buzzer:0',
  programMetaData: '',
  playMode: 'NORMAL',
  volume: 30,
  includeLinkedZones: false,
};

test('a fault body with HTTP 200 is not treated as success', async () => {
  // Sonos normally answers 500, but something in between on the network can deliver
  // the same body with 200. Read as success, CreateAlarm reports that the alarm was
  // made although nothing reached the speaker.
  const { client } = stub({ statusCode: 200, body: FAULT_BODY });

  await assert.rejects(
    () => client.request('alarmClock', 'CreateAlarm', []),
    /CreateAlarm failed.*402/,
  );
});

test('a fault body with HTTP 500 gives the same explanation', async () => {
  const { client } = stub({ statusCode: 500, body: FAULT_BODY });

  await assert.rejects(
    () => client.request('alarmClock', 'UpdateAlarm', []),
    /UpdateAlarm failed.*402/,
  );
});

test('UPnP 801 is explained in words, not just a number', async () => {
  const body = FAULT_BODY.replace('402', '801');
  const { client } = stub({ statusCode: 500, body });

  await assert.rejects(
    () => client.request('alarmClock', 'CreateAlarm', []),
    /already exists at that time/,
  );
});

test('an ordinary reply passes through untouched', async () => {
  const { client } = stub({ statusCode: 200, body: OK_BODY });
  assert.strictEqual(await client.request('alarmClock', 'CreateAlarm', []), OK_BODY);
});

test('an empty list is a valid reply, not an error', async () => {
  // No alarms in the household must give an empty list and no error.
  const { client } = stub({
    statusCode: 200,
    body: '<s:Envelope><s:Body><u:ListAlarmsResponse><CurrentAlarmList></CurrentAlarmList>'
      + '</u:ListAlarmsResponse></s:Body></s:Envelope>',
  });

  assert.deepStrictEqual(await client.listAlarms(), []);
});

// ---- write safety ----
//
// CreateAlarm and DestroyAlarm are not idempotent. A retry after a reply that was
// lost on the way would create the alarm twice, or delete something already
// deleted. A failed write must therefore give up at once and leave the decision
// to the user.

test('a failed CreateAlarm is not retried', async () => {
  const { client, calls } = stub(new Error('socket hang up'));

  await assert.rejects(() => client.createAlarm(VALID_ALARM), /socket hang up/);
  assert.strictEqual(calls.length, 1, 'the write should be sent exactly once');
});

test('a failed DestroyAlarm is not retried', async () => {
  const { client, calls } = stub(new Error('ETIMEDOUT'));

  await assert.rejects(() => client.destroyAlarm('575'), /ETIMEDOUT/);
  assert.strictEqual(calls.length, 1);
});

test('a failed UpdateAlarm is not retried', async () => {
  const { client, calls } = stub(new Error('ECONNRESET'));

  await assert.rejects(() => client.updateAlarm({ ...VALID_ALARM, id: '575' }), /ECONNRESET/);
  assert.strictEqual(calls.length, 1);
});

test('CreateAlarm without AssignedID reports it instead of inventing an id', async () => {
  // Without an id we do not know which alarm was made, and the device would point
  // at nothing. An error is then more right than a device that looks right.
  const { client } = stub({ statusCode: 200, body: '<s:Envelope><s:Body/></s:Envelope>' });

  await assert.rejects(() => client.createAlarm(VALID_ALARM), /AssignedID/);
});

test('CreateAlarm sends the fields in the order the SCPD requires, and without ID', async () => {
  const { client, calls } = stub({ statusCode: 200, body: OK_BODY });
  const created = await client.createAlarm(VALID_ALARM);

  assert.strictEqual(created.id, '4711');

  const sent = [...calls[0].body.matchAll(/<(\w+)>/g)]
    .map((match) => match[1])
    .filter((name) => name !== 'CreateAlarm');

  assert.deepStrictEqual(sent, [
    'StartLocalTime', 'Duration', 'Recurrence', 'Enabled', 'RoomUUID',
    'ProgramURI', 'ProgramMetaData', 'PlayMode', 'Volume', 'IncludeLinkedZones',
  ]);
});

test('UpdateAlarm sends ID first and all the other fields after', async () => {
  // UpdateAlarm overwrites every field. Leave one out and it is reset, so the whole
  // structure has to be sent, not just what was changed.
  const { client, calls } = stub({ statusCode: 200, body: '<ok/>' });
  await client.updateAlarm({ ...VALID_ALARM, id: '575' });

  const sent = [...calls[0].body.matchAll(/<(\w+)>/g)]
    .map((match) => match[1])
    .filter((name) => name !== 'UpdateAlarm');

  assert.strictEqual(sent[0], 'ID');
  assert.strictEqual(sent.length, 11);
  assert.ok(calls[0].body.includes('<ID>575</ID>'));
});

// ---- connections that break ----
//
// The speaker can close the socket in the middle of the reply (it restarts after a
// firmware update, for example). Then neither 'end' nor an error on the request
// itself arrives, and the promise hung forever: a write loop stopped on that one
// item without failing, without logging and without moving on.

test('a connection broken mid-reply gives an error, not a hanging promise', async () => {
  await withFakeHttp(
    (callback) => respond(callback, (response) => {
      response.emit('data', Buffer.from('<s:Envelope><partial'));
      response.emit('aborted');
    }),
    async () => {
      const client = new SonosClient({ host: '192.168.1.10' });
      await assert.rejects(() => client.listAlarms(), /closed the connection mid-response/);
    },
  );
});

test('an error on the response itself rejects the promise', async () => {
  await withFakeHttp(
    (callback) => respond(callback, (response) => response.emit('error', new Error('ECONNRESET'))),
    async () => {
      const client = new SonosClient({ host: '192.168.1.10' });
      await assert.rejects(() => client.listAlarms(), /ECONNRESET/);
    },
  );
});

test('a complete reply is not affected by the new listeners', async () => {
  const body = '<s:Envelope><s:Body><u:ListAlarmsResponse><CurrentAlarmList>'
    + '&lt;Alarm ID="7" StartTime="07:00:00" Duration="02:00:00" Recurrence="DAILY"'
    + ' Enabled="1" RoomUUID="RINCON_1" ProgramURI="x-rincon-buzzer:0"'
    + ' ProgramMetaData="" PlayMode="NORMAL" Volume="30" IncludeLinkedZones="0"/&gt;'
    + '</CurrentAlarmList></u:ListAlarmsResponse></s:Body></s:Envelope>';

  await withFakeHttp(
    (callback) => respond(callback, (response) => {
      response.emit('data', Buffer.from(body));
      response.emit('end');
    }),
    async () => {
      const client = new SonosClient({ host: '192.168.1.10' });
      const alarms = await client.listAlarms();
      assert.strictEqual(alarms.length, 1);
      assert.strictEqual(alarms[0].id, '7');
    },
  );
});

test('the promise is settled once even if both end and aborted arrive', async () => {
  // Without the settled flag a rejection could come after a resolution, or the
  // other way round, and then a real error would be lost.
  await withFakeHttp(
    (callback) => respond(callback, (response) => {
      response.emit('data', Buffer.from('<ok/>'));
      response.emit('end');
      response.emit('aborted');
      response.emit('error', new Error('too late'));
    }),
    async () => {
      const client = new SonosClient({ host: '192.168.1.10' });
      assert.strictEqual(await client.request('alarmClock', 'ListAlarms', []), '<ok/>');
    },
  );
});
