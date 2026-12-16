import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import paths from '../src/engine/paths.cjs';
import { isPrivateIp } from '../src/engine/network-guard.mjs';

const { isInside, isCarmenLeftover } = paths;
const win = path.win32;

test('a drive root contains its own folders (it already ends in a separator)', () => {
  assert.equal(isInside('D:\\', 'D:\\Artist\\Album', win), true);
  assert.equal(isInside('D:\\', 'D:\\song.flac', win), true);
  assert.equal(isInside('D:\\', 'D:\\', win), true);
  assert.equal(isInside('D:\\', 'E:\\Music', win), false);
});

test('containment refuses escapes, siblings with a shared prefix and other drives', () => {
  assert.equal(isInside('C:\\Music', 'C:\\Music\\Mix', win), true);
  assert.equal(isInside('C:\\Music', 'c:\\music\\Mix', win), true);
  assert.equal(isInside('C:\\Music', 'C:\\Music\\..\\Windows', win), false);
  assert.equal(isInside('C:\\Music', 'C:\\Music2\\x', win), false);
  assert.equal(isInside('C:\\Music', 'D:\\Music\\x', win), false);
  assert.equal(isInside('/', '/home/me/x', path.posix), true);
  assert.equal(isInside('/music', '/music-old/x', path.posix), false);
});

test('folderFor and will-download use the shared containment check', () => {
  const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  assert.equal(/startsWith\(root \+ path\.sep\)/.test(main), false);
});

test('only Carmen-named leftovers are cleanup candidates, never a browser download', () => {
  for (const name of ['.carmen-0a1b-2c.flac', '.carmen-0a1b.flac.crdownload', '.carmen-0a1b.flac.part',
    '.lucida-0a1b.flac.arttmp', '.carmen-0a1b.flac.9f9f.metadata', 'cover.png.1234.tmp']) {
    assert.equal(isCarmenLeftover(name), true, name);
  }
  for (const name of ['video.mp4.part', 'setup.exe.crdownload', 'Unconfirmed 123.crdownload',
    'Song.flac', 'carmen-0a1b.flac', 'cover.png']) {
    assert.equal(isCarmenLeftover(name), false, name);
  }
});

test('IPv6 loopback and private ranges are blocked however they are spelled', () => {
  for (const ip of ['::1', '0:0:0:0:0:0:0:1', '0::1', '::', 'fd00::1', 'FE80::1', 'fec0::1', 'ff02::1', '64:ff9b::7f00:1']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  assert.equal(isPrivateIp('2606:4700:4700::1111'), false);
});

test('webview permissions are denied and the main window navigates only to its own page', () => {
  const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  assert.match(main, /setPermissionRequestHandler\([^]*?callback\(false\)/);
  assert.match(main, /setPermissionCheckHandler\(\(\) => false\)/);
  assert.match(main, /app\.on\('session-created', denyPermissions\)/);
  assert.equal(/\/\^file:\/i\.test\(url\)/.test(main), false, 'any file: URL must not be allowed');
});

test('quit waits on finalization and the renderer flush for a bounded time only', () => {
  const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const flush = main.slice(main.indexOf('function flushAllState('), main.indexOf("app.on('before-quit'"));
  assert.equal(flush.includes('await Promise.all([...finalizingDownloads]);'), false);
  assert.match(flush, /FINALIZE_QUIT_MS/);
  assert.match(flush, /flush-state-done/);
  const renderer = fs.readFileSync(new URL('../src/engine/renderer-integration.mjs', import.meta.url), 'utf8');
  assert.match(renderer, /send\?\.\('flush-state-done'\)/);
});

test('spotify-embed fetches only Spotify embed pages, without following redirects', async () => {
  const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const { default: vm } = await import('node:vm');
  let handler; const fetched = [];
  const sandbox = {
    URL, AbortSignal, HTTP_TIMEOUT_MS: 1000, logEvent() {},
    ipcMain: { handle: (name, fn) => { if (name === 'spotify-embed') handler = fn; } },
    net: { fetch: async (url, opts) => { fetched.push([url, opts.redirect]);
      return { status: 200, headers: { get: () => null }, body: null }; } },
    boundedText: async () => '<html>__NEXT_DATA__</html>',
  };
  vm.runInNewContext(main.slice(main.indexOf('const SPOTIFY_EMBED ='), main.indexOf('const MEDIA_HOSTS =')), sandbox);
  const ok = await handler(null, 'https://open.spotify.com/embed/playlist/3TIn0ZW2q51FSd7W6gcAKc');
  assert.equal(ok.status, 200);
  assert.match(ok.text, /__NEXT_DATA__/);
  assert.deepEqual(fetched, [['https://open.spotify.com/embed/playlist/3TIn0ZW2q51FSd7W6gcAKc', 'error']]);
  for (const bad of ['http://open.spotify.com/embed/track/abc', 'https://evil.example/embed/track/abc',
    'https://open.spotify.com/api/token', 'https://open.spotify.com/embed/track/abc?x=1',
    'https://open.spotify.com/embed/track/../../v1/me', 'https://user@open.spotify.com/embed/track/abc']) {
    await assert.rejects(handler(null, bad), /not a Spotify embed page|bad url/, bad);
  }
  assert.equal(fetched.length, 1);
});
