'use strict';
// Path rules the main process enforces, kept out of main.js so they can be
// tested without Electron. CommonJS because main.js requires it synchronously.

const nodePath = require('path');

/**
 * Is `candidate` the same as `root` or somewhere beneath it?
 *
 * Built on path.relative rather than `startsWith(root + sep)`: a drive root
 * resolves to "D:\" - it already ends in a separator - so the prefix check
 * looked for "D:\\" and rejected every folder on the drive.
 */
function isInside(root, candidate, p = nodePath) {
  const r = p.resolve(root);
  const c = p.resolve(candidate);
  const norm = (s) => (p.sep === '\\' ? s.toLowerCase() : s);
  if (norm(r) === norm(c)) return true;
  const rel = p.relative(r, c);
  return !!rel && rel !== '..' && !rel.startsWith('..' + p.sep) && !p.isAbsolute(rel);
}

// Files Carmen itself leaves behind when a run is interrupted: the staging file
// a transfer downloads into (and any Chromium intermediate beside it), the
// metadata/artwork rewrite temporaries, and an unfinished cover write.
//
// Matched by name only. The download folder defaults to the user's Downloads,
// which browsers share - a bare `*.part` or `*.crdownload` there is somebody
// else's paused download, never ours to delete.
const LEFTOVER = [
  /^\.(?:carmen|lucida)-[a-f0-9-]+\.flac(?:\.[a-f0-9-]+\.metadata|\.arttmp|\.part|\.crdownload)?$/i,
  /^cover\.(?:png|jpe?g)\.\d+\.tmp$/i,
];

function isCarmenLeftover(name) {
  return LEFTOVER.some((re) => re.test(String(name || '')));
}

module.exports = { isInside, isCarmenLeftover };
