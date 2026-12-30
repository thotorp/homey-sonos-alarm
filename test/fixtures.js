'use strict';

// Shaped like the replies Sonos speakers give; ids, addresses and names are made
// up. The shape matters: StartTime comes out while StartLocalTime goes in, and
// ZoneGroupMember stops being self-closing when the speaker has satellites. A
// simplified fixture hides both.

// Local, deliberately independent of lib/soap.js: the fixture must not inherit a
// bug from the module it is used to test.
function escape(xml) {
  return xml
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function envelope(action, service, payload) {
  return '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"'
    + ' s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
    + `<u:${action}Response xmlns:u="urn:schemas-upnp-org:service:${service}">`
    + `${payload}</u:${action}Response></s:Body></s:Envelope>`;
}

const ALARMS_RAW = '<Alarms>'
  + '<Alarm ID="12" StartTime="09:00:00" Duration="02:00:00" Recurrence="WEEKDAYS"'
  + ' Enabled="0" RoomUUID="RINCON_7828CA3A41E201400"'
  + ' ProgramURI="x-rincon-cpcontainer:10062a6cspotify%3aplaylist%3a3kTq9WbLx2RzNf7YpCd4Hv?sid=12&amp;flags=10860&amp;sn=3"'
  + ' ProgramMetaData="" PlayMode="SHUFFLE" Volume="30" IncludeLinkedZones="0"/>'
  + '<Alarm ID="34" StartTime="08:30:00" Duration="02:00:00" Recurrence="DAILY"'
  + ' Enabled="0" RoomUUID="RINCON_7828CA3A41E201400" ProgramURI="x-rincon-buzzer:0"'
  + ' ProgramMetaData="" PlayMode="SHUFFLE" Volume="30" IncludeLinkedZones="0"/>'
  // The container form. Alarms made in the Sonos app on newer firmware look like
  // this; alarms made over UPnP are self-closing. This form used to vanish from the
  // parsing without a trace.
  + '<Alarm ID="1201" StartTime="06:30:00" Duration="02:00:00" Recurrence="DAILY"'
  + ' Enabled="1" RoomUUID="RINCON_48A6B812C90F01400" ProgramURI="x-rincon-buzzer:0"'
  + ' ProgramMetaData="" PlayMode="NORMAL" Volume="25" IncludeLinkedZones="0">'
  + '            <Content type="other" serviceId="buzzer" objectId="0"/>'
  + '</Alarm>'
  + '</Alarms>';

const LIST_ALARMS_RESPONSE = envelope('ListAlarms', 'AlarmClock:1',
  `<CurrentAlarmList>${escape(ALARMS_RAW)}</CurrentAlarmList>`
  + '<CurrentAlarmListVersion>RINCON_7828CA3A41E201400:12</CurrentAlarmListVersion>');

// Three forms a speaker can have in the topology:
//   Soverom: coordinator as a CONTAINER, with satellites (surround + sub)
//   Bad:     stereo pair: two ZoneGroupMember, the second Invisible="1"
//   Stue:    single speaker, self-closing tag
const TOPOLOGY_RAW = '<ZoneGroupState><ZoneGroups>'
  + '<ZoneGroup Coordinator="RINCON_48A6B812C90F01400" ID="RINCON_48A6B812C90F01400:1038265417">'
  + '<ZoneGroupMember UUID="RINCON_48A6B812C90F01400"'
  + ' Location="http://192.168.1.62:1400/xml/device_description.xml" ZoneName="Soverom"'
  + ' Configuration="1" SoftwareVersion="96.1-79270">'
  + '<Satellite UUID="RINCON_7828CA3A41E201400" ZoneName="Soverom" Invisible="1"'
  + ' Location="http://192.168.1.141:1400/xml/device_description.xml"/>'
  + '<Satellite UUID="RINCON_7828CA3A41E601400" ZoneName="Soverom" Invisible="1"'
  + ' Location="http://192.168.1.145:1400/xml/device_description.xml"/>'
  + '<Satellite UUID="RINCON_949F3E5D30B801400" ZoneName="Soverom" Invisible="1"'
  + ' Location="http://192.168.1.118:1400/xml/device_description.xml"/>'
  + '</ZoneGroupMember></ZoneGroup>'
  + '<ZoneGroup Coordinator="RINCON_7828CA6E1F9401400" ID="RINCON_7828CA6E1F9401400:2">'
  + '<ZoneGroupMember UUID="RINCON_7828CA6E1F9401400" ZoneName="Bad"/>'
  + '<ZoneGroupMember UUID="RINCON_7828CA6E2A3801400" ZoneName="Bad" Invisible="1"/>'
  + '</ZoneGroup>'
  + '<ZoneGroup Coordinator="RINCON_74CA602B7D1101400" ID="RINCON_74CA602B7D1101400:3">'
  + '<ZoneGroupMember UUID="RINCON_74CA602B7D1101400" ZoneName="Stue"/>'
  + '</ZoneGroup>'
  + '</ZoneGroups></ZoneGroupState>';

const ZONE_GROUP_STATE = envelope('GetZoneGroupState', 'ZoneGroupTopology:1',
  `<ZoneGroupState>${escape(TOPOLOGY_RAW)}</ZoneGroupState>`);

// Favourites. The escaping is in two layers, just as Sonos sends it: the DIDL is
// escaped inside <Result>, and r:resMD is escaped again inside the DIDL. Decode
// only one layer and the alarm gets unusable metadata.
const FAVORITES_DIDL = '<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/"'
  + ' xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"'
  + ' xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/"'
  + ' xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">'
  // Radio station: the simple kind, service-bound but not personal.
  + '<item id="FV:2/13" parentID="FV:2" restricted="false">'
  + '<dc:title>NRK mP3</dc:title>'
  + '<upnp:class>object.itemobject.item.sonos-favorite</upnp:class>'
  + '<res protocolInfo="x-sonosapi-stream:*:*:*">'
  + 'x-sonosapi-stream:r%3a401782?sid=268&amp;flags=8232&amp;sn=21</res>'
  + '<r:type>instantPlay</r:type>'
  + '<r:resMD>&lt;DIDL-Lite xmlns=&quot;urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/&quot;&gt;'
  + '&lt;item id=&quot;10092028r%3a401782&quot; restricted=&quot;true&quot;&gt;'
  + '&lt;dc:title&gt;NRK mP3&lt;/dc:title&gt;'
  + '&lt;upnp:class&gt;object.item.audioItem.audioBroadcast&lt;/upnp:class&gt;'
  + '&lt;desc id=&quot;cdudn&quot;&gt;SA_RINCON68615_X_#Svc68615-3b9e72c4-Token&lt;/desc&gt;'
  + '&lt;/item&gt;&lt;/DIDL-Lite&gt;</r:resMD></item>'
  // Spotify playlist: account-bound.
  + '<item id="FV:2/20" parentID="FV:2" restricted="false">'
  + '<dc:title>Morning mix</dc:title>'
  + '<upnp:class>object.itemobject.item.sonos-favorite</upnp:class>'
  + '<res protocolInfo="x-rincon-cpcontainer:*:*:*">'
  + 'x-rincon-cpcontainer:1006286cspotify%3Aplaylist%3A3kTq9WbLx2RzNf7YpCd4Hv'
  + '?sid=12&amp;flags=10348&amp;sn=3</res>'
  + '<r:resMD>&lt;DIDL-Lite&gt;&lt;item&gt;&lt;dc:title&gt;Morning mix&lt;/dc:title&gt;'
  + '&lt;/item&gt;&lt;/DIDL-Lite&gt;</r:resMD></item>'
  // Container in Sonos' own radio menu: no <res>, cannot be used as an alarm.
  + '<item id="FV:2/1" parentID="FV:2" restricted="false">'
  + '<dc:title>Populært nå</dc:title>'
  + '<upnp:class>object.itemobject.item.sonos-favorite</upnp:class></item>'
  + '</DIDL-Lite>';

const BROWSE_FAVORITES_RESPONSE = envelope('Browse', 'ContentDirectory:1',
  `<Result>${escape(FAVORITES_DIDL)}</Result>`
  + '<NumberReturned>3</NumberReturned><TotalMatches>3</TotalMatches>'
  + '<UpdateID>25</UpdateID>');

// Sonos playlists, from the container "SQ:". They come as <container>, not
// <item>, and have no r:resMD: the metadata has to be built.
const PLAYLISTS_DIDL = '<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/"'
  + ' xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"'
  + ' xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/"'
  + ' xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">'
  + '<container id="SQ:0" parentID="SQ:" restricted="true">'
  + '<dc:title>Weekend</dc:title>'
  + '<upnp:class>object.container.playlistContainer</upnp:class>'
  + '<res protocolInfo="file:*:audio/mpegurl:*">'
  + 'file:///jffs/settings/savedqueues.rsq#0</res>'
  + '</container></DIDL-Lite>';

const BROWSE_PLAYLISTS_RESPONSE = envelope('Browse', 'ContentDirectory:1',
  `<Result>${escape(PLAYLISTS_DIDL)}</Result>`
  + '<NumberReturned>1</NumberReturned><TotalMatches>1</TotalMatches>'
  + '<UpdateID>3</UpdateID>');

const FAULT_402 ='<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">'
  + '<s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring>'
  + '<detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0">'
  + '<errorCode>402</errorCode></UPnPError></detail></s:Fault></s:Body></s:Envelope>';

const SSDP_RESPONSE = [
  'HTTP/1.1 200 OK',
  'CACHE-CONTROL: max-age = 1800',
  'LOCATION: http://192.168.1.141:1400/xml/device_description.xml',
  'SERVER: Linux UPnP/1.0 Sonos/85.1-46270',
  'ST: urn:schemas-upnp-org:device:ZonePlayer:1',
  '', '',
].join('\r\n');

module.exports = {
  LIST_ALARMS_RESPONSE,
  ZONE_GROUP_STATE,
  BROWSE_FAVORITES_RESPONSE,
  BROWSE_PLAYLISTS_RESPONSE,
  FAULT_402,
  SSDP_RESPONSE,
};
