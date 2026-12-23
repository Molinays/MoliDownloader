/* MoliDowloader — Copyright © 2026 Molinays · SPDX-License-Identifier: MIT */
'use strict';

/**
 * Test offline del motore di download: argomenti passati a yt-dlp, scelta dei
 * tentativi, lettura dell'avanzamento, messaggi di errore, cookie degli account
 * e verifica del checksum. Dove serve si usa il yt-dlp incluso, senza rete.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const downloader = require('../src/main/downloader');
const engine = require('../src/main/engine-update');
const accounts = require('../src/main/accounts');
const errors = require('../src/shared/errors');
const sites = require('../src/shared/sites');
const links = require('../src/shared/links');
const resolver = require('../src/main/resolver');
const twitch = require('../src/main/twitch');

const YTDLP = path.join(__dirname, '..', 'resources', 'ytd.exe');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'moli-test-'));
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const args = (url, settings = {}, extra = {}) =>
  downloader.buildArgs(url, { output_dir: work, ...settings }, 'yt-dlp', '', 'node', extra);
const after = (list, flag) => list[list.indexOf(flag) + 1];

test('nessuno user agent forzato sui link gestiti da yt-dlp', () => {
  assert.ok(!args('https://www.tiktok.com/@a/video/1').includes('--user-agent'));
  const resolved = args('https://cdn.example/x.m3u8', {}, { headers: { referer: 'https://site.example/' } });
  assert.ok(resolved.includes('--user-agent'), 'i flussi risolti tengono lo UA del resolver');
});

test('qualità sul lato corto, H.264 preferito', () => {
  const sort = after(args('https://youtu.be/x', { quality: '1080' }), '-S');
  assert.ok(/res:1080/.test(sort) && /vcodec:h264/.test(sort), sort);
});

test('il nome del file non viene preso dal link', () => {
  assert.strictEqual(after(args('https://youtu.be/jNQXAC9IVRw'), '-o'), '%(title)s.%(ext)s');
  assert.strictEqual(after(args('https://www.tiktok.com/@a/video/1'), '-o'), '%(title).60s [%(id)s].%(ext)s');
  assert.strictEqual(
    after(args('https://www.tiktok.com/@a/video/1', { output_template: '%(id)s.%(ext)s' }), '-o'),
    '%(id)s.%(ext)s',
  );
});

test('copertina solo nei formati che la accettano', () => {
  const wav = args('https://youtu.be/x', { format: 'audio', audio_format: 'wav', embed_thumb: true });
  assert.ok(!wav.includes('--embed-thumbnail'));
  const mp3 = args('https://youtu.be/x', { format: 'audio', audio_format: 'mp3', embed_thumb: true });
  assert.ok(mp3.includes('--embed-thumbnail'));
});

test('parti accessorie escluse al nuovo tentativo', () => {
  const settings = { subtitles: true, embed_thumb: true, metadata: true, sponsorblock: true };
  const list = args('https://youtu.be/x', settings, { drop: new Set(['subtitles', 'extras', 'sponsorblock']) });
  for (const flag of ['--write-subs', '--embed-thumbnail', '--embed-metadata', '--sponsorblock-remove']) {
    assert.ok(!list.includes(flag), flag);
  }
  assert.strictEqual(downloader.optionalPart("Unable to download video subtitles for 'en': HTTP Error 429"), 'subtitles');
  assert.strictEqual(downloader.optionalPart('Preprocessing: Unable to communicate with SponsorBlock API'), 'sponsorblock');
  assert.strictEqual(
    downloader.optionalPart('Postprocessing: Supported filetypes for thumbnail embedding are: mp3, mkv'),
    'extras',
  );
  assert.strictEqual(downloader.optionalPart('Video unavailable'), '');
});

test('errori reali di yt-dlp riconosciuti', () => {
  const kind = (message) => errors.explain(message, {}).kind;
  const cases = {
    '[TikTok] 1: TikTok is requiring login for access to this content. Use --cookies-from-browser': 'login',
    '[vimeo] 1: The web client only works when logged-in. Use --cookies': 'login',
    '[Instagram] x: Instagram sent an empty media response. Check if this post is accessible': 'login',
    '[Reddit] x: Account authentication is required. Use --cookies-from-browser': 'login',
    'Failed to decrypt with DPAPI. See https://github.com/yt-dlp/yt-dlp/issues/10927': 'cookies',
    'Could not copy Chrome cookie database. See https://github.com': 'cookies',
    'TikTok refused the public player request (40302: embed request rejected).': 'blocked',
    '[generic] Unable to download webpage: HTTP Error 403: Forbidden': 'blocked',
    '[youtube] x: Video unavailable': 'removed',
    'Unsupported URL: https://example.com/': 'unsupported',
    "Unable to download webpage: Failed to resolve 'example.invalid' (getaddrinfo failed)": 'network',
    '[x] 1: This video is DRM protected': 'drm',
    '[twitter] 1: No video could be found in this tweet': 'novideo',
    // TikTok: un post bloccato nel paese, non un blocco dell'app: inutile riprovare.
    '[TikTok] 1: Your IP address is blocked from accessing this post': 'geo',
  };
  for (const [message, expected] of Object.entries(cases)) assert.strictEqual(kind(message), expected, message);
  assert.strictEqual(errors.explain('login required', { url: 'https://vm.tiktok.com/x' }).account, 'tiktok');
});

test('tentativi di ripiego coerenti con la causa', () => {
  const cookieSources = [{ value: 'firefox:a', label: 'Firefox', ua: 'UA' }];
  const keys = (url, kind, extra = {}) =>
    downloader
      .fallbackStrategies({ url, kind, auto: true, cookieFallback: true, chosen: '', cookieSources, ...extra })
      .map((item) => item.key);
  assert.deepStrictEqual(keys('https://www.youtube.com/watch?v=x', 'removed'), []);
  assert.deepStrictEqual(keys('https://www.youtube.com/watch?v=x', 'network'), ['again']);
  // Sul muro di login di TikTok la pagina nel browser interno non serve.
  assert.deepStrictEqual(keys('https://www.tiktok.com/@a/video/1', 'login'), ['tiktok-api', 'cookies:firefox:a']);
  assert.deepStrictEqual(keys('https://www.tiktok.com/@a/video/1', 'unknown'), ['tiktok-api', 'cookies:firefox:a', 'tiktok-page']);
  // Browser aperto (database bloccato) e profili senza sessione: saltati.
  const more = [
    { value: 'brave:Default', label: 'Brave', locked: true },
    { value: 'chrome:Profile 3', label: 'Chrome 3' },
    { value: 'chrome:Profile 2', label: 'Chrome 2' },
  ];
  assert.deepStrictEqual(
    keys('https://www.tiktok.com/@a/video/1', 'login', { cookieSources: more, signedOut: ['chrome:Profile 3'] }),
    ['tiktok-api', 'cookies:chrome:Profile 2'],
  );
  assert.deepStrictEqual(keys('https://vimeo.com/76979871', 'login'), ['vimeo-player', 'cookies:firefox:a']);
  assert.deepStrictEqual(keys('https://sito.example/v', 'unsupported'), ['page']);
  assert.strictEqual(keys('https://www.instagram.com/reel/x', 'login', { usedAccount: true })[0], 'anonymous');
  assert.deepStrictEqual(keys('https://www.instagram.com/reel/x', 'login', { auto: false }), []);
});

test('avanzamento unico per video e audio, titoli con barre', () => {
  const job = { log: [], files: [], progress: 0 };
  downloader.handleLine(job, 'FORMATS|137+140');
  downloader.handleLine(job, 'DLPROGRESS| 100.0%|1MiB/s|00:00|10MiB|137');
  assert.strictEqual(job.progress, 50);
  downloader.handleLine(job, 'DLPROGRESS|  50.0%|1MiB/s|00:01|1MiB|140');
  assert.strictEqual(job.progress, 75);
  downloader.handleLine(job, 'PLAYLIST|3|Mix | estate');
  assert.strictEqual(job.playlistTotal, 3);
  assert.ok(job.playlist.includes('estate'));
  for (const timer of [job.emitTimer]) clearTimeout(timer);
});

test('riconoscimento dei siti e degli album Spotify', () => {
  assert.strictEqual(sites.siteFor('twitter.com/a/status/1').id, 'x');
  assert.strictEqual(sites.siteFor('https://nottiktok.com/x'), null);
  assert.strictEqual(links.info('https://open.spotify.com/album/abc123').playlistId, 'abc123');
});

test('cookie in formato Netscape letti da yt-dlp con lo user agent giusto', async () => {
  const text = accounts.toNetscape([
    { name: 'sessionid', value: 'abc', domain: '127.0.0.1', path: '/', hostOnly: true, httpOnly: true, secure: false },
  ]);
  assert.ok(text.includes('#HttpOnly_127.0.0.1\tFALSE\t/\tFALSE\t0\tsessionid\tabc'), text);
  if (!fs.existsSync(YTDLP)) return 'saltata la prova con yt-dlp (manca resources/ytd.exe)';

  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push(request.headers);
    response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const cookieFile = path.join(work, 'cookies.txt');
  fs.writeFileSync(cookieFile, text);
  const list = args(`http://127.0.0.1:${server.address().port}/video`, {}, { cookieFile, userAgent: 'MoliTest/1.0' });
  await new Promise((resolve) => execFile(YTDLP, ['--ignore-config', '--simulate', ...list], () => resolve()));
  server.close();
  assert.ok(seen.length, 'nessuna richiesta ricevuta');
  assert.strictEqual(seen[0].cookie, 'sessionid=abc');
  assert.strictEqual(seen[0]['user-agent'], 'MoliTest/1.0');
  return undefined;
});

test('1080p di un video verticale (selezione vera di yt-dlp)', async () => {
  if (!fs.existsSync(YTDLP)) return 'saltata: manca resources/ytd.exe';
  const format = (id, width, height, vcodec, tbr) => ({
    format_id: id,
    url: `https://example.invalid/${id}.mp4`,
    ext: 'mp4',
    width,
    height,
    vcodec,
    acodec: 'mp4a.40.2',
    tbr,
    // Come YouTube: un punteggio che cresce con la risoluzione.
    quality: Math.min(width, height),
    protocol: 'https',
  });
  const info = path.join(work, 'info.json');
  fs.writeFileSync(
    info,
    JSON.stringify({
      id: 'x',
      title: 't',
      extractor: 'generic',
      extractor_key: 'Generic',
      webpage_url: 'https://example.invalid/x',
      formats: [
        format('p576', 576, 1024, 'h264', 800),
        format('p720', 720, 1280, 'h264', 1500),
        format('p1080', 1080, 1920, 'h264', 2500),
        format('p2160', 2160, 3840, 'vp9', 9000),
        format('hevc', 1080, 1920, 'h265', 2600),
      ],
    }),
  );
  const pick = async (quality) => {
    const list = args('https://example.invalid/x', { quality });
    const sel = ['--ignore-config', '--simulate', '--load-info-json', info, '-f', after(list, '-f'), '-S', after(list, '-S')];
    return new Promise((resolve) => {
      execFile(YTDLP, [...sel, '--print', '%(format_id)s'], (error, stdout) => resolve(String(stdout).trim()));
    });
  };
  assert.strictEqual(await pick('1080'), 'p1080');
  assert.strictEqual(await pick('720'), 'p720');
  assert.strictEqual(await pick('best'), 'p2160');
  assert.strictEqual(await pick('360'), 'p576');
  return undefined;
});

test('motore scaricato solo se il checksum coincide', async () => {
  const body = Buffer.from('MZ finto yt-dlp');
  const hash = crypto.createHash('sha256').update(body).digest('hex');
  const fakeFetch = (sum) => async (url, options = {}) => {
    if (options.method === 'HEAD') {
      return { headers: new Headers({ location: `${engine.RELEASES}/tag/2026.12.06` }) };
    }
    if (String(url).endsWith('SHA2-256SUMS')) return new Response(`${'0'.repeat(64)}  yt-dlp\n${sum}  yt-dlp.exe\n`);
    return new Response(body);
  };
  assert.strictEqual(await engine.latestVersion(fakeFetch(hash)), '2026.12.06');
  const destination = path.join(work, 'ytd-download.exe');
  await engine.downloadVerified({ version: '2026.12.06', asset: 'yt-dlp.exe', destination, fetchImpl: fakeFetch(hash) });
  assert.ok(fs.readFileSync(destination).equals(body));
  await assert.rejects(
    engine.downloadVerified({
      version: '2026.12.06',
      asset: 'yt-dlp.exe',
      destination,
      fetchImpl: fakeFetch('f'.repeat(64)),
    }),
    /checksum/,
  );
  assert.ok(!fs.existsSync(destination), 'il file rifiutato va cancellato');
});

test('nessun file yt-dlp.conf e link sempre in fondo dopo --', () => {
  const list = args('https://youtu.be/x');
  assert.ok(list.includes('--ignore-config'));
  // Senza, il sorgente dell'audio prenderebbe il posto di un video omonimo appena finito.
  assert.ok(args('https://youtu.be/x', { format: 'audio' }).includes('--no-overwrites'));
  assert.deepStrictEqual(list.slice(-2), ['--', 'https://youtu.be/x']);
});

test('messaggi scritti dall’app riconosciuti anche in italiano', () => {
  const kind = (message) => errors.explain(message, {}).kind;
  assert.strictEqual(kind('yt-dlp non trovato: aggiornalo da Altre opzioni › Motore.'), 'engine');
  assert.strictEqual(kind('FFmpeg non trovato'), 'engine');
  assert.strictEqual(kind('Twitch sta ancora elaborando questo video: per ora c’è solo l’audio.'), 'twitchProcessing');
  assert.strictEqual(kind('Nessun video trovato nella pagina: il sito non espone un flusso.'), 'unsupported');
  assert.strictEqual(kind('HTTP Error 403: Forbidden — Il link del player potrebbe essere scaduto'), 'token');
});

test('titolo della pagina con apostrofi e attributi in altro ordine', () => {
  assert.strictEqual(resolver.titleFromHtml('<meta property="og:title" content="L\'attacco dei giganti">'), "L'attacco dei giganti");
  assert.strictEqual(resolver.titleFromHtml('<meta content="Titolo" property="og:title"><h1>Sinossi</h1>'), 'Titolo');
});

test('le pagine non possono puntare alla rete di casa', () => {
  for (const url of ['http://127.0.0.1/a', 'http://192.168.1.1/x', 'http://localhost:80', 'http://[::1]/', 'http://10.0.0.2', 'http://nas/', 'http://172.20.0.1']) {
    assert.ok(resolver.isLocalAddress(url), url);
  }
  for (const url of ['https://example.com', 'http://172.32.0.1', 'http://8.8.8.8', 'https://fdn.fr/', 'https://[2606:4700::1]/']) {
    assert.ok(!resolver.isLocalAddress(url), url);
  }
});

test('Twitch: qualità scelta rispettata, clip riconosciute', () => {
  const variants = [
    { group: 'chunked', height: 1080, bandwidth: 8, url: 'a' },
    { group: '480p30', height: 480, bandwidth: 2, url: 'b' },
    { group: '160p30', height: 160, bandwidth: 1, url: 'c' },
    { group: 'audio_only', height: 0, bandwidth: 0, url: 'd' },
  ];
  assert.strictEqual(twitch.pickVideo(variants, 480)[0].url, 'b');
  assert.strictEqual(twitch.pickVideo(variants, 0)[0].url, 'a');
  assert.strictEqual(twitch.pickVideo(variants, 144)[0].url, 'c');
  assert.strictEqual(links.info('https://www.twitch.tv/canale/clip/Abc').kind, 'clip');
});

test('nomi riservati da Windows ed emoji tagliate a metà', () => {
  assert.strictEqual(downloader.safeFileName('NUL'), '_NUL');
  assert.strictEqual(downloader.safeFileName('con. parte 2'), '_con. parte 2');
  assert.strictEqual(downloader.safeFileName('Conte'), 'Conte');
  assert.ok(downloader.safeFileName(`${'a'.repeat(89)}🎵`).isWellFormed());
});

test('yt-dlp vero: audio, video omonimo e playlist dal nome lungo', async () => {
  if (!fs.existsSync(YTDLP)) return 'saltata: manca resources/ytd.exe';
  const ffmpeg = require('ffmpeg-static');
  const clip = path.join(work, 'sorgente.mp4');
  const run = (file, list) =>
    new Promise((resolve) => execFile(file, list, { encoding: 'utf8' }, (error, stdout) => resolve(String(stdout))));
  await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=64x64:rate=10', '-f', 'lavfi', '-i', 'sine', '-t', '1', '-pix_fmt', 'yuv420p', clip]);
  const body = fs.readFileSync(clip);
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': body.length });
    response.end(request.method === 'HEAD' ? undefined : body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const home = path.join(work, 'uscita');
  const download = async (name, extra = {}) => {
    const job = { log: [], files: [] };
    const list = downloader.buildArgs(
      `http://127.0.0.1:${server.address().port}/${name}.mp4`,
      { output_dir: home, format: 'audio' },
      '',
      path.dirname(ffmpeg),
      process.execPath,
      { tempDir: path.join(work, 'temp'), ...extra },
    );
    for (const line of (await run(YTDLP, list)).split(/\r?\n/)) downloader.handleLine(job, line);
    downloader.removeAudioSources(job);
    return job;
  };
  try {
    fs.mkdirSync(home, { recursive: true });
    // Il video dell'utente con lo stesso nome non va né usato male né cancellato.
    fs.copyFileSync(clip, path.join(home, 'mio.mp4'));
    await download('mio');
    assert.deepStrictEqual(fs.readdirSync(home).sort(), ['mio.mp3', 'mio.mp4']);
    const again = await download('mio');
    assert.ok(/già un file/.test(downloader.existingWarning(again)), 'manca l’avviso del file già presente');
    // Senza omonimi il sorgente scaricato non resta in giro.
    await download('solo');
    assert.ok(!fs.existsSync(path.join(home, 'solo.mp4')) && fs.existsSync(path.join(home, 'solo.mp3')));
    const folder = 'Le più belle canzoni italiane degli anni Ottanta e Novanta (Remastered Deluxe Edition)';
    await download('uno', { title: 'Artista - Prima', playlistFolder: folder });
    await download('due', { title: 'Artista - Seconda', playlistFolder: folder });
    assert.deepStrictEqual(fs.readdirSync(path.join(home, folder)).sort(), ['Artista - Prima.mp3', 'Artista - Seconda.mp3']);
  } finally {
    server.close();
  }
  return undefined;
});

async function run() {
  let passed = 0;
  for (const { name, fn } of tests) {
    try {
      const note = await fn();
      console.log(`ok - ${name}${note ? ` (${note})` : ''}`);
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
