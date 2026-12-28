'use strict';

const dgram = require('dgram');

// SSDP works here because the app runs on Homey Pro, which is on the same LAN as
// the speakers. Run the app in Docker on a PC instead and multicast becomes
// unreliable and this scan finds nothing: use a manual address then.

const MULTICAST_ADDRESS = '239.255.255.250';
const MULTICAST_PORT = 1900;
const SEARCH_TARGET = 'urn:schemas-upnp-org:device:ZonePlayer:1';

function buildSearchMessage(mx) {
  return [
    'M-SEARCH * HTTP/1.1',
    `HOST: ${MULTICAST_ADDRESS}:${MULTICAST_PORT}`,
    'MAN: "ssdp:discover"',
    `MX: ${mx}`,
    `ST: ${SEARCH_TARGET}`,
    '', '',
  ].join('\r\n');
}

// LOCATION looks like http://<speaker-ip>:1400/xml/device_description.xml
function hostFromLocation(message) {
  const match = /LOCATION:\s*http:\/\/([\d.]+):1400\//i.exec(message);
  return match ? match[1] : null;
}

function isZonePlayer(message) {
  return /ZonePlayer/i.test(message) || /Sonos/i.test(message);
}

async function discoverSpeakers({ durationMs = 5000, log = () => {} } = {}) {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const hosts = new Set();

  return new Promise((resolve, reject) => {
    let settled = false;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // close() throws if the socket is already down, and that happens in exactly the
      // error path where we least want a new error on top of the first one.
      try { socket.close(); } catch (ignored) { /* already closed */ }
      if (error) reject(error);
      else resolve([...hosts]);
    };

    const timer = setTimeout(() => finish(null), durationMs);

    socket.on('error', finish);

    socket.on('message', (buffer) => {
      const message = buffer.toString('utf8');
      if (!isZonePlayer(message)) return;
      const host = hostFromLocation(message);
      if (host && !hosts.has(host)) {
        hosts.add(host);
        log(`Found Sonos speaker at ${host}`);
      }
    });

    socket.bind(() => {
      // MX must be smaller than our time window, otherwise the slowest speakers can
      // reply after we have given up.
      const mx = Math.max(1, Math.floor(durationMs / 1000) - 1);
      const message = Buffer.from(buildSearchMessage(mx));
      socket.send(message, 0, message.length, MULTICAST_PORT, MULTICAST_ADDRESS, (error) => {
        if (error) finish(error);
      });
    });
  });
}

module.exports = {
  discoverSpeakers,
  buildSearchMessage,
  hostFromLocation,
  isZonePlayer,
  SEARCH_TARGET,
};
