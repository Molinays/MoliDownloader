/* MoliDowloader — Copyright © 2026 Molinays · SPDX-License-Identifier: MIT */
'use strict';

/**
 * Scarica yt-dlp dalle release ufficiali su GitHub e lo accetta solo se il suo
 * SHA-256 coincide con quello pubblicato nella stessa release (SHA2-256SUMS).
 * Nessuna dipendenza da Electron: si prova anche da Node.
 */

const fs = require('fs');
const crypto = require('crypto');

const RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases';

async function latestVersion(fetchImpl = fetch) {
  const response = await fetchImpl(`${RELEASES}/latest`, {
    method: 'HEAD',
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  const location = response.headers.get('location') || '';
  const match = location.match(/\/releases\/tag\/(\d{4}\.\d{2}\.\d{2}(?:\.\d+)?)$/);
  if (!match) throw new Error('Could not read the latest yt-dlp version from GitHub');
  return match[1];
}

/** Riga "<sha256>  <nome file>" di SHA2-256SUMS. */
function parseChecksum(text, asset) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (match && match[2] === asset) return match[1].toLowerCase();
  }
  return '';
}

/** Scarica `asset` della versione indicata in `destination`, verificandolo. */
async function downloadVerified({ version, asset, destination, onProgress, fetchImpl = fetch }) {
  const base = `${RELEASES}/download/${version}`;
  const sums = await fetchImpl(`${base}/SHA2-256SUMS`, { signal: AbortSignal.timeout(30000) });
  if (!sums.ok) throw new Error(`Could not download the yt-dlp checksums (HTTP ${sums.status})`);
  const expected = parseChecksum(await sums.text(), asset);
  if (!expected) throw new Error(`No published checksum for ${asset}`);

  const response = await fetchImpl(`${base}/${asset}`, { signal: AbortSignal.timeout(300000) });
  if (!response.ok || !response.body) throw new Error(`Download failed (HTTP ${response.status})`);

  const total = Number(response.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  let received = 0;
  let complete = false;
  const handle = fs.openSync(destination, 'w');
  try {
    for await (const chunk of response.body) {
      hash.update(chunk);
      fs.writeFileSync(handle, chunk);
      received += chunk.length;
      if (onProgress) onProgress({ received, total, percent: total ? Math.min(1, received / total) : null });
    }
    complete = true;
  } finally {
    fs.closeSync(handle);
    if (!complete) fs.rmSync(destination, { force: true });
  }

  if (hash.digest('hex') !== expected) {
    fs.rmSync(destination, { force: true });
    throw new Error('The downloaded yt-dlp does not match the published checksum: it was discarded');
  }
  return destination;
}

/**
 * Estrae uno zip gia` verificato in `folder`. Su Windows 10/11 c'e` sempre
 * tar.exe (bsdtar) in System32, che legge anche gli zip.
 */
function extractZip(archive, folder) {
  const path = require('path');
  const { execFile } = require('child_process');
  fs.mkdirSync(folder, { recursive: true });
  const tar =
    process.platform === 'win32'
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar';
  return new Promise((resolve, reject) => {
    execFile(tar, ['-xf', archive, '-C', folder], { windowsHide: true, timeout: 120000 }, (error) => {
      if (error) reject(new Error(`Could not extract the yt-dlp archive: ${error.message}`));
      else resolve(folder);
    });
  });
}

module.exports = {
  RELEASES,
  latestVersion,
  parseChecksum,
  downloadVerified,
  extractZip,
};
