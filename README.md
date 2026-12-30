# Sonos Alarms for Homey

<p align="center">
  <img src="docs/images/overview.png" alt="Sonos Alarms for Homey: Homey talks directly to the speakers over the local network" width="100%">
</p>

<p>
  <a href="https://homey.app/"><img src="docs/images/badge-homey.svg" alt="Homey: Pro app"></a>
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fthotorp%2Fhomey-sonos-alarm%2Fmain%2Fapp.json&query=%24.version&label=version&color=2ea44f" alt="App version">
  <img src="https://img.shields.io/badge/Homey%20Pro-%E2%89%A5%2012.2.0-475569" alt="Requires Homey Pro 12.2.0 or newer">
  <img src="https://img.shields.io/badge/Sonos-local%20network-000000?logo=sonos&logoColor=white" alt="Sonos: local network">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
</p>

**[What it can do](#what-it-can-and-cannot-do)** · **[Setup](#setup)** · **[Screenshots](#screenshots)** · **[Flow cards](#flow-cards)** · **[How it works](#how-it-works)** · **[Development](#development)**

**Sonos Alarms for Homey** controls the alarms on your Sonos speakers from Flows: set the time,
volume and repeat days, or turn an alarm on or off entirely.

> [!NOTE]
> No Sonos account, login or cloud access is involved. The alarms live in the speakers
> themselves, so they keep working even when Homey is down.

## Highlights

- **Change an alarm from a Flow.** Time, volume and repeat days.
- **On and off.** One alarm, one room or the whole house.
- **New alarms.** Create a buzzer alarm, or reuse the source of an existing music alarm.
- **Found automatically.** The app finds your speakers, and every alarm in the Sonos app
  shows up as a device.

## What it can and cannot do

| | |
|---|---|
| Enable / disable an alarm | yes |
| Change time, volume, repeat days | yes |
| Create a buzzer alarm from scratch | yes (`x-rincon-buzzer:0` needs no metadata) |
| Create a music alarm from scratch | no, the source is bound to your streaming account |
| Reuse an existing music alarm's source | yes |

Music alarms carry a `ProgramMetaData` blob containing an account-bound token
reference. It cannot be constructed, only copied from an alarm or favourite that
already exists. So: create the alarm once in the Sonos app, then let Homey drive
its schedule.

## Setup

1. Install the app and add a device. It finds your speakers over SSDP.
2. Every alarm that already exists in the Sonos app shows up as a device.
3. If discovery finds nothing (some VLAN setups drop multicast), enter a
   speaker's IP address manually in the app settings.

## Screenshots

<p align="center">
  <a href="docs/screenshots/find-speakers.png"><img src="docs/screenshots/find-speakers.png" alt="Finding the speakers on the local network" width="200"></a>
  <a href="docs/screenshots/new-alarm.png"><img src="docs/screenshots/new-alarm.png" alt="Creating an alarm: room, sound, time, days and volume" width="200"></a>
  <a href="docs/screenshots/device.png"><img src="docs/screenshots/device.png" alt="A room device showing the next alarm and a summary" width="200"></a>
  <a href="docs/screenshots/settings.png"><img src="docs/screenshots/settings.png" alt="Editing an alarm from the device settings" width="200"></a>
</p>

## Flow cards

| Type | Card |
| --- | --- |
| Condition | The alarm is / is not enabled |
| Action | Set the alarm time, Set the alarm volume |
| Action | Set how the alarm repeats, Set the alarm days |
| Action | Create an alarm |
| Action | Turn on or off all alarms in this room, or in every room |
| Action | Delete all alarms in this room, or in every room |

## How it works

Sonos speakers expose a local UPnP service called `AlarmClock` on port 1400.
Alarms live in the speakers themselves, so they keep working even when Homey is
down. This app talks to that service directly over the local network.

**No Sonos account, login, or cloud access is involved.** Sonos' official cloud
Control API has no alarm endpoints at all, so the local service is the only way
to reach them. A side effect worth knowing: the UPnP interface has no
authentication, so anyone on your network can change these alarms. That is
Sonos' design, not this app's, but it is an argument for keeping guest Wi-Fi on
a separate VLAN.

## Development

```bash
npm test
homey app validate --level publish
homey app run --remote
```

`--remote` runs the app on the Homey itself, which is what puts it on the same
network as the speakers. Running it locally in Docker breaks SSDP discovery.

Version history is in [.homeychangelog.json](.homeychangelog.json).

## Disclaimer

This is a community project. It is not made by, affiliated with or endorsed by Sonos.
Product names and logos belong to their owners and are used only to show what the app
works with. The Homey logo is a trademark of Athom B.V.

## License

MIT, see [LICENSE](LICENSE).
