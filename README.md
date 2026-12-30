# Cockpit Application for LINCOT

This [Cockpit](https://cockpit-project.org/) application manages [LINCOT](https://lincot.rtfd.io), the Linux GPS to TAK gateway: service control, `/etc/default/lincot` configuration, TLS certificates, and journal output in a web UI.

## Installing

Download the `.deb` (Debian, Ubuntu, Raspberry Pi OS) or `.rpm` (Fedora, RHEL, CentOS Stream, Rocky, Alma) package from [GitHub Releases](https://github.com/snstac/cockpit-lincot/releases):

```sh
# Debian & derivatives
sudo apt install ./cockpit-lincot_*_all.deb

# Red Hat & derivatives
sudo dnf install ./cockpit-lincot-*.noarch.rpm
```

Install [LINCOT](https://github.com/snstac/lincot) itself alongside the plugin.

Reload Cockpit — **Edge Position (LINCOT)** appears under Tools.

## Editing LINCOT settings

- The editor supports single-line assignments in `/etc/default/lincot`. It preserves comments, unknown keys, and earlier duplicates. A failed read or ambiguous multiline assignment blocks saving. If the file changes during editing, copy your edits before reloading.
- For gpsd, leave both static coordinates empty. The editor accepts `gpspipe --json -n 12` or `/usr/bin/gpspipe -w -n 12 receiver.local:2947`, including an optional device after the port. Use a record count so gpspipe finishes before `GPS_INFO_TIMEOUT`. Custom shell commands must be managed outside this editor.
- For a fixed position, set both latitude and longitude in decimal degrees. Network CoT transports such as UDP, TCP and TLS need a host and port. Set `COT_STALE` in positive whole seconds.
- TLS uploads need the OpenSSL CLI on the managed host. Select PEM files up to 1 MiB each and enter the key password first if needed. A client certificate and key selected together are checked for a match. This does not establish CA trust or verify expiry.
- Installing replaces the selected files under `/etc/lincot/tls` immediately. Save the configuration separately to persist new paths. If a move fails, check all selected files before restarting: replacement is per file, not a transaction across the whole bundle.

## Building from source

```sh
make                  # build the plugin into dist/
sudo make install     # install to /usr/share/cockpit/lincot
make devel-install    # or: symlink into ~/.local/share/cockpit for development
make deb rpm          # build packages with nfpm
```

## Development

Requires Node.js 22.13 or newer.

```sh
make watch            # rebuild on change
make ci               # unit tests, eslint, stylelint, typecheck, production bundle
npm run test:coverage # unit tests with coverage (CI enforces 90%)
```

After the initial dependency and Cockpit helper download (`make node_modules/.npm-stamp pkg/lib`), the tests run offline. They use in-memory Cockpit files, processes and D-Bus clients, not the host's systemd, GPS receiver, OpenSSL or TAK server.

## The snstac TAK sensor ecosystem

Different sensor, same workflow — pick the gateway for your application; most have a
matching Cockpit plugin for browser-based management:

| Application | Gateway | Cockpit plugin |
|---|---|---|
| Aircraft via ADS-B (1090 MHz / 978 MHz UAT) | [adsbcot](https://github.com/snstac/adsbcot) | [cockpit-adsbcot](https://github.com/snstac/cockpit-adsbcot) |
| Ships & vessels via AIS | [aiscot](https://github.com/snstac/aiscot) | [cockpit-aiscot](https://github.com/snstac/cockpit-aiscot), [cockpit-aiscatcher](https://github.com/snstac/cockpit-aiscatcher) |
| Drone / UAS Remote ID (counter-UAS) | [dronecot](https://github.com/snstac/dronecot) | [cockpit-dronecot](https://github.com/snstac/cockpit-dronecot) |
| Own position via GPS/GNSS | [lincot](https://github.com/snstac/lincot) | [cockpit-lincot](https://github.com/snstac/cockpit-lincot), [cockpit-gps](https://github.com/snstac/cockpit-gps) |
| Radio direction finding (KrakenSDR) | [kraktak](https://github.com/snstac/kraktak) | — |
| APRS amateur radio | [aprscot](https://github.com/snstac/aprscot) | — |
| Weather stations | [windtak](https://github.com/snstac/windtak) | — |
| CoT routing / TAK Server bridging | [charontak](https://github.com/snstac/charontak) | — |

All gateways are built on [PyTAK](https://github.com/snstac/pytak), speak
**Cursor on Target (CoT)** to **ATAK, WinTAK, iTAK, TAK Server, and Mesh SA**, ship as
signed Debian/RPM packages at [snstac.github.io/packages](https://snstac.github.io/packages),
and come pre-installed on [AryaOS](https://github.com/snstac/aryaos), the
situational-awareness OS for Raspberry Pi.
