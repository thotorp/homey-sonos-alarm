'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  parseFavorites, parsePlaylists, listSources, findSource, findSourceByTitle, isRadio,
  serviceOf, describeSource,
} = require('../lib/favorites');
const { BUZZER_URI } = require('../lib/alarm-clock');
const { BROWSE_FAVORITES_RESPONSE, BROWSE_PLAYLISTS_RESPONSE } = require('./fixtures');

// The source list is built from two calls. The helper keeps the tests readable.
const allSources = (language = 'no') => listSources({
  favoritesXml: BROWSE_FAVORITES_RESPONSE,
  playlistsXml: BROWSE_PLAYLISTS_RESPONSE,
}, language);

test('reads the favourites that can be played', () => {
  const favorites = parseFavorites(BROWSE_FAVORITES_RESPONSE);
  assert.deepStrictEqual(favorites.map((f) => f.title), ['NRK mP3', 'Morning mix']);
});

test('skips favourites without a playable source', () => {
  // "Populært nå" is a container in Sonos' radio menu without <res>. Offered as an
  // alarm source, it makes an alarm that never makes a sound.
  const titles = parseFavorites(BROWSE_FAVORITES_RESPONSE).map((f) => f.title);
  assert.ok(!titles.includes('Populært nå'));
});

test('decodes the URI one layer, so the ampersands become real', () => {
  const radio = parseFavorites(BROWSE_FAVORITES_RESPONSE)[0];
  assert.ok(radio.uri.includes('&flags=8232'));
  assert.ok(!radio.uri.includes('&amp;'));
});

test('decodes resMD two layers, so the metadata becomes valid DIDL', () => {
  // This is the layering that is easy to get wrong: resMD is escaped inside an
  // already escaped Result. Decode only one layer and the alarm gets a string full
  // of &lt; and Sonos rejects it.
  const radio = parseFavorites(BROWSE_FAVORITES_RESPONSE)[0];
  assert.ok(radio.metadata.startsWith('<DIDL-Lite'));
  assert.ok(radio.metadata.includes('<dc:title>NRK mP3</dc:title>'));
  assert.ok(radio.metadata.includes('SA_RINCON68615_X_#Svc68615-3b9e72c4-Token'));
  assert.ok(!radio.metadata.includes('&lt;'));
});

test('tells radio from playlist', () => {
  const [radio, playlist] = parseFavorites(BROWSE_FAVORITES_RESPONSE);
  assert.strictEqual(radio.radio, true);
  assert.strictEqual(playlist.radio, false);
});

test('isRadio covers the forms Sonos uses', () => {
  assert.ok(isRadio('x-sonosapi-stream:r%3a401782?sid=268'));
  assert.ok(isRadio('x-rincon-mp3radio://stream.example/live'));
  assert.ok(!isRadio(BUZZER_URI));
  assert.ok(!isRadio('x-rincon-cpcontainer:1006286cspotify'));
});

test('the source list has the built-in chime first', () => {
  const sources = allSources();
  assert.strictEqual(sources[0].id, 'buzzer');
  assert.strictEqual(sources[0].uri, BUZZER_URI);
  assert.strictEqual(sources[0].metadata, '');
  assert.strictEqual(sources[0].title, 'Sonos chime');
});

test('sources can be looked up by id', () => {
  const sources = allSources();
  const radio = findSource(sources, sources[1].id);
  assert.strictEqual(radio.title, 'NRK mP3');
  assert.strictEqual(findSource(sources, 'finnes-ikke'), null);
});

test('marks Spotify playlists as Spotify', () => {
  // "Morning mix" alone says nothing about where the music comes from.
  const sources = allSources();
  const starred = sources.find((source) => source.title === 'Morning mix');
  assert.strictEqual(starred.service, 'Spotify');
  assert.strictEqual(describeSource(starred), 'Morning mix (Spotify)');
});

test('marks radio stations as radio', () => {
  const sources = allSources();
  const radio = sources.find((source) => source.title === 'NRK mP3');
  assert.strictEqual(describeSource(radio), 'NRK mP3 (radio)');
});

test('generic labels are translated, proper nouns stay', () => {
  // The app is English with Norwegian as an option. "Spotify" is a proper noun and
  // should look the same in both languages; "playlist" is a category and is translated.
  const sources = allSources();
  const playlist = sources.find((source) => source.title === 'Weekend');
  const starred = sources.find((source) => source.title === 'Morning mix');
  assert.strictEqual(describeSource(playlist, 'en'), 'Weekend (Sonos playlist)');
  assert.strictEqual(describeSource(playlist, 'no'), 'Weekend (Sonos-spilleliste)');
  assert.strictEqual(describeSource(starred, 'en'), 'Morning mix (Spotify)');
  assert.strictEqual(describeSource(starred, 'no'), 'Morning mix (Spotify)');
});

test('the built-in chime gets no service label', () => {
  const sources = allSources();
  assert.strictEqual(sources[0].service, '');
  // No parenthesised service: the built-in chime does not come from one.
  assert.ok(!describeSource(sources[0]).includes('('));
});

test('the chime is shown in the chosen language, but looked up by the fixed name', () => {
  // displayTitle is the display name; title is the key findSourceByTitle uses and
  // must be the same in every language, otherwise a stored setting would stop
  // working the moment the user changed language.
  const { listSources } = require('../lib/favorites');
  const norwegian = listSources({ favoritesXml: '', playlistsXml: '' }, 'no')[0];
  const english = listSources({ favoritesXml: '', playlistsXml: '' }, 'en')[0];

  assert.strictEqual(norwegian.title, 'Sonos chime');
  assert.strictEqual(english.title, 'Sonos chime');
  assert.strictEqual(describeSource(norwegian, 'no'), 'Sonos-tone');
  assert.strictEqual(describeSource(english, 'en'), 'Sonos chime');
});

// The escaping is in two layers: the DIDL is escaped inside <Result>, and the
// characters in the DIDL itself are escaped there again. A favourite NAMED
// "P4 Rock & Pop" therefore appears as "P4 Rock &amp;amp; Pop" in the speaker's reply.
function browseResponse(inner) {
  const escaped = inner
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<s:Envelope><s:Body><u:BrowseResponse><Result>${escaped}</Result>`
    + '</u:BrowseResponse></s:Body></s:Envelope>';
}

test('an ampersand in a favourite name comes all the way through', () => {
  // The name is the key the source is looked up by. Without the decoding the
  // favourite was "P4 Rock &amp; Pop" in every list, and typing the real name gave no match.
  const xml = browseResponse(
    '<DIDL-Lite><item id="FV:2/1"><dc:title>P4 Rock &amp; Pop</dc:title>'
    + '<res>x-sonosapi-stream:s1234?sid=254</res>'
    + '<r:resMD>&lt;DIDL-Lite&gt;&lt;item&gt;&lt;/item&gt;&lt;/DIDL-Lite&gt;</r:resMD>'
    + '</item></DIDL-Lite>',
  );

  const [favorite] = parseFavorites(xml);
  assert.strictEqual(favorite.title, 'P4 Rock & Pop');

  const sources = listSources({ favoritesXml: xml, playlistsXml: '' }, 'en');
  assert.strictEqual(findSourceByTitle(sources, 'P4 Rock & Pop').uri, 'x-sonosapi-stream:s1234?sid=254');
  assert.strictEqual(describeSource(sources[1], 'en'), 'P4 Rock & Pop (radio)');
});

test('an ampersand in a playlist name is not double-escaped in the metadata', () => {
  // playlistMetadata escapes the title again. Without decoding first,
  // "Chill & Relax" was sent to Sonos as "Chill &amp;amp; Relax".
  const xml = browseResponse(
    '<DIDL-Lite><container id="SQ:12"><dc:title>Chill &amp; Relax</dc:title>'
    + '<res>file:///jffs/settings/savedqueues.rsq#12</res></container></DIDL-Lite>',
  );

  const [playlist] = parsePlaylists(xml);
  assert.strictEqual(playlist.title, 'Chill & Relax');
  assert.ok(playlist.metadata.includes('<dc:title>Chill &amp; Relax</dc:title>'));
  assert.ok(!playlist.metadata.includes('&amp;amp;'));
});

test('a source can be looked up both by id and by URI', () => {
  // The settings page knows the alarm's sound as its ProgramURI. For the built-in
  // chime that is "x-rincon-buzzer:0", while the source id is "buzzer": without
  // lookup by URI, every save of a chime alarm failed.
  const sources = listSources({ favoritesXml: '', playlistsXml: '' }, 'en');

  assert.strictEqual(findSource(sources, 'buzzer').id, 'buzzer');
  assert.strictEqual(findSource(sources, 'x-rincon-buzzer:0').id, 'buzzer');
  assert.strictEqual(findSource(sources, 'finnes-ikke'), null);
  assert.strictEqual(findSource(sources, ''), null);
});

test('the category is derived from the URI, not from the Sonos description', () => {
  // r:description is unreliable: radio stations gave "myTuner Radio", while a
  // playlist gave "My Playlist", the title repeated as noise.
  assert.strictEqual(serviceOf('x-rincon-cpcontainer:1006spotify%3Aplaylist%3Ax'), 'Spotify');
  assert.strictEqual(serviceOf('x-sonosapi-stream:r%3a401782?sid=268'), 'radio');
  assert.strictEqual(serviceOf('x-sonos-http:track%3a218403967.mp3?sid=160'), 'music');
  assert.strictEqual(serviceOf('x-rincon-buzzer:0'), '');
});

test('finds a source by name, regardless of case', () => {
  const sources = allSources();
  assert.strictEqual(findSourceByTitle(sources, 'nrk mp3').title, 'NRK mP3');
  assert.strictEqual(findSourceByTitle(sources, '  NRK mP3 ').title, 'NRK mP3');
});

test('empty text and "Sonos-tone" give the built-in chime', () => {
  const sources = allSources();
  assert.strictEqual(findSourceByTitle(sources, '').id, 'buzzer');
  assert.strictEqual(findSourceByTitle(sources, 'Sonos-tone').id, 'buzzer');
  assert.strictEqual(findSourceByTitle(sources, 'buzzer').id, 'buzzer');
});

test('a partial match is accepted only when unambiguous', () => {
  const sources = allSources();
  assert.strictEqual(findSourceByTitle(sources, 'NRK').title, 'NRK mP3');
  // "r" is in both NRK mP3 and Morning mix: it must refuse to guess.
  assert.strictEqual(findSourceByTitle(sources, 'r'), null);
});

test('an unknown name gives null instead of a random source', () => {
  const sources = allSources();
  assert.strictEqual(findSourceByTitle(sources, 'NRK P13'), null);
});

test('an empty reply gives only the built-in chime', () => {
  const sources = listSources({ favoritesXml: '<Result></Result>', playlistsXml: '' }, 'no');
  assert.strictEqual(sources.length, 1);
  assert.strictEqual(sources[0].id, 'buzzer');
});

test('Sonos playlists are included, not just favourites', () => {
  // Sonos playlists are in SQ: and not among the favourites, so they used to be missing
  // from the source list entirely.
  const playlist = allSources().find((source) => source.title === 'Weekend');
  assert.ok(playlist, 'Weekend should be a source');
  assert.strictEqual(playlist.uri, 'file:///jffs/settings/savedqueues.rsq#0');
  assert.strictEqual(playlist.service, 'playlist');
});

test('the playlist metadata is built as valid DIDL', () => {
  // Playlists have no r:resMD, but the content is local: cdudn is the fixed
  // RINCON_AssociatedZPUDN, not an account-bound token. So it can be built.
  const playlist = allSources().find((source) => source.title === 'Weekend');
  assert.ok(playlist.metadata.startsWith('<DIDL-Lite'));
  assert.ok(playlist.metadata.includes('<dc:title>Weekend</dc:title>'));
  assert.ok(playlist.metadata.includes('object.container.playlistContainer'));
  assert.ok(playlist.metadata.includes('RINCON_AssociatedZPUDN'));
});

test('playlists come after the favourites', () => {
  const titles = allSources().map((source) => source.title);
  assert.ok(titles.indexOf('Weekend') > titles.indexOf('Morning mix'));
});
