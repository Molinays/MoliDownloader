/* MoliDowloader — Copyright © 2026 Molinays · SPDX-License-Identifier: MIT */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const binaries = require('./binaries');
const browsers = require('./browsers');
const resolver = require('./resolver');
const spotify = require('./spotify');
const tiktok = require('./tiktok');
const twitch = require('./twitch');
const links = require('../shared/links');
const errors = require('../shared/errors');
const prefs = require('./settings');

const jobs = new Map();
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
    note: job.note || '',
    playlist: job.playlist || '',
    playlistTotal: job.playlistTotal || 0,
    playlistKind: job.playlistKind || '',
    linkKind: job.linkKind || '',
    source: job.source || '',
    resolvedFrom: job.resolvedFrom || '',
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

function emit(job, immediate = false) {
  if (!job) return;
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

function safeFileName(value) {
  const cleaned = String(value || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  // Windows ha un limite di percorso: un nome lungo quanto una sinossi fa
  // fallire la scrittura dei frammenti (ENOENT ...part-Frag).
  return cleaned.slice(0, 90).replace(/[. ]+$/g, '');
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

function handleLine(job, rawLine) {
  const line = rawLine.replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
  if (!line) return;
  // L'avanzamento arriva molte volte al secondo: nel log resta solo cio` che
  // serve a capire un errore (titoli, file, messaggi del sito).
  if (!line.startsWith('DLPROGRESS|')) addLog(job, line);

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

  if (line.startsWith('PLAYLIST|')) {
    const [, nameRaw, totalRaw] = line.split('|');
    const name = String(nameRaw || '').trim();
    const total = parseInt(totalRaw, 10);
    // Solo una playlist vera: le ricerche (ytsearch1) dichiarano un titolo di
    // playlist con una sola voce e non devono diventare un gruppo in coda.
    if (name && Number.isFinite(total) && total > 1 && !/^(?:NA|None|Unknown)$/i.test(name)) {
      job.playlist = safeFileName(name).slice(0, 90) || job.playlist;
      job.playlistTotal = total;
      job.playlistKind = job.playlistKind || 'link';
      job.note = `Playlist detected · ${total} items`;
      emit(job, true);
    }
    return;
  }

  if (line.startsWith('ITEM|')) {
    const [, indexRaw, totalRaw, titleRaw] = line.split('|');
    const index = parseInt(indexRaw, 10);
    const total = parseInt(totalRaw, 10);
    if (Number.isFinite(index) && Number.isFinite(total) && total > 1) {
      const label = job.playlist ? 'Playlist' : 'Item';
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

  if (line.startsWith('DLPROGRESS|')) {
    const [, percentRaw, speedRaw, etaRaw, sizeRaw] = line.split('|');
    const percent = parseFloat(String(percentRaw).replace('%', '').trim());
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

  const destination = line.match(/^\[(?:download|Merger|ExtractAudio|MoveFiles)\][^"]*?"(.+?)"/);
  if (destination) addFile(job, destination[1]);

  const destination2 = line.match(/^\[(?:ExtractAudio|MoveFiles|download)\]\s+(?:Destination|Moving file .* to):\s*(.+)$/);
  if (destination2) addFile(job, destination2[1]);
}

function buildArgs(url, settings, ytdlpPath, ffmpegDir, jsRuntime, extra = {}) {
  const outputDir = (settings.output_dir || '').trim() || path.join(require('os').homedir(), 'Downloads');
  const fallbackTemplate = (settings.output_template || '%(title)s.%(ext)s').trim() || '%(title)s.%(ext)s';
  const title = usableTitle(extra.title);
  // Il titolo della pagina è il nome del file: il flusso HLS da solo
  // porterebbe il nome dell'id del CDN (es. 74657.mp4).
  const baseTemplate = title ? `${title.replace(/%/g, '%%')}.%(ext)s` : fallbackTemplate;
  // Le playlist finiscono in una cartella col loro nome. Per i link YouTube
  // (e simili) il nome lo decide yt-dlp con %(playlist_title)s; per Spotify,
  // che espande i brani in job separati, il nome arriva già dall'album.
  const folderTemplate =
    extra.playlistFolder === 'auto'
      ? '%(playlist_title)s'
      : extra.playlistFolder
        ? safeFileName(extra.playlistFolder).replace(/%/g, '%%')
        : '';
  const template =
    folderTemplate && !/%\(playlist_(?:title|id|index)\)s/.test(baseTemplate)
      ? `${folderTemplate}/${baseTemplate}`
      : baseTemplate;
  fs.mkdirSync(outputDir, { recursive: true });

  const fmt = settings.format === 'audio' ? 'audio' : 'video';
  const quality = String(settings.quality || 'best');
  const retries = Math.max(1, Math.min(99, parseInt(settings.retries, 10) || 10));
  const fragments = Math.max(1, Math.min(16, parseInt(settings.concurrent_fragments, 10) || 8));
  const args = [
    '--color',
    'no_color',
    '--newline',
    '--progress',
    '--progress-template',
    'download:DLPROGRESS|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress._total_bytes_estimate_str)s',
    '--no-simulate',
    '--print',
    'before_dl:PLAYLIST|%(playlist_title)s|%(n_entries)s',
    '--print',
    'before_dl:ITEM|%(playlist_index)s|%(n_entries)s|%(title)s',
    '--print',
    'before_dl:TITLE|%(title)s',
    '--print',
    // )j = stringa JSON: su Windows la console altrimenti perde emoji e
    // caratteri accentati nel percorso, e il file non viene registrato.
    'after_move:FILE|%(filepath)j',
    '--no-mtime',
    '--trim-filenames',
    '90',
    '--windows-filenames',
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
  // Lo UA della strategia (cookie del browser) vince su quello generico.
  const userAgent = extra.userAgent || headers['user-agent'] || resolver.UA;
  args.push('--user-agent', userAgent);
  if (headers.referer) args.push('--add-header', `Referer:${headers.referer}`);
  if (headers.origin) args.push('--add-header', `Origin:${headers.origin}`);

  // yt-dlp richiede un runtime JavaScript per le sfide di YouTube.
  // Usiamo Electron stesso in modalità Node, senza dipendenze esterne.
  args.push('--js-runtimes', `node:${jsRuntime || process.execPath}`);

  if (fmt === 'audio') {
    args.push('-x');
    const audioFormat = String(settings.audio_format || 'mp3');
    if (audioFormat && audioFormat !== 'best') {
      args.push('--audio-format', audioFormat);
    } else {
      args.push('--audio-format', 'best');
    }
    const bitrate = String(settings.audio_quality || '192').replace(/[^0-9]/g, '');
    if (bitrate && audioFormat !== 'wav' && audioFormat !== 'flac') {
      args.push('--audio-quality', `${bitrate}K`);
    }
  } else {
    if (quality === 'best') {
      args.push(
        '-f',
        'bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b',
        '--merge-output-format',
        'mp4',
      );
    } else if (['2160', '1440', '1080', '720', '480', '360'].includes(quality)) {
      // L'ultima alternativa ignora la qualità: molti flussi HLS (player
      // protetti, live) non hanno tutte le risoluzioni richieste e senza il
      // fallback yt-dlp rifiuterebbe il download.
      args.push(
        '-f',
        `bv*[height<=${quality}][ext=mp4]+ba[ext=m4a]/bv*[height<=${quality}]+ba/b[height<=${quality}]/bv*+ba/b`,
        '--merge-output-format',
        'mp4',
      );
    } else {
      args.push('-f', 'bv*+ba/b', '--merge-output-format', 'mp4');
    }
  }

  if (!settings.playlist) args.push('--no-playlist');
  if (settings.subtitles) {
    args.push('--write-subs', '--write-auto-subs', '--sub-langs', (settings.sub_langs || 'en').trim() || 'en');
    if (settings.embed_subs) args.push('--embed-subs');
  }
  if (settings.embed_thumb) args.push('--embed-thumbnail');
  if (settings.metadata) {
    args.push('--embed-metadata');
    // Nelle proprietà del file deve restare solo il nome: niente campo Titolo.
    args.push('--replace-in-metadata', 'post_process:title', '.*', '');
  }
  if (settings.sponsorblock) {
    args.push('--sponsorblock-remove', 'sponsor,intro,outro,selfpromo,interaction');
  }
  if ((settings.rate_limit || '').trim()) args.push('-r', settings.rate_limit.trim());
  // Un solo --cookies-from-browser per tentativo: vince quello della strategia.
  // noCookies serve ai link diretti (TikTok): li` i cookie non servono e un
  // browser aperto farebbe fallire il download.
  if (extra.cookies) args.push('--cookies-from-browser', extra.cookies);
  else if (!extra.noCookies && (settings.cookies_from || '').trim()) {
    args.push('--cookies-from-browser', settings.cookies_from.trim());
  }
  if ((settings.proxy || '').trim()) args.push('--proxy', settings.proxy.trim());
  if (settings.geo_bypass) args.push('--geo-bypass');

  args.push(url);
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

    let buffer = '';
    const consume = (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) handleLine(job, line);
    };

    proc.stdout.on('data', consume);
    proc.stderr.on('data', consume);

    proc.on('error', reject);
    proc.on('close', (code) => {
      if (buffer.trim()) handleLine(job, buffer);
      resolve(code);
    });
  });
}

function errorFromLog(job, from) {
  const lines = job.log.slice(from);
  const errorLine = [...lines].reverse().find((line) => /ERROR:|error:/i.test(line));
  return errorLine ? errorLine.replace(/^ERROR:\s*/i, '').slice(0, 400) : '';
}

/** Risolve il link del sito con il resolver dedicato, con un nuovo tentativo. */
async function resolveLink(job) {
  let resolved = null;
  let resolveError = null;
  for (let attempt = 0; attempt < 2 && !resolved; attempt += 1) {
    if (attempt > 0) {
      addLog(job, '[app] Nuovo tentativo di risoluzione...');
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
    try {
      resolved = await resolver.resolve(job.url, (line) => addLog(job, `[resolve] ${line}`));
    } catch (error) {
      resolveError = error;
    }
  }
  if (!resolved) throw resolveError;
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
    if (!outputDir) continue;
    let names = [];
    try {
      names = fs.readdirSync(outputDir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!isPartialFile(name)) continue;
      if (stem && !name.startsWith(stem) && !/\.part-Frag\d+/i.test(name)) continue;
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
    const tools = await binaries.ensureToolLinks();
    const current = binaries.getBinaries();
    const ytdlp = current.ytdlp;
    if (!ytdlp.path) {
      throw new Error('yt-dlp not found. Update the binaries from Settings.');
    }

    const settings = job.settings || {};
    let targetUrl = job.target || job.url;
    // I brani Spotify hanno gia` un titolo pulito: va usato anche come nome file.
    let extra = job.lockedTitle && job.title ? { title: job.title } : {};

    if (resolver.isSupported(job.url)) {
      addLog(job, `[app] Resolving ${new URL(job.url).hostname} link`);
      const resolved = await resolveLink(job);
      targetUrl = resolved.url;
      extra = { title: resolved.title, headers: resolved.headers };
    }

    // Se il download fallisce, l'app riprova da sola con altre impostazioni.
    // Ogni browser con ogni profilo è una strategia: TikTok e gli altri siti
    // con accesso rispondono solo alla sessione giusta, e il login può essere
    // in un profilo diverso da quello predefinito.
    const automatic = settings.auto_retry !== false;
    const canCookies = settings.cookie_fallback !== false;
    const twitchVod = twitch.videoId(job.url);
    const isTikTok = tiktok.isTikTok(job.url);
    const gated = isLoginGated(job.url);
    const chosen = String(settings.cookies_from || '').trim();
    // Rilegge i profili a ogni job: se un browser e` stato chiuso nel frattempo
    // il suo database torna leggibile e va provato nell'ordine giusto.
    const allCookies = canCookies ? browsers.cookieSources(true) : [];
    const chosenUa = chosen ? browsers.userAgentFor(chosen) : null;
    const cookieStrategies = allCookies
      .filter((source) => source.value !== chosen)
      .map((source) => ({ label: `cookies from ${source.label}`, cookies: source.value, ua: source.ua }));

    if (automatic && allCookies.length) {
      const names = allCookies.slice(0, 8).map((source) => source.label).join(', ');
      addLog(job, `[app] Cookie sources: ${names}${allCookies.length > 8 ? `, +${allCookies.length - 8}` : ''}`);
    }
    // Un browser aperto tiene il suo database cookie in uso esclusivo: yt-dlp
    // non puo` copiarlo. Quei profili restano in coda, dopo i leggibili.
    const openSources = allCookies.filter((source) => source.locked);
    if (openSources.length) {
      addLog(
        job,
        `[app] Browser open, cookie store locked (tried last): ${openSources.map((source) => source.label).join(', ')}`,
      );
    }

    const strategies = [];

    // Twitch: per alcune VOD il manifest dichiara la sola traccia audio. La
    // rendition chunked dello stesso CDN contiene video e audio: la passiamo
    // direttamente a yt-dlp prima di ogni altro tentativo.
    if (twitchVod && settings.format !== 'audio') {
      strategies.push({ label: 'Twitch full video stream', twitch: true });
    }

    // Primo tentativo: le impostazioni scelte (cookie compresi se selezionati).
    const baseStrategy = {
      label: chosen ? `cookies from ${chosen}` : 'selected settings',
      cookies: chosen,
      ua: chosenUa,
    };

    // La pagina TikTok normale chiede il login anche per i video pubblici,
    // ma l'endpoint del player ufficiale dichiara gli mp4 senza sessione:
    // per un video pubblico e` la via piu` rapida. I cookie restano subito
    // dopo, per i contenuti privati o riservati a un account.
    const tiktokApi = automatic && isTikTok ? { label: 'TikTok public player', tiktok: true } : null;

    // Login obbligatorio: prima la sessione di ogni browser e profilo.
    const cookiesFirst =
      prefersCookiesFirst(job.url) && automatic && canCookies && !chosen && cookieStrategies.length > 0;
    if (cookiesFirst) {
      if (tiktokApi) strategies.push(tiktokApi);
      strategies.push(...cookieStrategies, baseStrategy);
    } else {
      strategies.push(baseStrategy);
      if (tiktokApi) strategies.push(tiktokApi);
      if (automatic && canCookies) strategies.push(...cookieStrategies);
    }

    if (automatic && isTikTok) {
      // Se l'API del player non basta, il player embed nel browser interno
      // puo` comunque restituire l'mp4; poi un UA desktop diverso.
      strategies.push({ label: 'TikTok player', resolve: true });
      strategies.push({ label: 'TikTok desktop user-agent', ua: browsers.userAgent('chrome', 0) });
    }

    if (automatic && chosen) {
      strategies.push({ label: 'selected settings without cookies', cookies: '', noCookies: true });
    }

    if (automatic && !isTikTok) {
      strategies.push({ label: 'searching for the stream in the page', resolve: true });
    }


    let failure = '';
    // Il primo errore di yt-dlp e` il piu` preciso: i tentativi successivi
    // (cookie, ricerca del flusso) aggiungono messaggi generici del resolver.
    let firstFailure = '';
    // app-bound encryption vale per il singolo profilo: se uno non si apre,
    // gli altri dello stesso browser vanno provati lo stesso.
    const lockedProfiles = new Set();
    const busyBrowsers = new Set();
    for (let index = 0; index < strategies.length; index += 1) {
      if (job.cancelled) break;
      const strategy = strategies[index];
      const cookieSource = String(strategy.cookies || '');
      if (cookieSource && lockedProfiles.has(cookieSource)) {
        addLog(job, `[app] Skipping ${strategy.label}: this profile is not readable`);
        continue;
      }
      let attemptUrl = targetUrl;
      let attemptExtra = { ...extra };

      if (index > 0) {
        job.note = strategy.label;
        job.progress = 0;
        job.speed = '';
        job.eta = '';
        addLog(job, `[app] Retrying: ${strategy.label}`);
        emit(job, true);
      }
      if (strategy.cookies) attemptExtra = { ...attemptExtra, cookies: strategy.cookies };
      if (strategy.ua) attemptExtra = { ...attemptExtra, userAgent: strategy.ua };

      if (strategy.twitch) {
        try {
          const found = await twitch.resolveVod(job.url, (line) => addLog(job, `[twitch] ${line}`), {
            maxHeight: parseInt(settings.quality, 10) || 0,
          });
          attemptUrl = found.url;
          attemptExtra = {
            ...attemptExtra,
            title: found.title || attemptExtra.title || titleFromUrl(job.url),
            headers: { ...(attemptExtra.headers || {}), ...(found.headers || {}) },
          };
          if (found.title) job.title = found.title;
          job.resolvedFrom = job.url;
          addLog(job, '[app] Twitch stream found: video and audio in one playlist.');
          emit(job, true);
        } catch (error) {
          failure = error && error.message ? error.message : String(error);
          addLog(job, `[twitch] ${failure}`);
          continue;
        }
      }

      if (strategy.tiktok) {
        try {
          const found = await tiktok.resolve(job.url, (line) => addLog(job, `[tiktok] ${line}`));
          attemptUrl = found.url;
          attemptExtra = {
            ...attemptExtra,
            title: found.title || attemptExtra.title,
            headers: { ...(attemptExtra.headers || {}), ...(found.headers || {}) },
            // Link CDN diretto: nessun cookie, altrimenti un browser aperto
            // bloccherebbe il download con il suo database in uso.
            noCookies: true,
          };
          if (found.title) job.title = found.title;
          job.resolvedFrom = job.url;
          addLog(job, '[app] TikTok mp4 found through the public player (no login needed).');
          emit(job, true);
        } catch (error) {
          failure = error && error.message ? error.message : String(error);
          addLog(job, `[tiktok] ${failure}`);
          continue;
        }
      }

      if (strategy.resolve) {
        try {
          const found = await resolver.resolveAuto(job.url, (line) => addLog(job, `[resolve] ${line}`));
          if (!found || !found.url) {
            failure = 'No video found on the page: the site does not expose a downloadable stream.';
            addLog(job, `[app] ${failure}`);
            continue;
          }
          attemptUrl = found.url;
          attemptExtra = {
            title: found.title || attemptExtra.title || titleFromUrl(job.url),
            headers: { ...(attemptExtra.headers || {}), ...(found.headers || {}) },
          };
          if (found.title) job.title = found.title;
          job.resolvedFrom = job.url;
          addLog(job, `[app] Stream found (${new URL(found.url).hostname}).`);
          emit(job, true);
        } catch (error) {
          failure = error && error.message ? error.message : String(error);
          addLog(job, `[app] Stream search failed: ${failure}`);
          continue;
        }
      }

      if (!usableTitle(attemptExtra.title)) {
        const inferred = titleFromUrl(job.url);
        if (inferred) attemptExtra = { ...attemptExtra, title: inferred };
      }

      job.artifactPrefix = usableTitle(attemptExtra.title) || job.artifactPrefix || '';
      const args = buildArgs(attemptUrl, settings, ytdlp.path, tools.binDir, process.execPath, {
        ...attemptExtra,
        tempDir,
        playlistFolder: job.playlistFolder || '',
      });
      addLog(
        job,
        `[app] yt-dlp started (${args.includes('--no-playlist') ? 'single video' : 'playlist'})${
          strategy.cookies ? ` · cookies from ${strategy.cookies}` : ''
        }`,
      );
      const logStart = job.log.length;
      let code = -1;
      try {
        code = await runYtDlp(job, ytdlp.path, args);
      } catch (error) {
        addLog(job, `[app error] ${error && error.message ? error.message : error}`);
      }
      job.proc = null;

      if (job.cancelled) {
        job.status = 'cancelled';
        break;
      }
      if (code === 0) {
        if (!job.files.length) {
          for (const line of job.log) {
            if (line.startsWith('FILE|')) addFile(job, fileFromLine(line));
          }
        }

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
          if (!anyVideo) {
            for (const file of job.files) {
              try {
                fs.rmSync(file.path, { force: true });
              } catch {
                /* file gia` rimosso */
              }
            }
            job.files = [];
            failure =
              twitchVod || isTwitchUrl(job.url)
                ? 'Twitch is still processing this video: only audio is available right now. Try again in a few minutes.'
                : 'The site only returned an audio stream, so there is no video to save.';
            addLog(job, `[app] ${failure}`);
            // Spotify e` sempre audio: per gli altri si prova la strategia dopo.
            if (job.source === 'spotify') break;
            continue;
          }
        }

        job.status = 'done';
        job.progress = 100;
        job.eta = '';
        job.note = '';
        break;
      }

      failure = errorFromLog(job, logStart) || `yt-dlp exited with code ${code}`;
      // Un errore del browser (cookie cifrati o database in uso) non deve
      // oscurare il vero motivo del fallimento, tipo il login richiesto.
      const cookieStoreError = /Failed to decrypt with DPAPI|app-bound encryption|could not copy .*cookie database|could not find .*cookies database/i.test(
        failure,
      );
      if (!firstFailure || (!cookieStoreError && /DPAPI|cookie database/i.test(firstFailure))) {
        firstFailure = failure;
      }
      if (cookieSource) {
        if (/Failed to decrypt with DPAPI|app-bound encryption/i.test(failure)) {
          lockedProfiles.add(cookieSource);
          addLog(job, `[app] ${strategy.label}: profile protected by app-bound encryption, trying the next one.`);
        } else if (/could not copy .*cookie database|resource busy|permission denied/i.test(failure)) {
          busyBrowsers.add(cookieSource.split(':')[0]);
          addLog(job, `[app] ${strategy.label}: the browser is open and locks its cookie database.`);
        } else if (/could not find .*cookies database/i.test(failure)) {
          lockedProfiles.add(cookieSource);
        }
      }
      addLog(job, `[app] Attempt failed: ${failure}`);
    }

    if (job.cancelled) {
      job.status = 'cancelled';
    } else if (job.status !== 'done') {
      job.status = 'error';
      job.note = '';
      let message = firstFailure || failure || 'Download failed.';
      // I link dei player scadono: il messaggio aiuta a rifare la risoluzione.
      if (job.resolvedFrom && /403|401|forbidden|expired|token/i.test(`${message} ${job.log.join(' ')}`)) {
        message = `${message} — The player link may have expired: try resolving it from the site again.`;
      }
      job.error = message;
      job.errorInfo = errors.explain(message, { url: job.url, title: job.title });
      if (isTikTok) {
        addLog(
          job,
          '[app] TikTok refused the video: the link may be private or expired. Sign in with Chrome, Brave, Edge or Firefox and Retry to use that session.',
        );
      } else if (gated) {
        addLog(
          job,
          '[app] This site serves the video to a signed-in session: sign in with Chrome, Brave, Edge or Firefox (the app reads every browser and profile), then Retry.',
        );
      }
      if (busyBrowsers.size) {
        const names = [...busyBrowsers].map((id) => BROWSER_NAMES[id] || id).join(', ');
        message += ` ${names} was open, so its cookie database was locked: close it and Retry to use that session.`;
      }
      if (lockedProfiles.size) {
        message +=
          ' Some browser profiles are protected by app-bound encryption; the app already used the other profiles and browsers.';
      }
      if (busyBrowsers.size || lockedProfiles.size) job.error = message;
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
      valid.push(parsed.toString());
    } catch {
      /* ignora URL non validi */
    }
  }

  if (!valid.length) throw new Error('Enter at least one valid link (http/https).');
  if (valid.length > 20) throw new Error('Maximum 20 links at a time.');

  const created = [];
  const createJob = (data) => {
    const job = {
      id: newId(),
      url: data.url,
      target: data.target || data.url,
      settings: data.settings || settings,
      title: data.title || '',
      status: 'queued',
      progress: 0,
      speed: '',
      eta: '',
      size: '',
      files: [],
      error: '',
      errorInfo: null,
      note: data.note || '',
      playlist: data.playlist || '',
      playlistTotal: data.playlistTotal || 0,
      playlistKind: data.playlistKind || '',
      playlistFolder: data.playlistFolder || '',
      linkKind: data.linkKind || '',
      source: data.source || '',
      lockedTitle: Boolean(data.lockedTitle),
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
    created.push(publicJob(job));
    emit(job, true);
  };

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
        if (created.length >= 200) break;
        createJob({
          url: track.url || url,
          target: spotify.searchQuery(track),
          title: [track.artists, track.title].filter(Boolean).join(' - '),
          note: single ? 'Spotify · track' : `Playlist detected · ${expanded.tracks.length} tracks`,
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
    const playlistLink = info.kind === 'playlist';
    // Con "Whole playlist" attivo anche un link video con ?list= diventa una
    // playlist: in quel caso i file vanno raggruppati nella stessa cartella.
    const wantsPlaylist =
      playlistLink ||
      (Boolean(settings.playlist) && (info.hasPlaylist || info.kind === 'channel'));
    const serviceLabel = info.serviceLabel || info.host || 'Site';
    createJob({
      url,
      settings: wantsPlaylist ? { ...settings, playlist: true } : settings,
      note: wantsPlaylist ? `Playlist detected · ${serviceLabel}` : '',
      playlist: wantsPlaylist ? info.playlistLabel || `${serviceLabel} playlist` : '',
      playlistKind: wantsPlaylist ? 'link' : '',
      playlistFolder: wantsPlaylist ? 'auto' : '',
      linkKind: info.kind,
    });
  }

  schedule();
  return created;
}

/** Rilancia un download fallito con le stesse impostazioni del job. */
function retry(id) {
  const job = jobs.get(id);
  if (!job) throw new Error('Download not found');
  return start({ urls: [job.url], settings: job.settings || {} });
}

function cancel(id) {
  const job = jobs.get(id);
  if (!job) throw new Error('Download not found');
  if (!['queued', 'running'].includes(job.status)) return publicJob(job);
  job.cancelled = true;
  if (job.proc) killTree(job.proc);
  job.status = 'cancelled';
  job.eta = '';
  emit(job, true);
  return publicJob(job);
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
  buildArgs,
  titleFromUrl,
  usableTitle,
  installedBrowsers,
  toFileUrl,
};
