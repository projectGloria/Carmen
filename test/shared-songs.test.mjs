// A song that appears in several separately added playlists is downloaded once.
// Every other playlist folder gets a copy of the finished file instead of a
// second download.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import paths from '../src/engine/paths.cjs';
import { Controller, COMPLETED, SKIPPED } from '../src/engine/controller.mjs';

// ---- controller: one download, the other entries wait --------------------

const song = (id, folderName, over = {}) => ({
  id, key: `${folderName}|fetish|obzkure`, songKey: 'isrc:TEST00000001', folderName, groupName: folderName,
  name: `n${id}`, title: 'Fetish', artist: 'Obzkure', ...over,
});

function makeController(answers, opts = {}) {
  const seen = [];
  const worker = {
    async run(item, step) {
      seen.push(item.id);
      const a = typeof answers === 'function' ? answers(item, step) : answers[step.service];
      return a || { outcome: 'no-results' };
    },
  };
  const c = new Controller({
    getWorker: () => worker,
    services: ['qobuz'],
    concurrency: opts.concurrency || 2,
    checkExisting: opts.checkExisting,
  });
  return { c, seen };
}

test('a song shared by two playlists downloads once and the other entry is copied', async () => {
  let done = false;
  const checked = [];
  const { c, seen } = makeController({ qobuz: { outcome: 'completed' } }, {
    // What main answers once the first download exists: a copy in the second folder.
    checkExisting: async (item) => {
      checked.push(item.id);
      return done && item.id === 'b' ? { done: true, via: 'copied', savePath: 'B/Obzkure - Fetish.flac', bytes: 10 } : { done: false };
    },
  });
  c.subscribe(() => { if (c.getItem('a')?.status === COMPLETED) done = true; });
  assert.equal(c.add([song('a', 'A'), song('b', 'B')]), 2, 'both rows are listed');
  assert.deepEqual(c.lastAdd, { added: 2, duplicates: 0, shared: 1 });
  assert.match(c.getItem('b').statusText, /Waiting for “A”/);
  await c.pool.onIdle();
  assert.deepEqual(seen, ['a'], 'the song was downloaded exactly once');
  assert.equal(c.getItem('a').status, COMPLETED);
  assert.equal(c.getItem('b').status, COMPLETED);
  assert.equal(c.getItem('b').statusText, 'Copied from another playlist');
  assert.equal(c.getItem('b').savePath, 'B/Obzkure - Fetish.flac');
  assert.ok(checked.includes('b'), 'the waiter ran its existing-file check after the download');
});

test('when the first download fails, a waiting entry takes it over', async () => {
  let c;
  const made = makeController((item) => item.id === 'a' ? { outcome: 'no-results' } : { outcome: 'completed' }, {
    checkExisting: async (item) => item.id === 'c' && c.getItem('b').status === COMPLETED
      ? { done: true, via: 'copied', savePath: 'C/Obzkure - Fetish.flac', bytes: 10 } : { done: false },
  });
  c = made.c;
  const { seen } = made;
  c.add([song('a', 'A'), song('b', 'B'), song('c', 'C')]);
  await c.pool.onIdle();
  assert.equal(c.getItem('a').status, SKIPPED);
  assert.equal(c.getItem('b').status, COMPLETED);
  assert.ok(!seen.includes('c'), 'the third entry waited for the second instead of downloading too');
  assert.equal(c.getItem('c').status, COMPLETED);
});

test('removing the downloading entry lets a waiter download the song', async () => {
  const { c, seen } = makeController({ qobuz: { outcome: 'completed' } });
  c.pause();
  c.add([song('a', 'A'), song('b', 'B')]);
  c.remove('a');
  c.resume();
  await c.pool.onIdle();
  assert.deepEqual(seen, ['b']);
  assert.equal(c.getItem('b').status, COMPLETED);
});

test('prioritizing or resuming a waiter does not start a second download', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const seen = [];
  const c = new Controller({
    services: ['qobuz'], concurrency: 3,
    getWorker: () => ({ async run(item) { seen.push(item.id); await gate; return { outcome: 'completed' }; } }),
  });
  c.add([song('a', 'A'), song('b', 'B')]);
  c.prioritize('b', { preempt: false });
  c.pauseItem('b');
  c.resumeItem('b');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.deepEqual(seen, ['a'], 'only the first entry is downloading');
  release();
  await c.pool.onIdle();
  assert.deepEqual(seen, ['a']);
});

test('different songs, and entries without a songKey, are never held back', async () => {
  const { c, seen } = makeController({ qobuz: { outcome: 'completed' } });
  c.add([
    song('a', 'A'),
    song('b', 'B', { songKey: 'isrc:TEST00000002' }),
    song('c', 'C', { songKey: undefined }),
    song('d', 'D', { songKey: undefined }),
  ]);
  await c.pool.onIdle();
  assert.deepEqual([...seen].sort(), ['a', 'b', 'c', 'd']);
});

// ---- main process: copy the existing file into the new folder -------------

const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const excerpt = (from, to) => main.slice(main.indexOf(from), main.indexOf(to));

function flacBytes(extra = 0) {
  const flac = Buffer.alloc(160 + extra);
  flac.write('fLaC', 0, 'ascii');
  flac[4] = 0x00; flac.writeUIntBE(34, 5, 3); flac.writeUInt16BE(4096, 8);
  const packed = (44100n << 44n) | (1n << 41n) | (15n << 36n) | 441000n;
  flac.writeBigUInt64BE(packed, 18);
  flac[42] = 0x86; flac.writeUIntBE(42, 43, 3);
  flac.writeUInt32BE(9, 50); flac.write('image/png', 54);
  flac.writeUInt32BE(1, 83); flac[87] = 137;
  flac[88] = 0xff; flac[89] = 0xf8;
  return flac;
}

async function mainHarness(temp, manifest = {}) {
  const flacMod = await import('../src/engine/flac-identity.mjs');
  const matchingMod = await import('../src/engine/matching.mjs');
  let checkHandler;
  const reports = [];
  const sandbox = {
    fs, Buffer, path, crypto, nativeImage: { createFromBuffer: bytes => ({ isEmpty: () => bytes[0] !== 137 }) },
    downloadPath: temp, config: {}, isInside: paths.isInside, transfers: {}, manifest,
    liveSavePaths: new Map(), flacIdentityCache: new Map(), saveManifest() {}, logEvent() {},
    writeReport: (folderName, section, entry) => reports.push({ folderName, section, entry }),
    savePathKey: value => path.resolve(value).toLowerCase(),
    ipcMain: { handle: (name, fn) => { if (name === 'downloads-check') checkHandler = fn; } },
    checkDownloadIdentity: async () => ({ ok: true }),
  };
  vm.runInNewContext(excerpt('function isFlacFile(', 'const mediaTransfers ='), sandbox);
  vm.runInNewContext(excerpt('const AUDIO_EXT =', 'const REPORT_NAME ='), sandbox);
  sandbox.getScanEngines = async () => ({ ...flacMod, ...matchingMod });
  sandbox.rebuildSongIndex();
  return { check: (list, opts = {}) => checkHandler(null, list, opts), sandbox, reports };
}

function library() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-shared-songs-'));
  const flac = flacBytes();
  const source = path.join(temp, 'Rock Mix', 'Queen - Bohemian Rhapsody.flac');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, flac);
  const manifest = {
    'rock mix|bohemian rhapsody|queen': { file: path.basename(source), savePath: source, bytes: flac.length,
      service: 'qobuz', songKey: 'isrc:GBUM71029604' },
  };
  const want = { key: 'party mix|bohemian rhapsody|queen', songKey: 'isrc:GBUM71029604', folderName: 'Party Mix',
    title: 'Bohemian Rhapsody', artist: 'Queen', durationSec: 10 };
  return { temp, flac, source, manifest, want };
}

test('a song already downloaded for another playlist is copied into the new folder', async () => {
  const { temp, flac, source, manifest, want } = library();
  try {
    const h = await mainHarness(temp, manifest);
    const [res] = await h.check([want]);
    const dest = path.join(temp, 'Party Mix', 'Queen - Bohemian Rhapsody.flac');
    assert.equal(res.done, true);
    assert.equal(res.via, 'copied');
    assert.equal(res.savePath, dest);
    assert.deepEqual(fs.readFileSync(dest), flac, 'the copy has the same bytes');
    assert.ok(fs.existsSync(source), 'the original stays where it is');
    assert.equal(h.sandbox.manifest[want.key].savePath, dest);
    assert.equal(h.sandbox.manifest[want.key].songKey, want.songKey);
    assert.deepEqual(h.reports.map(r => [r.folderName, r.section, r.entry.via]), [['Party Mix', 'downloaded', 'copied']]);
    assert.deepEqual(fs.readdirSync(path.dirname(dest)), ['Queen - Bohemian Rhapsody.flac'], 'no temporary file is left');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('startup checks never copy, and a hit in the same folder is not copied', async () => {
  const { temp, manifest, want } = library();
  try {
    const h = await mainHarness(temp, manifest);
    const [restored] = await h.check([want], { restore: true });
    assert.equal(restored.done, false);
    assert.equal(fs.existsSync(path.join(temp, 'Party Mix')), false);

    const [same] = await h.check([{ ...want, key: 'rock mix|bohemian rhapsody (remaster)|queen', folderName: 'Rock Mix' }]);
    assert.equal(same.done, true);
    assert.equal(same.via, 'manifest');
    assert.equal(fs.readdirSync(path.join(temp, 'Rock Mix')).length, 1);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('a different file with the same name is never overwritten', async () => {
  const { temp, manifest, want } = library();
  try {
    const other = flacBytes(40);
    const clash = path.join(temp, 'Party Mix', 'Queen - Bohemian Rhapsody.flac');
    fs.mkdirSync(path.dirname(clash), { recursive: true });
    fs.writeFileSync(clash, other);
    const h = await mainHarness(temp, manifest);
    const [res] = await h.check([want], { scan: false });
    assert.equal(res.via, 'copied');
    assert.match(path.basename(res.savePath), /^Queen - Bohemian Rhapsody \[[0-9a-f]{6}\]\.flac$/);
    assert.deepEqual(fs.readFileSync(clash), other, 'the existing file is untouched');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('a file found by the folder scan in another playlist folder is copied too', async () => {
  const { temp, flac, want } = library();
  try {
    const h = await mainHarness(temp, {});
    const [res] = await h.check([want]);
    assert.equal(res.done, true);
    assert.equal(res.via, 'copied');
    assert.deepEqual(fs.readFileSync(path.join(temp, 'Party Mix', 'Queen - Bohemian Rhapsody.flac')), flac);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
