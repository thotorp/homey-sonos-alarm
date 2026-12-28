'use strict';

const { extractElement, decodeEntities } = require('./soap');
const { BUZZER_URI } = require('./alarm-clock');

// Sonos favourites live locally in ContentDirectory under FV:2. Each favourite
// carries both fields an alarm needs:
//
//   <res>       → ProgramURI
//   <r:resMD>   → ProgramMetaData
//
// This is the key to music and radio alarms. The metadata block contains a
// service-bound token reference (SA_RINCON…-Token) that cannot be constructed,
// but can be copied verbatim. We never see the credentials themselves: they live
// in the speaker.

const FAVORITES_OBJECT_ID = 'FV:2';
// Sonos playlists are NOT among the favourites. They have their own container
// ("saved queues"), and without it, playlists the user made in the Sonos app
// disappear entirely from the source list.
const PLAYLISTS_OBJECT_ID = 'SQ:';

function parseFavorites(xml) {
  const result = extractElement(xml, 'Result');
  const didl = result ? decodeEntities(result) : (xml || '');

  const favorites = [];
  const items = didl.split('<item ').slice(1);

  for (const raw of items) {
    const item = raw.split('</item>')[0];
    // The title is nested as deep as res and resMD, i.e. one escaping layer below
    // Result. Without this decoding a favourite is called "P4 Rock &amp; Pop" in
    // every list the app shows, and the name is the key the source is looked up by,
    // so the alarm cannot be made by typing the name as it really is.
    const title = decodeEntities(tag(item, 'dc:title'));
    const uri = tag(item, 'res');
    // resMD is double-escaped: it is escaped XML inside an already escaped Result
    // field, so it must be decoded one more step to become valid DIDL.
    const metadata = decodeEntities(tag(item, 'r:resMD'));

    // Favourites without res are containers in Sonos' own radio menu ("Populært nå",
    // "Sonos presenterer"). They cannot be played directly and are no use as alarms.
    if (!title || !uri) continue;

    const decodedUri = decodeEntities(uri);
    favorites.push({
      title,
      uri: decodedUri,
      metadata,
      radio: isRadio(uri),
      service: serviceOf(decodedUri),
    });
  }

  return favorites;
}

function tag(text, name) {
  const match = new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`).exec(text);
  return match ? match[1] : '';
}

// What the favourite plays from, in plain words. "Starred" alone says nothing
// about it being a Spotify playlist, and in a dropdown the service is often the
// only thing that tells the sources apart.
//
// Sonos' own r:description field is NOT to be trusted: the radio stations report
// "myTuner Radio", but a playlist gave "Etter Eletro Is My Life Vip", i.e. a
// repetition of the title as pure noise. The category is therefore derived from
// the URI, which is unambiguous.
// Returns a KEY, not finished text: the app is English with Norwegian as an
// option, so translation happens at display time.
function serviceOf(uri) {
  const text = String(uri || '');

  if (/x-rincon-buzzer/.test(text)) return '';
  if (/spotify/i.test(text)) return 'Spotify';
  if (/apple|itunes/i.test(text)) return 'Apple Music';
  if (/tidal/i.test(text)) return 'Tidal';
  if (/deezer/i.test(text)) return 'Deezer';
  if (isRadio(text)) return 'radio';
  if (/savedqueues/.test(text)) return 'playlist';
  if (/x-sonos-http:|x-file-cifs:|x-rincon-cpcontainer:/.test(text)) return 'music';
  return '';
}

// Only the generic keys are translated. Service names such as Spotify and Tidal
// are proper nouns and stay as they are in every language.
const SERVICE_LABELS = {
  en: { radio: 'radio', music: 'music', playlist: 'Sonos playlist' },
  no: { radio: 'radio', music: 'musikk', playlist: 'Sonos-spilleliste' },
};

function serviceLabel(service, language = 'en') {
  const table = SERVICE_LABELS[language] || SERVICE_LABELS.en;
  return table[service] || service || '';
}

// The name as shown in dropdowns and lists. displayTitle is used when present:
// the built-in chime has a translated display name, while `title` is the
// language-independent key findSourceByTitle looks up and therefore cannot be
// translated.
function describeSource(source, language = 'en') {
  const name = source.displayTitle || source.title;
  const label = serviceLabel(source.service, language);
  return label ? `${name} (${label})` : name;
}

function isRadio(uri) {
  return /^x-sonosapi-stream:|^x-rincon-mp3radio:|^x-sonosapi-radio:/.test(String(uri));
}

// Playlists come as <container>, not <item>, and have no r:resMD. The metadata
// must therefore be built, which works because the content is local: cdudn is the
// fixed RINCON_AssociatedZPUDN, not an account-bound token.
function parsePlaylists(xml) {
  const result = extractElement(xml, 'Result');
  const didl = result ? decodeEntities(result) : (xml || '');

  const playlists = [];
  const containers = didl.split('<container ').slice(1);

  for (const raw of containers) {
    const body = raw.split('</container>')[0];
    const id = /id="([^"]+)"/.exec(raw);
    // Same layering as for the favourites. In addition, playlistMetadata escapes the
    // title again, so without the decoding here it was sent to Sonos double-escaped.
    const title = decodeEntities(tag(body, 'dc:title'));
    const uri = decodeEntities(tag(body, 'res'));

    if (!title || !uri || !id) continue;

    playlists.push({
      title,
      uri,
      metadata: playlistMetadata(id[1], title),
      radio: false,
      service: 'playlist',
    });
  }

  return playlists;
}

function playlistMetadata(id, title) {
  const safe = String(title)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return '<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/"'
    + ' xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"'
    + ' xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/"'
    + ' xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">'
    + `<item id="${id}" parentID="SQ:" restricted="true">`
    + `<dc:title>${safe}</dc:title>`
    + '<upnp:class>object.container.playlistContainer</upnp:class>'
    + '<desc id="cdudn" nameSpace="urn:schemas-rinconnetworks-com:metadata-1-0/">'
    + 'RINCON_AssociatedZPUDN</desc>'
    + '</item></DIDL-Lite>';
}

// The sources the app offers: the built-in chime, the favourites, and the Sonos playlists.
function listSources({ favoritesXml, playlistsXml } = {}, language = 'en') {
  const buzzer = {
    id: 'buzzer',
    // The title is the identity the source is looked up by, so it must be stable
    // regardless of language. English is the app's default.
    title: 'Sonos chime',
    displayTitle: language === 'no' ? 'Sonos-tone' : 'Sonos chime',
    uri: BUZZER_URI,
    metadata: '',
    radio: false,
    service: '',
  };

  const toSource = (entry) => ({
    id: entry.uri,
    title: entry.title,
    uri: entry.uri,
    metadata: entry.metadata,
    radio: entry.radio,
    service: entry.service,
  });

  const favorites = parseFavorites(favoritesXml).map(toSource);
  const playlists = parsePlaylists(playlistsXml).map(toSource);

  // Playlists last: favourites are what people star for quick access, and should
  // be at the top.
  return [buzzer].concat(favorites, playlists);
}

// Also looks up by URI. The settings page identifies an alarm's sound by the
// alarm's own ProgramURI, and for the built-in chime that is "x-rincon-buzzer:0"
// while the source id is "buzzer". Without this, every save of a chime alarm
// failed with "found no sound with that name".
function findSource(sources, id) {
  const wanted = String(id ?? '');
  if (!wanted) return null;

  return (sources || []).find((source) => source.id === wanted)
    || (sources || []).find((source) => source.uri === wanted)
    || null;
}

// Lookup by name, for places where the user types the source instead of picking
// it: device settings can only have static dropdowns, so the favourites list
// cannot fill them.
function findSourceByTitle(sources, title) {
  const wanted = String(title || '').trim().toLowerCase();
  if (!wanted) return sources[0] || null;

  // Empty, "buzzer" and the chime's name in both languages all give the built-in one.
  if (wanted === 'buzzer' || wanted === 'sonos-tone' || wanted === 'sonos chime'
      || wanted === 'sonos-tone (buzzer)') {
    return sources.find((source) => source.id === 'buzzer') || null;
  }

  const exact = sources.find((source) => source.title.toLowerCase() === wanted);
  if (exact) return exact;

  // Partial match, but only when unambiguous. "P" must not give P4 at random.
  const partial = sources.filter((source) => source.title.toLowerCase().includes(wanted));
  return partial.length === 1 ? partial[0] : null;
}

module.exports = {
  FAVORITES_OBJECT_ID,
  PLAYLISTS_OBJECT_ID,
  parseFavorites,
  parsePlaylists,
  listSources,
  findSource,
  findSourceByTitle,
  describeSource,
  serviceLabel,
  serviceOf,
  isRadio,
};

