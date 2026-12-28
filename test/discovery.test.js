'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  buildSearchMessage, hostFromLocation, isZonePlayer, SEARCH_TARGET,
} = require('../lib/discovery');
const { SSDP_RESPONSE } = require('./fixtures');

test('M-SEARCH has the fields SSDP requires', () => {
  const message = buildSearchMessage(3);
  assert.ok(message.startsWith('M-SEARCH * HTTP/1.1\r\n'));
  assert.ok(message.includes('MAN: "ssdp:discover"'));
  assert.ok(message.includes(`ST: ${SEARCH_TARGET}`));
  assert.ok(message.includes('MX: 3'));
  // The two trailing CRLFs are not decoration: without them the speakers do not reply.
  assert.ok(message.endsWith('\r\n\r\n'));
});

test('picks the IP out of LOCATION', () => {
  assert.strictEqual(hostFromLocation(SSDP_RESPONSE), '192.168.10.134');
});

test('ignores LOCATION on ports other than 1400', () => {
  const other = 'LOCATION: http://192.168.10.5:8080/desc.xml';
  assert.strictEqual(hostFromLocation(other), null);
});

test('recognises a Sonos reply', () => {
  assert.ok(isZonePlayer(SSDP_RESPONSE));
  assert.ok(!isZonePlayer('SERVER: Some Printer UPnP/1.0'));
});
