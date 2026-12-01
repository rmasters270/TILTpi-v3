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
