/* MoliDowloader — Copyright © 2026 Molinays · SPDX-License-Identifier: MIT */
'use strict';

/**
 * Test di montaggio e compressione con il vero FFmpeg incluso, su clip
 * sintetiche di pochi secondi generate al momento.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ffmpeg = require('ffmpeg-static');
const ffprobe = require('@ffprobe-installer/ffprobe').path;
const media = require('../src/main/media-core');
const compress = require('../src/main/compress-core');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'moli-media-'));
const source = path.join(work, 'Sorgente è.mp4');
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function makeSource() {
  // Due tracce audio, come una registrazione con microfono separato.
  execFileSync(ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-f', 'lavfi', '-i', 'sine=frequency=880',
    '-t', '3', '-map', '0:v', '-map', '1:a', '-map', '2:a',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source,
  ]);
}

const compressOptions = (extra) => ({ container: 'mp4', videoEncoder: 'libx264', preset: 'ultrafast', ...extra });
const runCompress = (output, extra) =>
  compress.compressVideo({
    ffmpegPath: ffmpeg,
    ffprobePath: ffprobe,
    sourcePath: source,
    outputPath: output,
    options: compressOptions(extra),
  });
const exportTo = (output) =>
  media.exportMontage({
    ffmpegPath: ffmpeg,
    ffprobePath: ffprobe,
    project: { format: 'mp4', clips: [{ path: source, in: 0, out: 2 }] },
    outputPath: output,
  });

test('compressione a due passate senza file di log rimasti', async () => {
  const before = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('moli-pass-')).length;
  const result = await runCompress(path.join(work, 'due.mp4'), { qualityMode: 'twopass', bitrate: 300 });
  assert.ok(result.size > 0);
  assert.strictEqual(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('moli-pass-')).length, before);
});

test('normalizzazione con due tracce audio non unite: avviso, non errore', async () => {
  const result = await runCompress(path.join(work, 'loud.mp4'), { audioLoudnorm: true });
  assert.ok(result.size > 0);
  assert.ok(result.warnings.some((warning) => /normalization skipped|normalizzazione del volume saltata/i.test(warning)), result.warnings.join(' | '));
});

test('la compressione non sovrascrive il file di partenza', async () => {
  const size = fs.statSync(source).size;
  const twin = process.platform === 'win32' ? source.toUpperCase() : source;
  await assert.rejects(runCompress(twin, {}), /cannot be the same|non può essere lo stesso/);
  assert.strictEqual(fs.statSync(source).size, size);
});

test('l’export non cancella la clip se l’output coincide', async () => {
  const size = fs.statSync(source).size;
  await assert.rejects(exportTo(source), /cannot overwrite|non può sovrascrivere/);
  assert.strictEqual(fs.statSync(source).size, size);
});

test('un export fallito prima di partire lascia il file che c’era', async () => {
  const keep = path.join(work, 'vecchio.mp4');
  fs.writeFileSync(keep, 'contenuto precedente');
  const promise = media.exportMontage({
    ffmpegPath: ffmpeg,
    ffprobePath: ffprobe,
    project: { format: 'mp4', clips: [{ path: path.join(work, 'manca.mp4') }] },
    outputPath: keep,
  });
  await assert.rejects(promise, /File not found|File non trovato/);
  assert.strictEqual(fs.readFileSync(keep, 'utf8'), 'contenuto precedente');
});

test('annullare subito non fa partire FFmpeg', async () => {
  const output = path.join(work, 'annullato.mp4');
  const promise = exportTo(output);
  promise.cancel();
  await assert.rejects(promise, /cancelled|annullata/);
  assert.ok(!fs.existsSync(output));
});

test('export di una clip', async () => {
  const result = await exportTo(path.join(work, 'montaggio.mp4'));
  assert.ok(result.size > 0 && Math.abs(result.duration - 2) < 0.2);
});

test('sottotitoli impressi da un file con apostrofo e parentesi', async () => {
  const srt = path.join(work, 'testo.srt');
  fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\nCiao\n');
  const film = path.join(work, "L'amico [1], fine.mkv");
  execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', source, '-i', srt, '-map', '0:v', '-map', '1', '-t', '1', '-c:v', 'copy', '-c:s', 'srt', film]);
  const info = await compress.probeSource(ffprobe, film);
  const result = await compress.compressVideo({
    ffmpegPath: ffmpeg,
    ffprobePath: ffprobe,
    sourcePath: film,
    outputPath: path.join(work, 'impressi.mp4'),
    options: compressOptions({ burnSubtitles: true, burnSubtitleTrack: info.subtitleTracks[0].index }),
  });
  assert.ok(result.burnedSubtitles && result.size > 0);
});

test('"1080p" è il lato corto: un video verticale non viene rimpicciolito', () => {
  const filters = (width, height, resolution) => compress.buildVideoFilters({ videoTracks: [{ width, height }] }, { resolution });
  assert.strictEqual(filters(1080, 1920, '1080p'), '');
  assert.ok(filters(2160, 3840, '1080p').startsWith('scale=1080:-2'));
  assert.ok(filters(3840, 2160, '1080p').startsWith('scale=-2:1080'));
});

test('NVENC: niente percorso CUDA quando va cambiato il formato dei pixel', () => {
  const mode = (pixFmt, encoder, extra = {}) =>
    compress.buildCompressPlan({
      source: { path: 'a.mkv', duration: 3, videoTracks: [{ index: 0, width: 640, height: 360, pixFmt }], audioTracks: [], subtitleTracks: [] },
      options: { container: 'mp4', videoEncoder: encoder, ...extra },
      outputPath: 'b.mp4',
    }).hwaccelMode;
  assert.strictEqual(mode('yuv420p10le', 'h264_nvenc'), 'auto');
  assert.strictEqual(mode('yuv420p10le', 'hevc_nvenc'), 'cuda');
  assert.strictEqual(mode('yuv420p', 'h264_nvenc'), 'cuda');
  assert.strictEqual(mode('yuv420p10le', 'hevc_nvenc', { pixFmt: 'yuv420p' }), 'auto');
});

test('chiudendo l’app il file a metà viene tolto subito', async () => {
  const output = path.join(work, 'chiusura.mp4');
  const promise = runCompress(output, { preset: 'placebo', videoEncoder: 'libx264', resolution: '2160p', noUpscale: false });
  promise.catch(() => {});
  const parts = () => fs.readdirSync(work).filter((name) => name.includes('.moliparts-'));
  for (let i = 0; i < 100 && !parts().length; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(parts().length, 'compressione mai partita');
  promise.stopNow();
  assert.strictEqual(parts().length, 0);
  await assert.rejects(promise, /annullata/);
});

async function run() {
  let passed = 0;
  makeSource();
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`ok - ${name}`);
      passed += 1;
    } catch (error) {
      console.error(`FALLITO - ${name}: ${error.message}`);
      process.exitCode = 1;
    }
  }
  fs.rmSync(work, { recursive: true, force: true });
  console.log(`\n${passed}/${tests.length} test superati`);
}

run();
