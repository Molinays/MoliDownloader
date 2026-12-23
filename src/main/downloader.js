/* MoliDowloader — Copyright © 2026 Molinays · SPDX-License-Identifier: MIT */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { spawn, spawnSync, execFile } = require('child_process');
const { EventEmitter } = require('events');
const binaries = require('./binaries');
const browsers = require('./browsers');
const resolver = require('./resolver');
const spotify = require('./spotify');
const tiktok = require('./tiktok');
const twitch = require('./twitch');
const accounts = require('./accounts');
const sites = require('../shared/sites');
const links = require('../shared/links');
const errors = require('../shared/errors');
const prefs = require('./settings');

const DEFAULT_TEMPLATE = '%(title)s.%(ext)s';
const DESCRIPTION_SITES = ['tiktok', 'instagram', 'x', 'facebook'];

const jobs = new Map();
// Cartelle temporanee dei download in corso: contengono anche i cookie degli
// account, quindi vanno cancellate pure se l'app si chiude a meta`.
const tempDirs = new Set();
const queue = [];
let active = 0;
const emitter = new EventEmitter();

/** Download attivi insieme: valore scelto nelle impostazioni (default 2). */
function maxActive() {
  try {
    const value = Number(prefs.get().maxParallel);
    if (Number.isFinite(value) && value > 0) return Math.min(8, Math.max(1, value));
  } catch {
    /* impostazioni non ancora leggibili: resta il default */
  }
  return 2;
}

/** Browser installati di cui yt-dlp può leggere i cookie. */
function installedBrowsers() {
  return browsers.detect().map((browser) => browser.id);
}

const BROWSER_NAMES = {
  chrome: 'Chrome',
  edge: 'Edge',
  brave: 'Brave',
  vivaldi: 'Vivaldi',
  chromium: 'Chromium',
  opera: 'Opera',
  firefox: 'Firefox',
};

/** Host normalizzato, senza www. */
function hostOf(rawUrl) {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Siti che rispondono "login required" senza una sessione: per questi i
 * cookie vanno provati prima del tentativo anonimo, non dopo.
 */
const GATED_HOSTS = [
  'tiktok.com',
  'instagram.com',
  'facebook.com',
  'x.com',
  'twitter.com',
  'reddit.com',
  'threads.net',
  'vk.com',
  'bilibili.com',
  'weibo.com',
  'twitch.tv',
  'youtube.com',
  'youtu.be',
];

function isLoginGated(rawUrl) {
  const host = hostOf(rawUrl);
  if (!host) return false;
  return GATED_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * Siti che senza sessione non servono proprio nulla: qui i cookie del browser
 * vengono prima del tentativo anonimo, per non perdere un giro a vuoto.
 * YouTube resta fuori: funziona anche senza account.
 */
const COOKIE_FIRST_HOSTS = ['tiktok.com', 'instagram.com', 'facebook.com', 'threads.net', 'x.com', 'twitter.com'];

function prefersCookiesFirst(rawUrl) {
  const host = hostOf(rawUrl);
  if (!host) return false;
  return COOKIE_FIRST_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function newId() {
  return crypto.randomBytes(4).toString('hex');
}

function toFileUrl(filePath) {
  return pathToFileURL(path.resolve(filePath)).href;
}

function publicJob(job) {
  return {
    id: job.id,
    url: job.url,
    title: job.title,
    status: job.status,
    progress: job.progress,
    speed: job.speed,
    eta: job.eta,
    size: job.size,
    files: job.files,
    error: job.error,
    errorInfo: job.errorInfo || null,
    warning: job.warning || '',
    note: job.note || '',
    playlist: job.playlist || '',
    playlistTotal: job.playlistTotal || 0,
    playlistKind: job.playlistKind || '',
    linkKind: job.linkKind || '',
    source: job.source || '',
    resolvedFrom: job.resolvedFrom || '',
    thumb: job.thumb || '',
    aspect: job.aspect || 0,
    site: job.site || '',
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

function emit(job, immediate = false) {
  // Un job tolto dalla coda (Rimuovi, Riprova) puo` finire di chiudersi dopo:
  // un suo evento farebbe ricomparire la scheda.
  if (!job || jobs.get(job.id) !== job) return;
  if (immediate) {
    if (job.emitTimer) {
      clearTimeout(job.emitTimer);
      job.emitTimer = null;
    }
    emitter.emit('update', publicJob(job));
    return;
  }
  if (job.emitTimer) return;
  job.emitTimer = setTimeout(() => {
    job.emitTimer = null;
    emitter.emit('update', publicJob(job));
  }, 250);
}

function addLog(job, line) {
  if (!line) return;
  job.log.push(line);
  if (job.log.length > 500) job.log.splice(0, job.log.length - 500);
}

/** Percorso dal print di yt-dlp: JSON (nuovo) o testo semplice (vecchie versioni). */
function fileFromLine(line) {
  const raw = String(line || '').replace(/^FILE\|/, '').trim();
  if (!raw) return '';
  if (raw.startsWith('"')) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed === 'string') return parsed;
    } catch {
      /* non era JSON: resta il testo */
    }
  }
  return raw.replace(/^["']|["']$/g, '');
}

function addFile(job, filePath) {
  if (!filePath) return;
  const cleaned = filePath.trim().replace(/^["']|["']$/g, '');
  if (!cleaned) return;
  let stat;
  try {
    stat = fs.statSync(cleaned);
  } catch {
    return;
  }
  if (!stat.isFile()) return;
  const resolved = path.resolve(cleaned);
  if (job.files.some((f) => f.path === resolved)) return;
  job.files.push({
    path: resolved,
    url: toFileUrl(resolved),
    name: path.basename(resolved),
    size: stat.size,
  });
}

/** Nomi che Windows riserva ai dispositivi: "NUL.mp4" non e` un file. */
const RESERVED_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)(?=\s*(?:\.|$))/i;

function safeFileName(value) {
  const cleaned = String(value || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  // Windows ha un limite di percorso: un nome lungo quanto una sinossi fa
  // fallire la scrittura dei frammenti (ENOENT ...part-Frag).
  return cleaned
    .slice(0, 90)
    .replace(/[\ud800-\udbff]$/, '') // emoji tagliata a meta`
    .replace(/[. ]+$/g, '')
    .replace(RESERVED_NAMES, '_$1');
}

/** Titoli dei player che non dicono nulla sul video: meglio il link. */
const GENERIC_TITLES = /^(?:vixcloud|vixsrc|megaplay|player|video|stream|playlist|master|index|untitled|home|watch)$/i;

function usableTitle(value) {
  const clean = safeFileName(value);
  return clean && !GENERIC_TITLES.test(clean) ? clean : '';
}

/** Titolo leggibile ricavato dal link, quando la pagina non ne dichiara uno. */
function titleFromUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = decodeURIComponent(segments.pop() || '').replace(/\.(?:html?|php|m3u8|mp4)$/i, '');
    const cleaned = last.replace(/[-_.]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned || /^\d+$/.test(cleaned)) return '';
    const words = cleaned.split(' ').map((word) => {
      const lower = word.toLowerCase();
      if (['ita', 'sub', 'hd', '4k', 'ova'].includes(lower)) return lower.toUpperCase();
      if (lower === 'ep' || lower === 'episode') return 'Episode';
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    });
    return safeFileName(words.join(' '));
  } catch {
    return '';
  }
}

function parseClock(clock) {
  if (!clock) return '';
  const match = String(clock).trim().match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  if (!match) return '';
  return clock.trim();
}

const PHASES = [
  ['[Merger]', 'Unisco video e audio…'],
  ['[ExtractAudio]', 'Converto l’audio…'],
  ['[EmbedThumbnail]', 'Aggiungo la copertina…'],
  ['[Metadata]', 'Scrivo le informazioni del file…'],
  ['[SponsorBlock]', 'Cerco i segmenti sponsor…'],
  ['[ModifyChapters]', 'Tolgo i segmenti sponsor…'],
  ['[EmbedSubtitle]', 'Inserisco i sottotitoli…'],
];

/** Copertina scaricata a pezzi, con un tetto: oltre il limite si rinuncia. */
async function readLimited(response, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > limit) return Buffer.alloc(0);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Cartella delle miniature della coda (temporanea, svuotata all'avvio). */
function thumbsDir() {
  return path.join(os.tmpdir(), 'molidowloader-thumbs');
}

/**
 * Scarica la copertina per la coda. Non blocca nulla: se il sito la rifiuta
 * la scheda resta con il riquadro colorato.
 */
async function fetchThumb(job) {
  try {
    const url = new URL(job.thumbUrl);
    // L'indirizzo lo decide il sito: non deve far bussare l'app nella rete di casa.
    if (resolver.isLocalAddress(url.href) && !resolver.isLocalAddress(job.url)) return;
    const response = await fetch(url, {
      signal: AbortSignal.timeout(10000),
      headers: { 'user-agent': resolver.UA || 'Mozilla/5.0', referer: `${new URL(job.url).origin}/` },
    });
    if (!response.ok) return;
    const type = String(response.headers.get('content-type') || '');
    if (!/^image\/(?:jpeg|png|webp|gif|avif)/i.test(type)) return;
    const buffer = await readLimited(response, 8 * 1024 * 1024);
    if (!buffer.length) return;
    const ext = (type.match(/image\/(\w+)/) || [])[1] || 'jpg';
    fs.mkdirSync(thumbsDir(), { recursive: true });
    const file = path.join(thumbsDir(), `${job.id}.${ext}`);
    fs.writeFileSync(file, buffer);
    job.thumb = toFileUrl(file);
    emit(job, true);
  } catch {
    /* miniatura facoltativa */
  }
}

function handleLine(job, rawLine) {
  const line = rawLine.replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
  if (!line) return;
  // L'avanzamento arriva molte volte al secondo: nel log resta solo cio` che
  // serve a capire un errore (titoli, file, messaggi del sito).
  if (!line.startsWith('DLPROGRESS|')) addLog(job, line);
  // Contati a parte: nelle playlist lunghe il log perde le righe piu` vecchie.
  // La seconda forma e` di un'opzione rifiutata (es. limite di banda scritto male).
  if (/^(?:ERROR:|yt-dlp\S*: error:)/.test(line)) (job.errorLines = job.errorLines || []).push(line);

  if (line.startsWith('TITLE|')) {
    const title = line.slice(6).trim();
    // Per i link dei player yt-dlp vede solo il nome della playlist: resta il
    // titolo letto dalla pagina del sito. I brani Spotify tengono il nome
    // pulito "Artista - Titolo" invece del titolo del video trovato.
    if (title && !job.lockedTitle && (!job.resolvedFrom || !usableTitle(job.title))) job.title = title;
    if (usableTitle(job.title)) job.artifactPrefix = usableTitle(job.title);
    emit(job, true);
    return;
  }

  if (line.startsWith('THUMB|')) {
    // Copertina e formato del video: la coda mostra la miniatura con le
    // proporzioni vere (verticale per TikTok e Shorts). Solo la prima voce.
    const [, width, height, site, ...urlParts] = line.split('|');
    const w = parseInt(width, 10);
    const h = parseInt(height, 10);
    if (w > 0 && h > 0 && !job.aspect) job.aspect = Math.round((w / h) * 1000) / 1000;
    if (site && !/^(?:NA|None)$/i.test(site) && !job.site) job.site = site.trim();
    const url = urlParts.join('|').trim();
    if (/^https?:\/\//i.test(url) && !job.thumbUrl) {
      job.thumbUrl = url;
      fetchThumb(job);
    }
    emit(job, true);
    return;
  }

  if (line.startsWith('PLAYLIST|')) {
    // Il nome sta in fondo: puo` contenere a sua volta il carattere "|".
    const [, totalRaw, ...nameRaw] = line.split('|');
    const name = nameRaw.join('|').trim();
    const total = parseInt(totalRaw, 10);
    // Solo una playlist vera: le ricerche (ytsearch1) dichiarano un titolo di
    // playlist con una sola voce e non devono diventare un gruppo in coda.
    if (name && Number.isFinite(total) && total > 1 && !/^(?:NA|None|Unknown)$/i.test(name)) {
      job.playlist = safeFileName(name).slice(0, 90) || job.playlist;
      job.playlistTotal = total;
      job.playlistKind = job.playlistKind || 'link';
      job.note = `Playlist · ${total} elementi`;
      emit(job, true);
    }
    return;
  }

  if (line.startsWith('ITEM|')) {
    const [, indexRaw, totalRaw, ...titleParts] = line.split('|');
    const titleRaw = titleParts.join('|');
    const index = parseInt(indexRaw, 10);
    const total = parseInt(totalRaw, 10);
    if (Number.isFinite(index) && Number.isFinite(total) && total > 1) {
      job.manyItems = true;
      const label = job.playlist ? 'Playlist' : 'Elemento';
      job.note = `${label} ${index}/${total}${titleRaw ? ` · ${titleRaw.trim().slice(0, 80)}` : ''}`;
      emit(job, true);
    }
    return;
  }

  if (line.startsWith('FILE|')) {
    addFile(job, fileFromLine(line));
    emit(job, true);
    return;
  }

  // Video e audio arrivano come due file: la barra li conta insieme, invece
  // di arrivare al 100% e ripartire da zero.
  if (line.startsWith('FORMATS|')) {
    job.parts = line.slice(8).trim().split('+');
    return;
  }

  if (line.startsWith('DLPROGRESS|')) {
    const [, percentRaw, speedRaw, etaRaw, sizeRaw, formatId] = line.split('|');
    let percent = parseFloat(String(percentRaw).replace('%', '').trim());
    const parts = job.parts || [];
    if (parts.length > 1) {
      const part = parts.indexOf(String(formatId || '').trim());
      percent = part < 0 ? NaN : (part * 100 + percent) / parts.length;
    }
    if (Number.isFinite(percent)) {
      job.progress = Math.max(0, Math.min(100, Math.round(percent * 10) / 10));
    }
    const speed = (speedRaw || '').trim();
    if (speed && speed !== 'NA' && speed !== 'Unknown') job.speed = speed;
    const eta = parseClock(etaRaw);
    if (eta) job.eta = eta;
    const size = (sizeRaw || '').trim();
    if (size && size !== 'NA' && size !== 'N/A') job.size = size;
    emit(job);
    return;
  }

  // Dopo il download restano i passaggi di FFmpeg: la scheda dice quale.
  const phase = PHASES.find(([prefix]) => line.startsWith(prefix));
  if (phase) {
    if (!job.playlist) job.note = phase[1];
    job.speed = '';
    job.eta = '';
    emit(job, true);
  }

  // Fallback per versioni di yt-dlp senza progress-template.
  if (line.startsWith('[download]') && line.includes('%')) {
    const percentMatch = line.match(/(\d+(?:\.\d+)?)%/);
    if (percentMatch) {
      job.progress = Math.max(0, Math.min(100, Math.round(Number(percentMatch[1]) * 10) / 10));
    }
    const speedMatch = line.match(/\bat\s+([\d.]+\s*[KMGT]i?B\/s)/i);
    if (speedMatch) job.speed = speedMatch[1].replace(/\s+/g, '');
    const etaMatch = line.match(/ETA\s+(\d+:\d+(?::\d+)?)/i);
    if (etaMatch) job.eta = etaMatch[1];
    emit(job);
  }

  // I file finiti arrivano da FILE|: queste righe servono solo a sapere che
  // cosa ha spostato yt-dlp e che cosa c'era gia`.
  const moved = line.match(/^\[MoveFiles\] Moving file ".+" to "(.+)"$/);
  if (moved) (job.moved = job.moved || []).push(moved[1]);
  const existing = line.match(/^\[download\] (.+) has already been downloaded$/);
  if (existing) (job.existing = job.existing || []).push(existing[1]);
}

/**
 * Per l'audio yt-dlp scarica prima un file sorgente (webm, mp4) e poi lo
 * cancella. Con un video dallo stesso nome gia` in cartella userebbe quello, e
 * lo cancellerebbe: per questo si passa -k e qui si toglie solo il sorgente che
 * yt-dlp ha appena spostato, mai un file che c'era prima.
 */
function removeAudioSources(job) {
  const kept = new Set(job.files.map((file) => file.path.toLowerCase()));
  for (const moved of job.moved || []) {
    const file = path.resolve(moved);
    if (kept.has(file.toLowerCase()) || !/\.(?:webm|mp4|m4a|mkv|mov|flv|ts|ogg|opus|mp3|aac|wav|flac|weba|3gp)$/i.test(file)) continue;
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* file in uso: resta nella cartella */
    }
  }
  job.moved = [];
}

/** Avviso per i file che erano gia` nella cartella e non sono stati riscaricati. */
function existingWarning(job) {
  const existing = new Set((job.existing || []).map((file) => path.resolve(file).toLowerCase()));
  const count = job.files.filter((file) => existing.has(file.path.toLowerCase())).length;
  if (!count) return '';
  return job.files.length === 1
    ? 'Nella cartella c’era già un file con questo nome: non è stato scaricato di nuovo.'
    : `${count} ${count === 1 ? 'era' : 'erano'} già nella cartella: non ${count === 1 ? 'è stato scaricato' : 'sono stati scaricati'} di nuovo.`;
}

function buildArgs(url, settings, ytdlpPath, ffmpegDir, jsRuntime, extra = {}) {
  const outputDir = (settings.output_dir || '').trim() || path.join(os.homedir(), 'Downloads');
  const chosenTemplate = (settings.output_template || '').trim() || DEFAULT_TEMPLATE;
  // Su questi siti il "titolo" e` la descrizione: due video diversi possono
  // avere la stessa ("#fyp"), e il secondo risulterebbe gia` scaricato.
  const fallbackTemplate =
    chosenTemplate === DEFAULT_TEMPLATE && DESCRIPTION_SITES.includes((sites.siteFor(url) || {}).id)
      ? '%(title).60s [%(id)s].%(ext)s'
      : chosenTemplate;
  const title = usableTitle(extra.title);
  // Il titolo della pagina è il nome del file: il flusso HLS da solo
  // porterebbe il nome dell'id del CDN (es. 74657.mp4).
  const suffix = title && extra.titleId ? ` [${safeFileName(extra.titleId)}]` : '';
  const baseTemplate = title
    ? `${(suffix ? title.slice(0, 60).trim() : title).replace(/%/g, '%%')}${suffix}.%(ext)s`
    : fallbackTemplate;
  // Le playlist finiscono in una cartella col loro nome. Per i link YouTube
  // (e simili) il nome lo decide yt-dlp con %(playlist_title)s; per Spotify,
  // che espande i brani in job separati, il nome arriva già dall'album.
  const folderTemplate =
    extra.playlistFolder === 'auto'
      ? '%(playlist_title).90s'
      : extra.playlistFolder
        ? safeFileName(extra.playlistFolder).replace(/%/g, '%%')
        : '';
  const inFolder = Boolean(folderTemplate) && !/%\(playlist_(?:title|id|index)\)s/.test(baseTemplate);
  // Il limite di 90 caratteri di yt-dlp conta anche la cartella: con una
  // playlist dal nome lungo i titoli sparivano e i brani finivano tutti nello
  // stesso file. In cartella il titolo si accorcia da solo e il limite sale.
  const template = inFolder
    ? `${folderTemplate}/${baseTemplate === DEFAULT_TEMPLATE ? '%(title).90s.%(ext)s' : baseTemplate}`
    : baseTemplate;
  fs.mkdirSync(outputDir, { recursive: true });

  const fmt = settings.format === 'audio' ? 'audio' : 'video';
  const quality = String(settings.quality || 'best');
  const retries = Math.max(1, Math.min(99, parseInt(settings.retries, 10) || 10));
  const fragments = Math.max(1, Math.min(16, parseInt(settings.concurrent_fragments, 10) || 8));
  const args = [
    // Un yt-dlp.conf lasciato nella cartella dei download verrebbe letto ed
    // eseguito (anche --exec): contano solo le impostazioni dell'app.
    '--ignore-config',
    // --print azzittisce yt-dlp: senza questo la coda non sa quando unisce,
    // converte o trova un file gia` scaricato.
    '--no-quiet',
    '--color',
    'no_color',
    '--newline',
    '--progress',
    '--progress-template',
    'download:DLPROGRESS|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress._total_bytes_str,progress._total_bytes_estimate_str)s|%(info.format_id)s',
    // Titoli con accenti ed emoji: senza, su Windows escono in cp1252.
    '--encoding',
    'utf-8',
    '--no-simulate',
    '--print',
    'before_dl:PLAYLIST|%(n_entries)s|%(playlist_title)s',
    '--print',
    'before_dl:FORMATS|%(format_id)s',
    '--print',
    'before_dl:ITEM|%(playlist_index)s|%(n_entries)s|%(title)s',
    '--print',
    'before_dl:TITLE|%(title)s',
    '--print',
    'before_dl:THUMB|%(width)s|%(height)s|%(extractor_key)s|%(thumbnail)s',
    '--print',
    // )j = stringa JSON: su Windows la console altrimenti perde emoji e
    // caratteri accentati nel percorso, e il file non viene registrato.
    'after_move:FILE|%(filepath)j',
    '--no-mtime',
    '--trim-filenames',
    inFolder ? '181' : '90',
    '--windows-filenames',
    '--replace-in-metadata',
    'title',
    '(?i)^(con|prn|aux|nul|com\\d|lpt\\d)(?=\\s*(?:\\.|$))',
    '_\\1',
    // `-o` deve restare relativo: con un percorso assoluto yt-dlp ignora
    // `--paths temp:`, lasciando i frammenti .part nella cartella finale.
    '--paths',
    `home:${outputDir}`,
    ...(extra.tempDir ? ['--paths', `temp:${extra.tempDir}`] : []),
    '-o',
    template,
    '--retries',
    String(retries),
    '--fragment-retries',
    String(retries),
    '--concurrent-fragments',
    String(fragments),
    // YouTube (e altri CDN) limitano la velocità di ogni singola richiesta:
    // scaricare a blocchi da 10 MB e con un buffer più grande evita il throttle.
    '--http-chunk-size',
    '10M',
    '--buffer-size',
    '1M',
    '--socket-timeout',
    '30',
  ];
  if (ffmpegDir) {
    args.push('--ffmpeg-location', ffmpegDir);
  }

  const headers = extra.headers || {};
  // Senza una sessione o un player risolto dall'app, lo user agent lo sceglie
  // yt-dlp: forzarne uno rompe l'imitazione del browser di certi estrattori.
  const userAgent = extra.userAgent || headers['user-agent'] || (extra.headers ? resolver.UA : '');
  if (userAgent) args.push('--user-agent', userAgent);
  if (headers.referer) args.push('--add-header', `Referer:${headers.referer}`);
  if (headers.origin) args.push('--add-header', `Origin:${headers.origin}`);
  if (extra.impersonate) args.push('--impersonate', 'chrome', '--extractor-args', 'generic:impersonate');

  // yt-dlp richiede un runtime JavaScript per le sfide di YouTube.
  // Usiamo Electron stesso in modalità Node, senza dipendenze esterne.
  args.push('--js-runtimes', `node:${jsRuntime || process.execPath}`);

  const audioFormat = String(settings.audio_format || 'mp3');
  if (fmt === 'audio') {
    // --no-overwrites: se nel frattempo un altro download ha creato il video
    // omonimo, il sorgente dell'audio resta in temp invece di prenderne il posto.
    args.push('-x', '-k', '--no-overwrites', '--audio-format', audioFormat);
    if (audioFormat === 'm4a') args.push('-S', 'lang,quality,acodec:aac');
    const bitrate = String(settings.audio_quality || '192').replace(/[^0-9]/g, '');
    if (bitrate && audioFormat !== 'wav' && audioFormat !== 'flac') {
      args.push('--audio-quality', `${bitrate}K`);
    }
  } else {
    // "res" e` il lato corto: un video verticale 1080x1920 conta come 1080p.
    // Se la qualita` chiesta non c'e`, yt-dlp prende la piu` vicina. A parita`
    // di risoluzione vincono H.264 e AAC, che si aprono ovunque.
    const res = ['2160', '1440', '1080', '720', '480', '360'].includes(quality) ? `res:${quality}` : 'res';
    args.push(
      '-f',
      'bv*+ba/b',
      '-S',
      `lang,${res},fps,vcodec:h264,acodec:aac`,
      '--merge-output-format',
      'mp4',
    );
  }

  if (!settings.playlist) args.push('--no-playlist');
  const drop = extra.drop || new Set();
  if (settings.subtitles && !drop.has('subtitles')) {
    args.push('--write-subs', '--write-auto-subs', '--sub-langs', (settings.sub_langs || 'en').trim() || 'en');
    if (settings.embed_subs) args.push('--embed-subs');
  }
  // WAV e AAC grezzo non hanno posto per la copertina: yt-dlp fallirebbe.
  const canEmbed = fmt === 'video' || !['wav', 'aac'].includes(audioFormat);
  if (settings.embed_thumb && canEmbed && !drop.has('extras')) args.push('--embed-thumbnail');
  if (settings.metadata && !drop.has('extras')) {
    args.push('--embed-metadata');
    // Nelle proprietà del file deve restare solo il nome: niente campo Titolo.
    args.push('--replace-in-metadata', 'post_process:title', '.*', '');
  }
  if (settings.sponsorblock && !drop.has('sponsorblock')) {
    args.push('--sponsorblock-remove', 'sponsor,intro,outro,selfpromo,interaction');
  }
  if ((settings.rate_limit || '').trim()) args.push('-r', settings.rate_limit.trim());
  // Un solo --cookies-from-browser per tentativo: vince quello della strategia.
  // noCookies serve ai link diretti (TikTok): li` i cookie non servono e un
  // browser aperto farebbe fallire il download.
  if (extra.cookieFile) args.push('--cookies', extra.cookieFile);
  else if (extra.cookies) args.push('--cookies-from-browser', extra.cookies);
  else if (!extra.noCookies && (settings.cookies_from || '').trim()) {
    args.push('--cookies-from-browser', settings.cookies_from.trim());
  }
  if ((settings.proxy || '').trim()) args.push('--proxy', settings.proxy.trim());
  if (settings.geo_bypass) args.push('--geo-bypass');

  args.push('--', url);
  return args;
}

function killTree(proc) {
  if (!proc || !proc.pid) return;
  if (binaries.isWin) {
    try {
      execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {});
    } catch {
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
    }
  } else {
    try {
      proc.kill('SIGTERM');
      setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, 1500);
    } catch {
      /* ignore */
    }
  }
}

/** True se il file contiene una traccia video (non solo audio). */
function probeHasVideo(filePath, ffprobePath) {
  return new Promise((resolve) => {
    if (!filePath || !ffprobePath) {
      resolve(true);
      return;
    }
    execFile(
      ffprobePath,
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', filePath],
      { windowsHide: true, timeout: 20000 },
      (error, stdout) => {
        if (error) {
          resolve(true);
          return;
        }
        resolve(/video/i.test(String(stdout || '')));
      },
    );
  });
}

function isTwitchUrl(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'twitch.tv' || host.endsWith('.twitch.tv');
  } catch {
    return false;
  }
}

/** Esegue yt-dlp e restituisce il codice di uscita. */
function runYtDlp(job, executable, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(executable, args, {
      cwd: job.settings.output_dir || process.cwd(),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    job.proc = proc;

    // Un buffer per flusso: stdout e stderr mescolati spezzerebbero le righe.
    const rest = [];
    for (const stream of [proc.stdout, proc.stderr]) {
      const index = rest.push('') - 1;
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        const lines = (rest[index] + chunk).split(/\r?\n|\r/);
        rest[index] = lines.pop() || '';
        for (const line of lines) handleLine(job, line);
      });
    }

    proc.on('error', reject);
    proc.on('close', (code) => {
      for (const line of rest) if (line.trim()) handleLine(job, line);
      resolve(code);
    });
  });
}

/** Ultimo errore del tentativo in corso. */
function lastError(job) {
  const line = (job.errorLines || []).at(-1) || '';
  return line.replace(/^(?:ERROR:|yt-dlp\S*: error:)\s*/i, '').slice(0, 400);
}

/** Risolve il link del sito con il resolver dedicato, con un nuovo tentativo. */
async function resolveLink(job) {
  let resolved = null;
  let resolveError = null;
  const cancelled = () => job.cancelled;
  for (let attempt = 0; attempt < 2 && !resolved && !job.cancelled; attempt += 1) {
    if (attempt > 0) {
      addLog(job, '[app] Resolving the link again...');
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
    try {
      resolved = await resolver.resolve(job.url, (line) => addLog(job, `[resolve] ${line}`), { cancelled });
    } catch (error) {
      resolveError = error;
    }
  }
  if (!resolved) throw resolveError || new Error('Annullato');
  if (resolved.title && !job.title) job.title = resolved.title;
  job.resolvedFrom = job.url;
  emit(job, true);
  return resolved;
}

function isPartialFile(name) {
  return /\.(?:part|ytdl|temp)(?:$|[.-])/i.test(name) || /\.part-Frag\d+/i.test(name);
}

/** True se il file appartiene a un altro download ancora in corso. */
function ownedByAnotherJob(job, name) {
  for (const [id, other] of jobs) {
    if (id === job.id || !['queued', 'running'].includes(other.status)) continue;
    const stem = String(other.artifactPrefix || '').slice(0, 24);
    if (!stem) return true; // nessun indizio: non rischiare di rompere l'altro job
    if (name.startsWith(stem)) return true;
  }
  return false;
}

/** Elimina i .part/.ytdl/.temp rimasti dopo un annullamento o un errore. */
async function removeJobLeftovers(job, tempDir) {
  const outputDir = String((job.settings && job.settings.output_dir) || '').trim();
  const prefix = String(job.artifactPrefix || '');
  // yt-dlp puo` aver troncato il nome a 90 caratteri: confronta la parte
  // iniziale, che resta identica anche per i file .part-Frag.
  const stem = prefix.slice(0, 24);

  // Due passate: dopo un kill i frammenti possono comparire con qualche
  // centinaio di millisecondi di ritardo rispetto alla chiusura del processo.
  for (let pass = 0; pass < 2; pass += 1) {
    if (pass > 0) await new Promise((resolve) => setTimeout(resolve, 700));
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        /* file già chiusi o cartella rimossa */
      }
    }
    // Senza un nome non si sa quali siano i propri: in cartella potrebbe esserci
    // il .part di un altro programma (Firefox usa la stessa estensione).
    if (!outputDir || !stem) continue;
    let names = [];
    try {
      names = fs.readdirSync(outputDir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!isPartialFile(name)) continue;
      if (!name.startsWith(stem)) continue;
      if (ownedByAnotherJob(job, name)) continue;
      const file = path.join(outputDir, name);
      try {
        const stat = fs.statSync(file);
        if (!stat.isFile()) continue;
        // Non toccare file creati da download precedenti.
        if (job.startedAt && stat.mtimeMs + 5000 < job.startedAt) continue;
        fs.rmSync(file, { force: true });
        addLog(job, `[app] Removed partial file: ${name}`);
      } catch {
        /* file già rimosso dal processo */
      }
    }
  }
}

/** Errori per cui riprovare in un altro modo non serve. */
const FINAL_KINDS = new Set(['removed', 'geo', 'live', 'drm', 'novideo', 'disk', 'engine']);
/** Errori che si risolvono con una sessione. */
const LOGIN_KINDS = new Set(['login', 'private', 'members', 'cookies']);
/** Errori che un yt-dlp piu` recente puo` risolvere. */
const ENGINE_KINDS = new Set(['unsupported', 'format', 'blocked', 'unknown']);
const MAX_COOKIE_SOURCES = 6;

/** Parte accessoria che ha fatto fallire il download: si riprova senza. */
function optionalPart(message) {
  const text = String(message || '');
  if (/subtitle/i.test(text)) return 'subtitles';
  if (/sponsorblock/i.test(text)) return 'sponsorblock';
  if (/thumbnail|postprocessing:.*(?:metadata|embed)/i.test(text)) return 'extras';
  return '';
}

const PART_WARNINGS = {
  subtitles: 'Salvato senza sottotitoli: il sito non li ha forniti.',
  sponsorblock: 'Salvato con i segmenti sponsor: SponsorBlock non ha risposto.',
  extras: 'Salvato senza copertina e informazioni: non è stato possibile aggiungerle.',
};

/** Player pubblico di Vimeo, che non chiede l'accesso come la pagina normale. */
function vimeoPlayerUrl(rawUrl) {
  const match = String(rawUrl || '').match(/^https?:\/\/(?:www\.)?vimeo\.com\/(\d+)(?:\/([0-9a-f]+))?\/?(?:[?#]|$)/i);
  if (!match) return '';
  return `https://player.vimeo.com/video/${match[1]}${match[2] ? `?h=${match[2]}` : ''}`;
}

/**
 * Dopo un fallimento, le strategie che hanno ancora senso, in ordine. La prima
 * non ancora provata e` la prossima; un elenco vuoto significa fermarsi.
 */
function fallbackStrategies(context) {
  const { url, kind, auto, cookieFallback, chosen, usedAccount, cookieSources = [], signedOut = [] } = context;
  const list = [];
  if (!auto || FINAL_KINDS.has(kind)) return list;
  if (kind === 'network') return [{ key: 'again', label: 'di nuovo', wait: 3000 }];

  const isTikTok = tiktok.isTikTok(url);
  const gated = isLoginGated(url);
  const anonymous = { key: 'anonymous', label: usedAccount ? 'senza il tuo account' : 'senza accesso', noCookies: true };

  if (usedAccount) list.push(anonymous);
  if (isTikTok) list.push({ key: 'tiktok-api', label: 'player pubblico di TikTok', tiktok: true });
  const player = vimeoPlayerUrl(url);
  if (player) list.push({ key: 'vimeo-player', label: 'player incorporato di Vimeo', url: player, noCookies: true });
  if (kind === 'blocked' && !isTikTok) {
    list.push({ key: 'impersonate', label: 'come un browser normale', impersonate: true });
  }

  const wantsSession = LOGIN_KINDS.has(kind) || (gated && ENGINE_KINDS.has(kind));
  if (cookieFallback && wantsSession) {
    // Un browser aperto tiene bloccato il database (yt-dlp fallirebbe subito) e
    // un profilo senza la sessione del sito non cambia la risposta: si saltano.
    const skip = new Set(signedOut);
    const usable = cookieSources.filter((item) => item.value !== chosen && !item.locked && !skip.has(item.value));
    for (const source of usable.slice(0, MAX_COOKIE_SOURCES)) {
      list.push({ key: `cookies:${source.value}`, label: `accesso da ${source.label}`, cookies: source.value, ua: source.ua });
    }
  }
  if (chosen && !usedAccount) list.push(anonymous);

  // Senza sessione TikTok rimanda alla pagina di accesso anche nel browser
  // interno: aprirla costerebbe un minuto e mezzo per niente.
  if (isTikTok) {
    if (!LOGIN_KINDS.has(kind)) list.push({ key: 'tiktok-page', label: 'player di TikTok', resolve: true });
  }
  // La ricerca nella pagina serve ai siti sconosciuti: sui grandi siti
  // troverebbe solo la schermata di accesso.
  else if (!gated && ENGINE_KINDS.has(kind)) {
    list.push({ key: 'page', label: 'cerco il video nella pagina', resolve: true });
  }
  return list;
}

async function runJob(job) {
  active += 1;
  job.status = 'running';
  job.startedAt = Date.now();
  job.note = '';
  job.error = '';
  job.errorInfo = null;
  let tempDir = '';
  emit(job, true);

  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `molidowloader-${job.id}-`));
    tempDirs.add(tempDir);
    const tools = await binaries.ensureToolLinks();
    let ytdlp = binaries.getBinaries().ytdlp;
    if (!ytdlp.path) {
      throw new Error('yt-dlp non trovato: aggiornalo da Altre opzioni › Motore.');
    }

    const settings = job.settings || {};
    let targetUrl = job.target || job.url;
    // I brani Spotify hanno gia` un titolo pulito: va usato anche come nome file.
    // Negli altri casi il nome lo decide yt-dlp, tranne per i flussi risolti qui.
    let extra = job.lockedTitle && job.title ? { title: job.title } : {};

    if (resolver.isSupported(job.url)) {
      addLog(job, `[app] Resolving ${new URL(job.url).hostname} link`);
      const resolved = await resolveLink(job);
      targetUrl = resolved.url;
      extra = { title: resolved.title || titleFromUrl(job.url), headers: resolved.headers || {} };
    }

    const automatic = settings.auto_retry !== false;
    const canCookies = settings.cookie_fallback !== false;
    const chosen = String(settings.cookies_from || '').trim();
    const site = job.source === 'spotify' ? null : sites.siteFor(job.url);
    const cookieFile = path.join(tempDir, 'cookies.txt');
    const usedAccount = Boolean(site) && (await accounts.exportCookies(site.id, cookieFile).catch(() => false));
    // Rilegge i profili a ogni job: se un browser e` stato chiuso nel frattempo
    // il suo database torna leggibile.
    const cookieSources = canCookies ? browsers.cookieSources(true) : [];
    const busyBrowsers = new Set();

    // Il browser scelto e` aperto: il suo database dei cookie e` bloccato e
    // yt-dlp fallirebbe prima ancora di contattare il sito. Si salta subito.
    const chosenLocked = Boolean(chosen) && browsers.isLocked(chosen);
    if (chosenLocked) {
      busyBrowsers.add(chosen.split(':')[0]);
      addLog(job, `[app] ${chosen} is open, its cookies are locked: skipping them.`);
    }
    // Per i siti con login: quali profili hanno davvero una sessione valida.
    const sessions =
      site && !usedAccount && (canCookies || chosen) ? browsers.sessionSources(site) : null;
    const signedIn = sessions ? sessions.signedIn.filter((item) => !item.locked) : [];
    const signedOut = sessions ? sessions.signedOut.map((item) => item.value) : [];
    const chosenSignedOut = Boolean(chosen) && signedOut.includes(chosen);

    let baseStrategy;
    if (chosen && !chosenLocked && !(chosenSignedOut && signedIn.length)) {
      baseStrategy = {
        key: 'base',
        label: `accesso da ${chosen}`,
        cookies: chosen,
        ua: browsers.userAgentFor(chosen),
      };
    } else if (signedIn.length && (canCookies || chosen)) {
      const source = signedIn[0];
      addLog(job, `[app] Using your ${site.label} login from ${source.label}.`);
      baseStrategy = { key: `cookies:${source.value}`, label: `accesso da ${source.label}`, cookies: source.value, ua: source.ua };
    } else {
      baseStrategy = chosen
        ? { key: 'anonymous', label: 'senza accesso', noCookies: true }
        : { key: 'base', label: 'impostazioni scelte' };
    }
    const firstStrategy = usedAccount
      ? { key: 'account', label: `il tuo account ${site.label}`, account: true }
      : baseStrategy;
    // Twitch: per alcune VOD il manifest dichiara la sola traccia audio. La
    // rendition chunked dello stesso CDN contiene video e audio.
    const twitchVod = twitch.videoId(job.url);
    let strategy =
      twitchVod && settings.format !== 'audio'
        ? { key: 'twitch', label: 'flusso video completo di Twitch', twitch: true }
        : firstStrategy;

    let failure = '';
    // Il messaggio piu` utile tra tutti i tentativi, mostrato se falliscono tutti.
    let mainFailure = '';
    let mainKind = 'unknown';
    let engineChecked = false;
    const tried = new Set();
    const drop = new Set();
    const lockedProfiles = new Set();

    const nextStrategy = () => {
      if (strategy.key === 'twitch') return firstStrategy;
      const options = fallbackStrategies({
        url: job.url,
        kind: mainKind,
        auto: automatic,
        cookieFallback: canCookies,
        chosen,
        usedAccount,
        cookieSources,
        signedOut,
      });
      return options.find((option) => !tried.has(option.key) && !lockedProfiles.has(option.cookies)) || null;
    };

    while (strategy && !job.cancelled) {
      if (tried.size) {
        job.note = `Nuovo tentativo: ${strategy.label}`;
        job.progress = 0;
        job.speed = '';
        job.eta = '';
        addLog(job, `[app] Retrying: ${strategy.label}`);
        emit(job, true);
        if (strategy.wait) await new Promise((resolve) => setTimeout(resolve, strategy.wait));
      }
      tried.add(strategy.key);

      let attemptUrl = strategy.url || targetUrl;
      let attemptExtra = { ...extra, drop };
      if (strategy.account) {
        attemptExtra = { ...attemptExtra, cookieFile, userAgent: accounts.userAgent() };
      }
      if (strategy.cookies) attemptExtra = { ...attemptExtra, cookies: strategy.cookies };
      if (strategy.ua) attemptExtra = { ...attemptExtra, userAgent: strategy.ua };
      if (strategy.noCookies) attemptExtra = { ...attemptExtra, noCookies: true };
      if (strategy.impersonate) attemptExtra = { ...attemptExtra, impersonate: true };

      if (strategy.twitch || strategy.tiktok || strategy.resolve) {
        const tag = strategy.twitch ? 'twitch' : strategy.tiktok ? 'tiktok' : 'resolve';
        const log = (line) => addLog(job, `[${tag}] ${line}`);
        try {
          let found = null;
          if (strategy.twitch) {
            found = await twitch.resolveVod(job.url, log, { maxHeight: parseInt(settings.quality, 10) || 0 });
          } else if (strategy.tiktok) {
            found = await tiktok.resolve(job.url, log);
          } else {
            found = await resolver.resolveAuto(job.url, log, { cancelled: () => job.cancelled });
          }
          if (!found || !found.url) {
            throw new Error('Nessun video trovato nella pagina: il sito non espone un flusso scaricabile.');
          }
          attemptUrl = found.url;
          attemptExtra = {
            ...attemptExtra,
            title: found.title || attemptExtra.title || titleFromUrl(job.url),
            titleId: strategy.tiktok ? found.id : '',
            headers: found.headers || {},
          };
          // Link CDN diretto: nessun cookie, un browser aperto lo bloccherebbe.
          if (strategy.tiktok) attemptExtra.noCookies = true;
          if (found.title) job.title = found.title;
          job.resolvedFrom = job.url;
          addLog(job, `[app] Stream found (${new URL(found.url).hostname}).`);
          emit(job, true);
        } catch (error) {
          failure = error && error.message ? error.message : String(error);
          addLog(job, `[${tag}] ${failure}`);
          strategy = nextStrategy();
          continue;
        }
      }
      if (job.cancelled) break;

      job.artifactPrefix = usableTitle(attemptExtra.title) || job.artifactPrefix || '';
      job.parts = [];
      const args = buildArgs(attemptUrl, settings, ytdlp.path, tools.binDir, process.execPath, {
        ...attemptExtra,
        tempDir,
        playlistFolder: job.playlistFolder || '',
      });
      const wholePlaylist = !args.includes('--no-playlist');
      addLog(job, `[app] yt-dlp ${ytdlp.version || ''} started (${wholePlaylist ? 'playlist' : 'single video'})`);
      job.errorLines = [];
      job.existing = [];
      let code = -1;
      try {
        code = await runYtDlp(job, ytdlp.path, args);
      } catch (error) {
        addLog(job, `[app error] ${error && error.message ? error.message : error}`);
      }
      job.proc = null;
      if (settings.format === 'audio') removeAudioSources(job);
      if (job.cancelled) break;

      const errorCount = job.errorLines.length;
      // In una playlist un elemento rotto non deve far fallire gli altri.
      const partial = code !== 0 && job.manyItems && job.files.length > 0;

      if (code === 0 || partial) {
        // Alcuni siti (Twitch compreso) servono per qualche ora una VOD con
        // la sola traccia audio, ma yt-dlp la salva comunque come .mp4.
        if (settings.format !== 'audio' && job.files.length) {
          const ffprobePath = (binaries.getBinariesFast().ffprobe || {}).path;
          let anyVideo = false;
          for (const file of job.files) {
            if (await probeHasVideo(file.path, ffprobePath)) {
              anyVideo = true;
              break;
            }
          }
          if (!anyVideo && twitchVod) {
            for (const file of job.files) {
              try {
                fs.rmSync(file.path, { force: true });
              } catch {
                /* file gia` rimosso */
              }
            }
            job.files = [];
            failure = 'Twitch sta ancora elaborando questo video: per ora c’è solo l’audio. Riprova tra qualche minuto.';
            mainFailure = failure;
            mainKind = 'twitchProcessing';
            addLog(job, `[app] ${failure}`);
            strategy = nextStrategy();
            continue;
          }
          if (!anyVideo) job.warning = 'Il sito ha fornito solo l’audio per questo link.';
        }

        job.status = 'done';
        job.progress = 100;
        job.eta = '';
        job.note = '';
        if (partial) {
          job.warning = `${job.files.length} salvati, ${errorCount || 'alcuni'} non scaricabili (vedi il registro).`;
        } else if (drop.size) {
          job.warning = PART_WARNINGS[[...drop][0]];
        } else if (!job.warning) {
          job.warning = existingWarning(job);
        }
        break;
      }

      failure = lastError(job) || `yt-dlp exited with code ${code}`;
      addLog(job, `[app] Attempt failed: ${failure}`);
      const kind = errors.explain(failure, { url: job.url }).kind;
      const cookieSource = String(strategy.cookies || '');
      if (cookieSource && kind === 'cookies') {
        lockedProfiles.add(cookieSource);
        if (/could not copy/i.test(failure)) busyBrowsers.add(cookieSource.split(':')[0]);
      }

      // Sottotitoli, copertina o SponsorBlock: si rifa` lo stesso tentativo senza.
      const part = optionalPart(failure);
      if (part && !drop.has(part)) {
        drop.add(part);
        tried.delete(strategy.key);
        addLog(job, `[app] Retrying without ${part}.`);
        continue;
      }

      // Un errore sui cookie del browser non deve coprire il motivo vero.
      if (!mainFailure || mainKind === 'cookies' || FINAL_KINDS.has(kind) || kind === 'private') {
        mainFailure = failure;
        mainKind = kind;
      }

      // Un sito cambiato spesso si risolve con un yt-dlp nuovo: si controlla
      // una volta, e se c'e` si ricomincia da capo.
      if (!engineChecked && ENGINE_KINDS.has(kind) && prefs.get().autoUpdateEngine) {
        engineChecked = true;
        job.note = 'Cerco una versione più nuova del motore…';
        emit(job, true);
        const update = await binaries.autoUpdateYtDlp(30 * 60 * 1000).catch((error) => {
          addLog(job, `[app] Engine update failed: ${error.message}`);
          return null;
        });
        if (update && update.updated) {
          addLog(job, `[app] yt-dlp updated to ${update.version}.`);
          ytdlp = binaries.getBinaries().ytdlp;
          tried.clear();
          mainFailure = '';
          mainKind = 'unknown';
          strategy = firstStrategy;
          continue;
        }
      }
      strategy = nextStrategy();
    }

    if (job.cancelled) {
      job.status = 'cancelled';
    } else if (job.status !== 'done') {
      job.status = 'error';
      job.note = '';
      let message = mainFailure || failure || 'Download failed.';
      // I link dei player scadono: il messaggio aiuta a rifare la risoluzione.
      if (job.resolvedFrom && /\b(?:403|401)\b|forbidden|expired/i.test(message)) {
        message = `${message} — Il link del player potrebbe essere scaduto: riprova dal link del sito.`;
      }
      job.errorInfo = errors.explain(message, { url: job.url, title: job.title });
      if (busyBrowsers.size) {
        const names = [...busyBrowsers].map((id) => BROWSER_NAMES[id] || id).join(', ');
        message += ` ${names} era aperto, quindi i suoi accessi non erano leggibili: chiudilo e riprova.`;
      }
      job.error = message;
    }
  } catch (error) {
    job.status = job.cancelled ? 'cancelled' : 'error';
    job.error = job.error || (error && error.message ? error.message : String(error));
    job.errorInfo = job.errorInfo || errors.explain(job.error, { url: job.url, title: job.title });
    job.note = '';
    addLog(job, `[app error] ${job.error}`);
  } finally {
    job.proc = null;
    if (job.status !== 'done') {
      await removeJobLeftovers(job, tempDir);
    } else if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        /* cartella già rimossa */
      }
    }
    tempDirs.delete(tempDir);
    job.finishedAt = Date.now();
    emit(job, true);
    active -= 1;
    schedule();
  }
}

function schedule() {
  while (active < maxActive() && queue.length) {
    const id = queue.shift();
    const job = jobs.get(id);
    if (!job || job.status !== 'queued') continue;
    runJob(job);
  }
}

function createJob(data) {
  const job = {
    id: newId(),
    url: data.url,
    target: data.target || data.url,
    settings: data.settings || {},
    title: data.title || '',
    status: 'queued',
    progress: 0,
    speed: '',
    eta: '',
    size: '',
    files: [],
    error: '',
    errorInfo: null,
    warning: '',
    note: data.note || '',
    playlist: data.playlist || '',
    playlistTotal: data.playlistTotal || 0,
    playlistKind: data.playlistKind || '',
    playlistFolder: data.playlistFolder || '',
    linkKind: data.linkKind || '',
    source: data.source || '',
    lockedTitle: Boolean(data.lockedTitle),
    artifactPrefix: data.artifactPrefix || '',
    parts: [],
    log: [],
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    proc: null,
    cancelled: false,
    emitTimer: null,
  };
  jobs.set(job.id, job);
  queue.push(job.id);
  emit(job, true);
  return job;
}

async function start(payload) {
  const urls = Array.isArray(payload && payload.urls) ? payload.urls : [];
  const settings = (payload && payload.settings) || {};
  const valid = [];
  for (const raw of urls) {
    let value = String(raw || '').trim();
    if (!value) continue;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;
    try {
      const parsed = new URL(value);
      if (!['http:', 'https:'].includes(parsed.protocol)) continue;
      // Una parola sola non e` un indirizzo.
      if (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost') continue;
      if (!valid.includes(parsed.toString())) valid.push(parsed.toString());
    } catch {
      /* ignora URL non validi */
    }
  }

  if (!valid.length) throw new Error('Incolla almeno un link valido (http/https).');
  if (valid.length > 20) throw new Error('Al massimo 20 link alla volta.');

  // Prima si leggono tutti i link, poi si riempie la coda: un link Spotify che
  // non risponde non deve lasciare gli altri in coda senza farli partire.
  const planned = [];
  const add = (data) => planned.push({ settings, ...data });

  for (const url of valid) {
    const info = links.info(url);
    if (spotify.isSpotify(url)) {
      let expanded = null;
      try {
        expanded = await spotify.expand(url);
      } catch (error) {
        throw new Error(error && error.message ? error.message : String(error));
      }
      // Un link diretto a una traccia non e` una playlist: una sola scheda in
      // coda, senza il gruppo di playlist con dentro un elemento (1/1).
      const single = expanded.type === 'track' || expanded.tracks.length === 1;
      for (const track of expanded.tracks) {
        if (planned.length >= 200) break;
        add({
          url: track.url || url,
          target: spotify.searchQuery(track),
          title: [track.artists, track.title].filter(Boolean).join(' - '),
          note: single ? 'Spotify · brano' : `Playlist · ${expanded.tracks.length} brani`,
          playlist: single ? '' : expanded.title,
          playlistKind: single ? '' : expanded.type,
          playlistTotal: single ? 1 : expanded.tracks.length,
          playlistFolder: single ? '' : expanded.title,
          linkKind: expanded.type,
          source: 'spotify',
          settings: { ...settings, format: 'audio' },
          lockedTitle: true,
        });
      }
      continue;
    }
    // Un link che punta a una playlist va scaricato come playlist: con
    // --no-playlist yt-dlp non troverebbe nulla da fare.
    // Un canale e` una playlist a tutti gli effetti: senza la sua cartella i
    // video finirebbero sparsi, e uno rotto farebbe risultare fallito tutto.
    const playlistLink = info.kind === 'playlist' || info.kind === 'channel';
    // Con "Whole playlist" attivo anche un link video con ?list= diventa una
    // playlist: in quel caso i file vanno raggruppati nella stessa cartella.
    const wantsPlaylist = playlistLink || (Boolean(settings.playlist) && info.hasPlaylist);
    const serviceLabel = info.serviceLabel || info.host || 'Sito';
    add({
      url,
      settings: wantsPlaylist ? { ...settings, playlist: true } : settings,
      note: wantsPlaylist ? `Playlist · ${serviceLabel}` : '',
      playlist: wantsPlaylist ? info.playlistLabel || `Playlist ${serviceLabel}` : '',
      playlistKind: wantsPlaylist ? 'link' : '',
      playlistFolder: wantsPlaylist ? 'auto' : '',
      linkKind: info.kind,
    });
  }

  const created = planned.map((data) => publicJob(createJob(data)));
  schedule();
  return created;
}

/**
 * Rilancia un download fallito o annullato: stesso brano, stessa cartella di
 * playlist e stesse impostazioni; la scheda vecchia sparisce dalla coda.
 */
function retry(id) {
  const old = jobs.get(id);
  if (!old) throw new Error('Download non trovato');
  if (!['error', 'cancelled'].includes(old.status)) return [publicJob(old)];
  jobs.delete(id);
  const job = createJob({
    ...old,
    title: old.lockedTitle ? old.title : '',
    note: '',
  });
  schedule();
  return [publicJob(job)];
}

function cancel(id) {
  const job = jobs.get(id);
  if (!job) throw new Error('Download non trovato');
  if (!['queued', 'running'].includes(job.status)) return publicJob(job);
  job.cancelled = true;
  if (job.proc) killTree(job.proc);
  job.status = 'cancelled';
  job.eta = '';
  emit(job, true);
  return publicJob(job);
}

/** Alla chiusura dell'app: nessun yt-dlp o ffmpeg deve restare in esecuzione. */
function shutdown() {
  queue.length = 0;
  for (const job of jobs.values()) {
    job.cancelled = true;
    if (!job.proc || !job.proc.pid) continue;
    if (binaries.isWin) {
      spawnSync('taskkill', ['/PID', String(job.proc.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
    } else {
      killTree(job.proc);
    }
  }
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      /* la pulizia all'avvio riprova */
    }
  }
}

function list() {
  return Array.from(jobs.values()).map(publicJob);
}

function get(id) {
  const job = jobs.get(id);
  if (!job) return null;
  return { ...publicJob(job), log: job.log.slice(-400) };
}

function clearFinished() {
  for (const [id, job] of jobs) {
    if (['done', 'error', 'cancelled'].includes(job.status)) {
      if (job.emitTimer) clearTimeout(job.emitTimer);
      jobs.delete(id);
    }
  }
  return list();
}

function onUpdate(listener) {
  emitter.on('update', listener);
  return () => emitter.off('update', listener);
}

module.exports = {
  start,
  retry,
  cancel,
  list,
  get,
  clearFinished,
  onUpdate,
  schedule,
  maxActive,
  shutdown,
  buildArgs,
  fallbackStrategies,
  optionalPart,
  handleLine,
  removeAudioSources,
  existingWarning,
  safeFileName,
  titleFromUrl,
  usableTitle,
  installedBrowsers,
  toFileUrl,
};
