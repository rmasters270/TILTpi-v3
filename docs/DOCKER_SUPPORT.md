# Reproduce Docker Support

Use this guide in a clone of this repository that has no Docker support. Implement the changes in the order below and preserve existing native Raspberry Pi behavior.

## Goal

Add a container deployment that:

- Builds the React dashboard and the Node.js server in a Docker image.
- Runs the server on port `1880` with host networking.
- Gives the BLE scanner the Linux capabilities it needs.
- Persists settings and CSV logs in a Docker volume.
- Enables live Tilt scanning with Noble or simulated Tilts with the mock scanner.
- Identifies the container as Docker mode with `TILTPI_DOCKER=1`.
- Hides and rejects host-management operations that cannot safely run inside the container.

Docker mode must not affect normal Raspberry Pi, development, or dry-run installations.

## 1. Add a Docker ignore file

Create `.dockerignore` at the repository root:

```text
.git
.devdata
data
**/node_modules
**/npm-debug.log
```

## 2. Add the container image

Create `Dockerfile` at the repository root. It should use a multi-stage build:

1. Build `web/` with `npm ci` and `npm run build`.
2. Install server production dependencies, plus native build dependencies for Noble.
3. Run as the `node` user in the runtime stage.
4. Copy the built React app and server source.
5. Persist runtime state in `/data`.
6. Set Docker-specific defaults.
7. Add the BLE capabilities to the Node executable.
8. Health-check `/tiltscan`.

Use this exact runtime structure:

```dockerfile
FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS web-build
WORKDIR /build/web
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS server-deps
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ libbluetooth-dev libudev-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build/server
COPY server/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS runtime
ENV NODE_ENV=production \
    TZ=UTC \
    TILTPI_DATA_DIR=/data \
    TILTPI_BOOT_DIR=/data/boot \
    TILTPI_DRY_RUN=0 \
    TILTPI_DOCKER=1 \
    TILTPI_SCANNER=noble \
    TILTPI_WEB_DIR=/app/web/dist

RUN apt-get update \
    && apt-get install -y --no-install-recommends libbluetooth3 libudev1 libcap2-bin \
    && setcap 'cap_net_raw,cap_net_admin+eip' /usr/local/bin/node \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=server-deps --chown=node:node /build/server/node_modules ./server/node_modules
COPY --chown=node:node server/src ./server/src
COPY --from=web-build --chown=node:node /build/web/dist ./web/dist
RUN mkdir -p /data/boot && chown -R node:node /data
USER node
EXPOSE 1880
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:1880/tiltscan').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "/app/server/src/index.js"]
```

Do not run as root. `setcap` grants only raw-packet and network-administration capabilities to the Node executable.

## 3. Add the runtime Docker flag

In `server/src/config.js`, add this property next to `dryRun`:

```javascript
  // Container deployments do not manage the host OS or Raspberry Pi display.
  dockerMode: env.TILTPI_DOCKER === '1',
```

The default remains `false` when `TILTPI_DOCKER` is unset.

## 4. Expose Docker mode in server state

In `TiltPiApp.state()` in `server/src/app.js`, add `dockerMode` at the top level of the returned state:

```javascript
      dockerMode: this.config.dockerMode,
```

This lets the React dashboard render container-safe UI.

## 5. Skip host integration during container startup

In `TiltPiApp.start()`:

- Do not call `sys.writeKioskConfig(...)` in Docker mode.
- Do not import Wi-Fi provisioning in Docker mode.
- Keep system-time refresh enabled in Docker mode so the UI can display the container's current time.
- Do not start local-link refresh or mDNS watchdog work in Docker mode.
- Preserve normal startup behavior when `dockerMode` is false.

Use these guards:

```javascript
    if (!this.config.dockerMode) sys.writeKioskConfig(this.config.dataDir, this.settings.global);
```

```javascript
    if (!this.config.dockerMode) importWifi(this.config.bootDir).catch((e) => console.warn('[wifi]', e.message));
```

For the timers and mDNS block, replace the normal single section with:

```javascript
    this.#every(60000, () => this.refreshSystemTime(), true);
    this.#every(86400000, () => this.refreshLatestRelease(), true);
    if (!this.config.dockerMode) {
      setTimeout(() => this.refreshLinks(), 10000).unref?.();
      if (!this.config.dryRun) {
        // Local name self-check (see system/mdns.js); first one after avahi has had time to start.
        setTimeout(() => this.mdns.testAndReset(), 60000).unref?.();
        this.#every(MDNS_CHECK_MS, () => this.mdns.testAndReset());
      }
      this.refreshLinks();
    }
```

In `#applyTimezone(...)`, return immediately in Docker mode before reading or changing the host:

```javascript
  async #applyTimezone(tz) {
    if (this.config.dockerMode) return;
```

## 6. Block host-management commands

Add a private `#dockerDisabled(feature)` method to `TiltPiApp` near the command handlers:

```javascript
  #dockerDisabled(feature) {
    if (!this.config.dockerMode) return false;
    this.toast({
      topic: 'Unavailable in Docker',
      message: `${feature} are managed by the host and are not available in Docker.`,
    });
    return true;
  }
```

In each Docker-inappropriate command handler, call `#dockerDisabled(...)` first and return when it returns `true`.

| Command            | Feature text                  |
|--------------------|-------------------------------|
| `applyTimezone`    | `Time zone changes`           |
| `setSystemTime`    | `System time changes`         |
| `updateApp`        | `App updates`                 |
| `betaTest`         | `App updates`                 |
| `setHostname`      | `Hostname changes`            |
| `testMdns`         | `Local name checks`           |
| `reboot`           | `Host restarts`               |
| `shutdown`         | `Host shutdowns`              |
| `btFix`            | `Bluetooth stability changes` |
| `btRevert`         | `Bluetooth stability changes` |
| `setScreenZoom`    | `Kiosk display settings`      |
| `setScreenTimeout` | `Kiosk display settings`      |

Examples:

```javascript
    async applyTimezone({ tz }) {
      if (this.#dockerDisabled('Time zone changes')) return;
```

```javascript
    async reboot() {
      if (this.#dockerDisabled('Host restarts')) return;
```

Apply the same guard pattern to every row in the table. Native mode must continue unchanged.

The private method emits a toast with topic `Unavailable in Docker`; it must not run the underlying system command or modify settings.

## 7. Update the React System tab

In `web/src/tabs/SystemTab.jsx`, add a browser-safe formatter near `localeOptions()`:

```javascript
function formatCurrentTime(timestamp, timezone) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: timezone,
      dateStyle: 'medium',
      timeStyle: 'medium',
    }).format(timestamp);
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}
```

For Docker UI state, use `state.dockerMode` as a guard. Docker mode should:

- Hide the editable timezone dropdown and manual system-time input.
- Show a read-only time-zone value and the current container time.
- Hide Update App and Beta Testing.
- Hide the Dashboard Link/local-hostname/mDNS group.
- Hide the Raspberry Pi display, Bluetooth stability, reboot, and shutdown group.
- Preserve every non-host-management control, including units, smoothing, RSSI, MAC matching, Range Boost, and Tilt Picos.

Time group pattern:

```jsx
        {!state.dockerMode && (
          <>
            <Dropdown label="Time Zone:" placeholder="Select"
              options={statics.timezones.map((t) => ({ label: t, value: t }))}
              value={tz ?? statics.timezone} onChange={setTz} />
            <Button label="Set Time Zone" onClick={() => send('applyTimezone', { tz: tz ?? statics.timezone })} />
            <TextInput label="Adjust System Time Manually" value={ui.systemTime} onCommit={(v) => send('setSystemTime', { value: v })} />
            <Text value={ui.timeStatus} layout="col-center" />
          </>
        )}
        {state.dockerMode && (
          <>
            <Text label="Time Zone" value={statics.timezone || 'Unknown'} layout="row-spread" />
            <Text label="Current Time" value={formatCurrentTime(state.now, statics.timezone)} layout="row-spread" />
          </>
        )}
```

Hide host-management controls with `!state.dockerMode &&` around:

- The Update App and Beta Testing controls in App Admin.
- The entire Dashboard Link group.
- The entire Raspberry Pi group.

Keep App Admin’s current-version and latest-release text visible in Docker mode.

## 8. Add Docker mode coverage

Create `server/test/dockerMode.test.js`:

```javascript
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TiltPiApp } from '../src/app.js';

test('Docker mode exposes its UI flag and blocks kiosk display commands', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiltpi-docker-'));
  const app = new TiltPiApp({
    dockerMode: true,
    dataDir,
    appDir: dataDir,
    dryRun: true,
    user: 'test',
  });
  t.after(() => {
    app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const toasts = [];
  app.on('toast', (toast) => toasts.push(toast));

  assert.equal(app.state().dockerMode, true);
  await app.command('setScreenZoom', { value: 2 });
  await app.command('setScreenTimeout', { value: 600 });

  assert.equal(app.settings.global.screenZoom, 1);
  assert.equal(app.settings.global.screenTimeout, null);
  assert.equal(fs.existsSync(path.join(dataDir, 'kiosk.conf')), false);
  assert.deepEqual(toasts, [
    {
      topic: 'Unavailable in Docker',
      message: 'Kiosk display settings are managed by the host and are not available in Docker.',
      displayTime: 3,
      dialog: null,
    },
    {
      topic: 'Unavailable in Docker',
      message: 'Kiosk display settings are managed by the host and are not available in Docker.',
      displayTime: 3,
      dialog: null,
    },
  ]);
});

test('non-Docker mode allows kiosk display commands', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiltpi-non-docker-'));
  const app = new TiltPiApp({
    dockerMode: false,
    dataDir,
    appDir: dataDir,
    dryRun: true,
    user: 'test',
  });
  t.after(() => {
    app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const toasts = [];
  app.on('toast', (toast) => toasts.push(toast));

  assert.equal(app.state().dockerMode, false);
  await app.command('setScreenZoom', { value: 2 });
  await app.command('setScreenTimeout', { value: 600 });

  assert.equal(app.settings.global.screenZoom, 2);
  assert.equal(app.settings.global.screenTimeout, 600);
  assert.equal(
    fs.readFileSync(path.join(dataDir, 'kiosk.conf'), 'utf8'),
    '# Written by Tilt Pi. Read by the kiosk launcher at session start.\nZOOM=2\nSCREEN_OFF=600\n',
  );
  assert.deepEqual(toasts, [
    { topic: 'Alert', message: 'Restart to Enable New Settings', displayTime: 3, dialog: null },
    { topic: 'Alert', message: 'Restart to Enable New Settings', displayTime: 3, dialog: null },
  ]);
});
```

The tests verify that Docker mode exposes its state flag, rejects kiosk display commands without changing defaults or creating `kiosk.conf`, and emits the `Unavailable in Docker` toast. They also verify that non-Docker mode still applies kiosk settings, writes the expected `kiosk.conf`, and emits the normal restart alerts.

## 9. Document Docker usage

In `README.md`, add a Docker section immediately after the development section. Show a `compose.yaml`
using the published `ghcr.io/baronbrew/tiltpi-v3:latest` image, `network_mode: host`, the `NET_RAW`
and `NET_ADMIN` capabilities, `TZ: America/Los_Angeles`, and a named volume mounted at `/data`.
With host networking, do not add `ports:` mappings; the app is available on the host's port `1880`.
Keep the Compose example minimal: do not add optional environment variables such as
`TILTPI_SCANNER` to the sample. Include `docker compose pull`, `docker compose up -d`, and
`docker compose logs -f tiltpi` commands.

Document:

- 64-bit Raspberry Pi OS is required for Raspberry Pi; the published image supports `arm64` and `amd64`.
- The container uses host networking and Noble by default; the UI is available directly on port
  `1880`, and `TILTPI_SCANNER=mock` enables simulated Tilts.
- `TZ` sets the container time zone; the example sets it to `America/Los_Angeles` (the image default
  is UTC). The `TILTPI_SCANNER` table entry is an optional simulated/testing override, not needed in
  the minimal production Compose example. To use it, add it to the service's `environment:` section.
- `TILTPI_DOCKER=1` and the `/data` state directory are set by the image and should not be overridden.
- Open `http://<docker-host>:1880/ui`.
- Settings and CSV data persist in the `tiltpi-data` named volume.
- Docker mode hides host OS controls and prevents reboot, Wi-Fi provisioning, timezone changes, app updates, mDNS actions, and host shutdown operations.

## 10. Build and verify

Run focused server tests:

```bash
cd server
npm test
```

Build the dashboard:

```bash
cd web
npm ci
npm run build
```

Build and start the container from the repository root:

```bash
docker build -t tiltpi-v3:latest .
docker tag tiltpi-v3:latest ghcr.io/baronbrew/tiltpi-v3:latest
```

Save the README's Compose example as `compose.yaml`, then start and check the service:

```bash
docker compose up -d
docker compose ps
curl http://127.0.0.1:1880/tiltscan
```

Open `http://<docker-host>:1880/ui`.

Stop with:

```bash
docker compose down
```

Use `docker volume rm tiltpi-data` only when you intentionally want to delete persistent settings
and CSV data.

Acceptance checks:

- The Compose service reports healthy.
- `/tiltscan` responds successfully.
- The System tab is visible and omits host-management controls in Docker mode.
- Time zone and current time are displayed read-only.
- A kiosk command produces `Unavailable in Docker` and does not create `kiosk.conf`.
- Native mode continues to apply kiosk settings and write `kiosk.conf`.
- Server restart preserves settings and `log.csv` in the `tiltpi-data` volume.
- Native execution with `TILTPI_DOCKER` unset retains existing host controls and startup behavior.
