'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  buildEnvelope, soapAction, parseFault, hasFault, escapeXml, decodeEntities, parseAttributes,
} = require('../lib/soap');
const { FAULT_402 } = require('./fixtures');

test('builds an envelope with the arguments in the given order', () => {
  const xml = buildEnvelope('AlarmClock:1', 'UpdateAlarm', [
    ['ID', '575'],
    ['StartLocalTime', '07:30:00'],
  ]);
  assert.ok(xml.indexOf('<ID>575</ID>') < xml.indexOf('<StartLocalTime>07:30:00</StartLocalTime>'));
  assert.ok(xml.includes('xmlns:u="urn:schemas-upnp-org:service:AlarmClock:1"'));
});

test('the SOAPACTION header has the right form', () => {
  assert.strictEqual(
    soapAction('AlarmClock:1', 'ListAlarms'),
    '"urn:schemas-upnp-org:service:AlarmClock:1#ListAlarms"',
  );
});

test('escapes argument values', () => {
  const xml = buildEnvelope('AlarmClock:1', 'CreateAlarm', [['ProgramURI', 'a&b<c']]);
  assert.ok(xml.includes('a&amp;b&lt;c'));
});

test('reads the UPnP error code from a 500 response', () => {
  const fault = parseFault(FAULT_402);
  assert.strictEqual(fault.code, 402);
  assert.match(fault.message, /argument/i);
});

test('gives null when there is no error in the reply', () => {
  assert.strictEqual(parseFault('<Envelope>all good</Envelope>'), null);
  assert.strictEqual(parseFault(''), null);
});

test('decodes entities without breaking double escaping', () => {
  assert.strictEqual(decodeEntities('&amp;lt;'), '&lt;');
  assert.strictEqual(decodeEntities('a &amp; b'), 'a & b');
  assert.strictEqual(decodeEntities('&quot;x&quot;'), '"x"');
});

test('escape and decode are inverses', () => {
  const original = `a&b<c>d"e'f`;
  assert.strictEqual(decodeEntities(escapeXml(original)), original);
});

test('picks attributes out of a tag', () => {
  const attributes = parseAttributes(' ID="12" Enabled="1" ZoneName="Stue &amp; kjøkken"');
  assert.strictEqual(attributes.ID, '12');
  assert.strictEqual(attributes.Enabled, '1');
  assert.strictEqual(attributes.ZoneName, 'Stue & kjøkken');
});

test('decodes numeric references in both forms', () => {
  // Sonos uses decimal, but titles passed on from a streaming service also show up
  // as hexadecimal.
  assert.strictEqual(decodeEntities('Rock &#38; Roll'), 'Rock & Roll');
  assert.strictEqual(decodeEntities('Rock &#x26; Roll'), 'Rock & Roll');
  assert.strictEqual(decodeEntities('It&#x2019;s'), 'It’s');
  assert.strictEqual(decodeEntities('It&#X2019;s'), 'It’s');
});

test('characters above 0xFFFF survive decoding', () => {
  // fromCharCode cut an emoji down to one wrong character. The name is the key the
  // alarm source is looked up by, so a broken name makes the playlist unselectable.
  assert.strictEqual(decodeEntities('Morgen &#128512;'), 'Morgen \u{1F600}');
  assert.strictEqual(decodeEntities('Morgen &#x1F600;'), 'Morgen \u{1F600}');
  assert.strictEqual([...decodeEntities('&#128512;')].length, 1);
});

test('an invalid numeric reference is left as is instead of throwing', () => {
  assert.strictEqual(decodeEntities('&#1114112;'), '&#1114112;');
  assert.strictEqual(decodeEntities('&#x110000;'), '&#x110000;');
});

test('all characters that must be escaped survive a round trip through the envelope', () => {
  const nasty = `Tor & Kari <"Morgen"> 'sang' — æøå 日本語 \u{1F600}`;
  const xml = buildEnvelope('AlarmClock:1', 'CreateAlarm', [['ProgramMetaData', nasty]]);

  // No raw metacharacters left inside the value: the envelope would then be invalid XML.
  const value = /<ProgramMetaData>([\s\S]*)<\/ProgramMetaData>/.exec(xml)[1];
  assert.ok(!/[<>]/.test(value));
  assert.ok(!/&(?!amp;|lt;|gt;|quot;|apos;)/.test(value));
  assert.strictEqual(decodeEntities(value), nasty);
});

test('an already escaped DIDL blob is double-escaped and comes back whole', () => {
  // This is what ProgramMetaData looks like for a music alarm: XML inside an XML attribute.
  const didl = '<DIDL-Lite xmlns="urn:x"><item id="a&amp;b"><dc:title>P4</dc:title></item></DIDL-Lite>';
  const xml = buildEnvelope('AlarmClock:1', 'CreateAlarm', [['ProgramMetaData', didl]]);
  const value = /<ProgramMetaData>([\s\S]*)<\/ProgramMetaData>/.exec(xml)[1];

  assert.ok(!value.includes('<DIDL-Lite'));
  assert.strictEqual(decodeEntities(value), didl);
});

test('recognises a fault body regardless of status code', () => {
  assert.strictEqual(hasFault(FAULT_402), true);
  assert.strictEqual(hasFault('<s:Envelope><s:Body><s:Fault><faultcode>s:Client'
    + '</faultcode></s:Fault></s:Body></s:Envelope>'), true);
  // The prefix varies with who answers.
  assert.strictEqual(hasFault('<SOAP-ENV:Fault><detail/></SOAP-ENV:Fault>'), true);
  assert.strictEqual(hasFault('<Fault/>'), false);
});

test('an ordinary reply is not treated as an error', () => {
  assert.strictEqual(hasFault('<u:ListAlarmsResponse><CurrentAlarmList/></u:ListAlarmsResponse>'), false);
  assert.strictEqual(hasFault(''), false);
  assert.strictEqual(hasFault(null), false);
  // The word "Fault" in a free-text value must not trigger anything.
  assert.strictEqual(hasFault('<CurrentAlarmList>Default playlist</CurrentAlarmList>'), false);
});
