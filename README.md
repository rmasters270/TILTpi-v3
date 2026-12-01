# TILTpi-v3 — Tilt Pi (Node.js + React)

Port of the Node-RED Tilt Pi (`legacy/flow.json`) to plain Node.js and React, with Bluetooth
scanning done in JavaScript (noble) instead of the Python `aioblescan` process.

- `server/` – backend: BLE scanning, processing, cloud + CSV logging, system controls,
  legacy-compatible HTTP endpoints (`/tiltscan`, `/macid/:mac`, `/data/:file`, `/log.csv`), WebSocket for the UI.
- `web/` – React dashboard served at `http://<pi>:1880/ui` (look and layout of the old dashboard).
- `docs/LEGACY_BEHAVIOR.md` – **the parity contract**: everything the old flow did, and every
  deliberate change. Read this before changing behavior.
- `docs/DOCKER_SUPPORT.md` – implementation guide for Docker support.
- `legacy/` – the original flow and SETUP page, used by the parity tests.
- `deploy/` – systemd service, install and self-update scripts; `deploy/kiosk/` local-display launcher.
- `dashboard/` – lightweight Tkinter display for low-memory Pis (Pi Zero W).
- `image/` + `.github/workflows/build-images.yml` – SD card images built with pi-gen:
  - `tiltpi-desktop-arm64`: Raspberry Pi OS trixie with desktop, 64-bit (Pi 3 and newer), Node.js from Debian.
  - `tiltpi-lite-armhf`: Raspberry Pi OS (Legacy) bookworm Lite, 32-bit (Pi Zero W and newer), Node.js 18.20.8
    ARMv6 build from unofficial-builds.nodejs.org (the version the Node-RED Tilt Pi ran on the Pi Zero W).
  The server runs on Node.js 18 or newer.

## Develop (any OS)
```
cd server && npm install && npm test      # parity tests run the original Node-RED code
npm run dev                               # mock Tilts, dry-run system commands, no real cloud posts
cd ../web && npm install && npm run build # or `npm run dev` for hot reload (proxies to :1880)
```
Open http://localhost:1880/ui.

## Docker

On Raspberry Pi, use 64-bit Raspberry Pi OS. The published image supports `arm64` and `amd64`.
Create a `compose.yaml` file with the following content:

```yaml
services:
  tiltpi:
    image: ghcr.io/baronbrew/tiltpi-v3:latest
    container_name: tiltpi
    restart: unless-stopped
    network_mode: host
    cap_add:
      - NET_RAW
      - NET_ADMIN
    environment:
      TZ: America/Los_Angeles
    volumes:
      - tiltpi-data:/data

volumes:
  tiltpi-data:
    name: tiltpi-data
```

Start the container and follow its logs:

```sh
docker compose pull
docker compose up -d
docker compose logs -f tiltpi
```

Open `http://<docker-host>:1880/ui`. The container uses host networking and Noble Bluetooth scanning by default.
The `tiltpi-data` volume persists settings and CSV logs across container updates.

Configure these environment variables in `compose.yaml` or a `.env` file alongside it:

| Variable | Default | Description |
|---|---|---|
| `TZ` | `UTC` | Container time zone, using an IANA name such as `America/Los_Angeles`. |
| `TILTPI_SCANNER` | `noble` | Set to `mock` to run with simulated Tilts instead of Bluetooth scanning. |

`TILTPI_SCANNER` is an optional testing override and is intentionally omitted from the minimal
Compose example. To use mock mode, add it under the service's `environment:` section.

The image sets `TILTPI_DOCKER=1` and uses `/data` for persistent state; leave these image settings
unchanged.

Docker mode hides host OS controls and prevents timezone changes, app updates, Wi-Fi provisioning,
mDNS actions, host restarts, and shutdown operations.

## Code map
| Concern | File |
|---|---|
| Wiring / UI commands | `server/src/app.js` |
| Decode iBeacon | `server/src/tilt/ibeacon.js` |
| Reading pipeline | `server/src/tilt/{enrich,smoothing,calibration,readings}.js` |
| Cloud / CSV logging | `server/src/logging/` |
| Settings + legacy import | `server/src/settings.js` |
| OS integration | `server/src/system/` |
| Dashboard tabs | `web/src/tabs/` |


## License

TILTpi is released under the [MIT License](LICENSE).

## Trademarks

"Tilt", "Tilt Hydrometer", "Tilt Pi", "TILTpi" and the Tilt logo are trademarks of Baron Brew Equipment, LLC. The MIT License covers the source code only and does not grant permission to use these names or logos. If you distribute a modified version, please give it a different name.
