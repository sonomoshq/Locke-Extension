// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Asks a built Locke.app, over the socket Safari's extension uses, and checks
// that Locke's native host answers:  node safari/test/app.mjs /path/to/Locke.app
//
// The question comes from LockeRelay.swift in a sandbox with the entitlements of
// the extension inside that app. Only Safari starting the extension is left out:
// Safari runs an unsigned one only after somebody types the account password.
//
// It opens the app and clears the extension's app-group folder, so it is for a
// hosted or spare Mac. The app has to be in /Applications: anywhere else, Locke
// opens by asking to be moved there.
import { execFileSync, spawn } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(process.argv[2]);
const appex = join(app, 'Contents', 'PlugIns', 'Locke Extension.appex');
const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

const group = run('plutil', '-extract', 'LockeAppGroup', 'raw', join(appex, 'Contents', 'Info.plist'));
const folder = join(homedir(), 'Library', 'Group Containers', group);
const socket = join(folder, 'ext.sock');
rmSync(folder, { recursive: true, force: true });

const dir = mkdtempSync('/tmp/locke-');
const tool = join(dir, 'relay-check');
const plist = join(dir, 'Info.plist');
const entitlements = join(dir, 'entitlements.plist');
writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.sonomos.relay-check</string><key>CFBundleName</key><string>relay-check</string></dict></plist>`);
writeFileSync(entitlements, run('codesign', '-d', '--entitlements', '-', '--xml', appex));
run('xcrun', 'swiftc', '-parse-as-library', '-o', tool, join(here, '..', 'LockeRelay.swift'), join(here, 'relay-check.swift'),
  ...['-sectcreate', '__TEXT', '__info_plist', plist].flatMap((arg) => ['-Xlinker', arg]));
run('codesign', '--force', '--sign', '-', '--entitlements', entitlements, tool);

const locke = spawn(join(app, 'Contents', 'MacOS', run('plutil', '-extract', 'CFBundleExecutable', 'raw', join(app, 'Contents', 'Info.plist'))), [], { stdio: 'inherit' });
try {
  // macOS can ask the person about this folder, so Locke leaves it alone until
  // Safari has run the extension, which creates it. Here this script does.
  await new Promise((r) => setTimeout(r, 15_000));
  assert.ok(!existsSync(folder), 'Locke touched the folder before Safari used the extension');
  mkdirSync(folder, { mode: 0o700 });
  for (let i = 0; !existsSync(socket); i++) {
    assert.ok(i < 120 && locke.exitCode === null, 'Locke never opened the socket for Safari');
    await new Promise((r) => setTimeout(r, 500));
  }
  const answer = JSON.parse(execFileSync(tool, [socket, '30'], { input: '{"type":"status","callId":7}', encoding: 'utf8' }));
  console.log(answer);
  // Only the native host repeats the callId. The relay's own failures do not.
  assert.deepEqual([answer.type, answer.callId], ['status', 7]);
  console.log("ok: Locke's native host answers the sandboxed extension");
} finally {
  locke.kill();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
