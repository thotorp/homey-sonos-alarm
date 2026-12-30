'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  isValidHost, resolveHost, resolvePollSeconds, sortHosts, compareHosts,
  DEFAULT_POLL_SECONDS, MIN_POLL_SECONDS, MAX_POLL_SECONDS,
} = require('../lib/speaker-config');

// Enough of Homey's settings API to test the module without Homey.
function fakeSettings(values = {}) {
  return { get: (key) => values[key] };
}

test('accepts valid IPv4 addresses', () => {
  assert.ok(isValidHost('192.168.1.141'));
  assert.ok(isValidHost('  10.0.0.1  '));
});

test('rejects hostnames and invalid addresses', () => {
  for (const value of ['sonos.local', '192.168.1', '999.1.1.1', '', null]) {
    assert.ok(!isValidHost(value), `should have rejected ${value}`);
  }
});

test('uses the address from the settings when it is valid', () => {
  const { host, source } = resolveHost(fakeSettings({ speakerHost: '192.168.1.141' }));
  assert.strictEqual(host, '192.168.1.141');
  assert.strictEqual(source, 'settings');
});

test('falls back to discovery when the address is missing or nonsense', () => {
  for (const value of [undefined, '', 'sonos.local']) {
    const { host, source } = resolveHost(fakeSettings({ speakerHost: value }));
    assert.strictEqual(host, null);
    assert.strictEqual(source, 'discovery');
  }
});

test('poll interval falls back to the default', () => {
  assert.strictEqual(resolvePollSeconds(fakeSettings({})), DEFAULT_POLL_SECONDS);
  assert.strictEqual(resolvePollSeconds(fakeSettings({ pollSeconds: 'tull' })), DEFAULT_POLL_SECONDS);
});

test('null from settings.get gives the default, not the lower limit', () => {
  // Homey returns null for an unset setting, and Number(null) is 0, not NaN. The
  // first run on Homey therefore polled every 30 seconds instead of every 120.
  assert.strictEqual(resolvePollSeconds(fakeSettings({ pollSeconds: null })), DEFAULT_POLL_SECONDS);
  assert.strictEqual(resolvePollSeconds(fakeSettings({ pollSeconds: '' })), DEFAULT_POLL_SECONDS);
  assert.strictEqual(resolvePollSeconds(fakeSettings({ pollSeconds: 0 })), DEFAULT_POLL_SECONDS);
});

test('poll interval is clamped within the limits', () => {
  // The lower limit is there for the sake of Homey: alarms rarely change, and
  // frequent polling is pure load on Homey, which has little RAM to spare.
  assert.strictEqual(resolvePollSeconds(fakeSettings({ pollSeconds: 1 })), MIN_POLL_SECONDS);
  assert.strictEqual(resolvePollSeconds(fakeSettings({ pollSeconds: 99999 })), MAX_POLL_SECONDS);
  assert.strictEqual(resolvePollSeconds(fakeSettings({ pollSeconds: 300 })), 300);
});

test('sorts addresses numerically, not as text', () => {
  // String sorting put .118 before .35, which could make the app pick a bonded sub
  // as its entry point instead of the lowest address.
  assert.deepStrictEqual(
    sortHosts(['192.168.1.118', '192.168.1.35', '192.168.1.62']),
    ['192.168.1.35', '192.168.1.62', '192.168.1.118'],
  );
});

test('sorting does not change the list passed in', () => {
  const hosts = ['192.168.1.118', '192.168.1.35'];
  sortHosts(hosts);
  assert.deepStrictEqual(hosts, ['192.168.1.118', '192.168.1.35']);
});

test('comparison gives 0 for equal addresses', () => {
  assert.strictEqual(compareHosts('10.0.0.1', '10.0.0.1'), 0);
});
