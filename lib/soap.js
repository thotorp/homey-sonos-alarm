'use strict';

// Sonos answers with UPnP SOAP. Everything here is pure string handling so that it
// can be tested with no speaker nearby.

const ENTITIES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
};

// Numeric references in both forms. Sonos mostly uses decimal, but titles passed
// on from a streaming service also show up as hexadecimal ("&#x2019;" for an
// apostrophe).
//
// fromCodePoint, not fromCharCode: a character above 0xFFFF (an emoji in a
// playlist name is the usual case) would be cut down to one wrong character by
// fromCharCode, and the name is the key the alarm source is looked up by.
const NUMERIC_ENTITY = /&#(?:[xX]([0-9a-fA-F]+)|(\d+));/g;

function decodeNumericEntity(match, hex, decimal) {
  const code = hex ? parseInt(hex, 16) : Number(decimal);
  // Invalid values are left as they are. A string like "&#999999;" is not ours
  // to interpret, and fromCodePoint would throw on it.
  if (!Number.isInteger(code) || code < 0 || code > 0x10FFFF) return match;
  return String.fromCodePoint(code);
}

function decodeEntities(value) {
  if (typeof value !== 'string') return '';
  // The ampersand must be decoded last, otherwise "&amp;lt;" becomes "<" instead of "&lt;".
  return value
    .replace(/&(lt|gt|quot|apos);/g, (match) => ENTITIES[match])
    .replace(NUMERIC_ENTITY, decodeNumericEntity)
    .replace(/&amp;/g, '&');
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// The arguments are sent in the order the SCPD gives. Sonos is strict about this.
function buildEnvelope(service, action, args = []) {
  const body = args
    .map(([name, value]) => `<${name}>${escapeXml(value)}</${name}>`)
    .join('');

  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"'
    + ' s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
    + `<s:Body><u:${action} xmlns:u="urn:schemas-upnp-org:service:${service}">`
    + `${body}</u:${action}></s:Body></s:Envelope>`;
}

function soapAction(service, action) {
  return `"urn:schemas-upnp-org:service:${service}#${action}"`;
}

// Sonos answers with HTTP 500 and a UPnP error code in the body. The code is the
// only useful part: the error text is usually empty.
// English: lib/ has no access to homey.__(), and these strings reach the user
// through the settings page and the pairing window. English is mandatory in the
// App Store, so a Norwegian fragment in the middle of an English error message is
// a violation.
const UPNP_ERRORS = {
  401: 'Unknown action',
  402: 'Invalid arguments',
  501: 'The action failed',
  600: 'Argument out of range',
  701: 'Invalid alarm ID',
  // Confirmed against real speakers 2026-08-16: Sonos rejects a new alarm when the
  // room already has one at the same start time, whatever the days and sound source.
  801: 'An alarm already exists at that time in this room',
};

function parseFault(xml) {
  const code = /<errorCode>(\d+)<\/errorCode>/.exec(xml || '');
  if (!code) return null;
  const number = Number(code[1]);
  return {
    code: number,
    message: UPNP_ERRORS[number] || `UPnP error ${number}`,
  };
}

// A fault body is recognised regardless of the status code. Sonos normally
// answers HTTP 500 to a UPnP error, but that is nothing we can rely on: something
// in between on the network (a proxy, a portal, an error page) can deliver the
// same body with 200. Read as success, a write that never reached the speaker
// looks successful, and for an alarm that is the dangerous way to be wrong.
//
// The prefix on the Fault element varies with who answers, so it is matched loosely.
function hasFault(xml) {
  const text = xml || '';
  return /<(?:[\w.-]+:)?Fault[\s>]/.test(text) || /<errorCode>\d+<\/errorCode>/.test(text);
}

// Gets the content of a single element, e.g. <CurrentAlarmList>...</CurrentAlarmList>.
function extractElement(xml, name) {
  const match = new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`).exec(xml || '');
  return match ? match[1] : null;
}

// Attributes from a self-closing tag. The values are always in double quotes in
// Sonos' replies, so a simple expression is enough.
function parseAttributes(tag) {
  const attributes = {};
  const pattern = /([A-Za-z_][\w:.-]*)="([^"]*)"/g;
  let match = pattern.exec(tag);
  while (match) {
    attributes[match[1]] = decodeEntities(match[2]);
    match = pattern.exec(tag);
  }
  return attributes;
}

module.exports = {
  decodeEntities,
  escapeXml,
  buildEnvelope,
  soapAction,
  parseFault,
  hasFault,
  extractElement,
  parseAttributes,
  UPNP_ERRORS,
};
