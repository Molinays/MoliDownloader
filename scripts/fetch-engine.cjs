/* MoliDowloader — Copyright © 2026 Molinays · SPDX-License-Identifier: MIT */
'use strict';

/**
 * Prepara resources/ytd/: l'ultima yt-dlp ufficiale nella versione "onedir"
 * (yt-dlp_win.zip), verificata col checksum della release. Parte in circa mezzo
 * secondo contro il secondo e mezzo dell'eseguibile singolo, che si scompatta a
 * ogni avvio. Viene eseguito prima di ogni build.
 *
 *   node scripts/fetch-engine.cjs            ultima versione
 *   node scripts/fetch-engine.cjs 2026.12.12 versione precisa
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const engine = require('../src/main/engine-update');

const ROOT = path.join(__dirname, '..');
const TARGET = path.join(ROOT, 'resources', 'ytd');
const EXE = path.join(TARGET, 'yt-dlp.exe');

function installedVersion() {
  try {
    return execFileSync(EXE, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 30000 }).trim();
  } catch {
    return '';
  }
}

async function main() {
  const version = process.argv[2] || (await engine.latestVersion());
  const current = installedVersion();
  if (current === version) {
    console.log(`resources/ytd: yt-dlp ${version} already present`);
    return;
  }
  const archive = path.join(ROOT, 'resources', 'ytd-download.zip');
  const folder = path.join(ROOT, 'resources', 'ytd-download');
  fs.rmSync(folder, { recursive: true, force: true });
  try {
    console.log(`Downloading yt-dlp ${version} (onedir)...`);
    await engine.downloadVerified({ version, asset: 'yt-dlp_win.zip', destination: archive });
    await engine.extractZip(archive, folder);
    fs.rmSync(TARGET, { recursive: true, force: true });
    fs.renameSync(folder, TARGET);
  } finally {
    fs.rmSync(archive, { force: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
  const installed = installedVersion();
  if (installed !== version) throw new Error(`yt-dlp in resources/ytd does not start (got "${installed}")`);
  console.log(`resources/ytd: yt-dlp ${installed} ready`);
}

main().catch((error) => {
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});
