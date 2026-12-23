/* MoliDowloader — Copyright © 2026 Molinays · SPDX-License-Identifier: MIT */
'use strict';

/**
 * Rilevamento dei browser installati e dei loro profili, per i cookie.
 *
 * yt-dlp legge i cookie con --cookies-from-browser NOME[:PROFILO] e accetta
 * un solo profilo per tentativo: qui elenchiamo ogni browser con ogni profilo
 * che ha davvero un database di cookie, così l'app può provarli tutti.
 * Ordine: prima i profili usati di recente (il login dell'utente è lì).
 *
 * Nota: Chrome 127+ protegge i cookie con app-bound encryption, ma profilo per
 * profilo: quelli protetti vengono saltati e gli altri restano leggibili. Un
 * browser aperto blocca invece il file dei cookie per intero, quindi quei
 * profili vengono provati per ultimi.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const home = os.homedir();
const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');

/** Versioni di riserva, usate solo se il browser non espone la sua. */
const FALLBACK_VERSION = { chrome: 157, edge: 157, brave: 157, vivaldi: 157, chromium: 157, opera: 157, firefox: 145 };

const CHROMIUM = [
  {
    id: 'chrome',
    label: 'Chrome',
    roots: [
      ['local', 'Google/Chrome/User Data'],
      ['home', 'Library/Application Support/Google/Chrome'],
      ['home', '.config/google-chrome'],
      ['home', '.config/google-chrome-beta'],
    ],
  },
  {
    id: 'edge',
    label: 'Edge',
    roots: [
      ['local', 'Microsoft/Edge/User Data'],
      ['home', 'Library/Application Support/Microsoft Edge'],
      ['home', '.config/microsoft-edge'],
    ],
  },
  {
    id: 'brave',
    label: 'Brave',
    roots: [
      ['local', 'BraveSoftware/Brave-Browser/User Data'],
      ['home', 'Library/Application Support/BraveSoftware/Brave-Browser'],
      ['home', '.config/BraveSoftware/Brave-Browser'],
    ],
  },
  {
    id: 'vivaldi',
    label: 'Vivaldi',
    roots: [
      ['local', 'Vivaldi/User Data'],
      ['home', 'Library/Application Support/Vivaldi'],
      ['home', '.config/vivaldi'],
    ],
  },
  {
    id: 'chromium',
    label: 'Chromium',
    roots: [
      ['local', 'Chromium/User Data'],
      ['home', 'Library/Application Support/Chromium'],
      ['home', '.config/chromium'],
    ],
  },
];

const SINGLE_PROFILE = [
  {
    id: 'opera',
    label: 'Opera',
    roots: [
      ['roaming', 'Opera Software/Opera Stable'],
      ['home', 'Library/Application Support/com.operasoftware.Opera'],
      ['home', '.config/opera'],
    ],
  },
];

const FIREFOX_ROOTS = () => {
  const roots = [];
  if (isWin) roots.push(path.join(roaming, 'Mozilla', 'Firefox', 'Profiles'));
  else if (isMac) roots.push(path.join(home, 'Library', 'Application Support', 'Firefox', 'Profiles'));
  else {
    roots.push(path.join(home, '.mozilla', 'firefox'));
    roots.push(path.join(home, 'snap', 'firefox', 'common', '.mozilla', 'firefox'));
    roots.push(path.join(home, '.var', 'app', 'org.mozilla.firefox', '.mozilla', 'firefox'));
  }
  return roots;
};

function baseDir(kind) {
  if (kind === 'local') return isWin ? localAppData : home;
  if (kind === 'roaming') return isWin ? roaming : home;
  return home;
}

function resolveRoot([kind, rel]) {
  return path.join(baseDir(kind), ...rel.split('/'));
}

function mtimeOf(file) {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

/** True se il database dei cookie si apre: un browser aperto lo tiene bloccato. */
function isReadable(file) {
  try {
    const fd = fs.openSync(file, 'r');
    fs.closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

function firstExisting(candidates) {
  for (const file of candidates) {
    if (mtimeOf(file)) return file;
  }
  return '';
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function majorOf(version) {
  const match = String(version || '').match(/(\d{2,})\./);
  return match ? Number(match[1]) : 0;
}

/** Versioni Chromium: il file "Last Version" nella cartella User Data. */
function chromiumVersion(root, id) {
  const raw = readText(path.join(root, 'Last Version')).trim();
  const major = majorOf(raw);
  return major || FALLBACK_VERSION[id] || FALLBACK_VERSION.chrome;
}

/** Versioni Firefox: compatibility.ini del profilo o application.ini installato. */
function firefoxVersion(profileDir) {
  const compat = readText(path.join(profileDir, 'compatibility.ini'));
  const last = (compat.match(/LastVersion=([\d.]+)/) || [])[1];
  const major = majorOf(last);
  if (major) return major;

  const installs = isWin
    ? [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Mozilla Firefox', 'application.ini')]
    : isMac
      ? ['/Applications/Firefox.app/Contents/Resources/application.ini']
      : ['/usr/lib/firefox/application.ini', '/usr/lib64/firefox/application.ini'];
  for (const file of installs) {
    const version = (readText(file).match(/^Version=([\d.]+)/m) || [])[1];
    const found = majorOf(version);
    if (found) return found;
  }
  return FALLBACK_VERSION.firefox;
}

function chromiumProfiles(root) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const profiles = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!/^(Default|Profile \d+)$/.test(entry.name)) continue;
    const dir = path.join(root, entry.name);
    const cookies = firstExisting([
      path.join(dir, 'Network', 'Cookies'),
      path.join(dir, 'Cookies'),
    ]);
    if (!cookies) continue;
    profiles.push({ name: entry.name, dir, cookies, mtime: mtimeOf(cookies), locked: !isReadable(cookies) });
  }
  return profiles;
}

function singleProfiles(root) {
  const cookies = firstExisting([path.join(root, 'Network', 'Cookies'), path.join(root, 'Cookies')]);
  if (!cookies) return [];
  return [{ name: '', dir: root, cookies, mtime: mtimeOf(cookies), locked: !isReadable(cookies) }];
}

function firefoxProfiles() {
  const result = [];
  for (const root of FIREFOX_ROOTS()) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      const cookies = path.join(dir, 'cookies.sqlite');
      if (!mtimeOf(cookies)) continue;
      result.push({ name: entry.name, dir, cookies, mtime: mtimeOf(cookies), locked: !isReadable(cookies) });
    }
  }
  return result;
}

function platformToken() {
  if (isWin) return 'Windows NT 10.0; Win64; x64';
  if (isMac) return 'Macintosh; Intel Mac OS X 10_15_7';
  return 'X11; Linux x86_64';
}

/**
 * UA da usare insieme ai cookie: TikTok (e altri) legano la sessione al
 * browser che ha creato i cookie, quindi cambiare UA li rende inutili.
 */
function userAgent(browser, version) {
  const major = Number(version) || FALLBACK_VERSION[browser] || 157;
  const platform = platformToken();
  if (browser === 'firefox') {
    return `Mozilla/5.0 (${platform}; rv:${major}.0) Gecko/20100101 Firefox/${major}.0`;
  }
  let ua = `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
  if (browser === 'edge') ua += ` Edg/${major}.0.0.0`;
  if (browser === 'opera') ua += ` OPR/${major}.0.0.0`;
  return ua;
}

/** Browser installati: { id, label, version, profiles: [{ name, mtime }] }. */
function detect() {
  const found = [];

  for (const entry of CHROMIUM.concat(SINGLE_PROFILE)) {
    for (const rootSpec of entry.roots) {
      const root = resolveRoot(rootSpec);
      const profiles = entry.id === 'opera' ? singleProfiles(root) : chromiumProfiles(root);
      if (!profiles.length) continue;
      const version = chromiumVersion(root, entry.id);
      found.push({ id: entry.id, label: entry.label, version, profiles });
      break;
    }
  }

  const firefox = firefoxProfiles();
  if (firefox.length) {
    const version = firefoxVersion(firefox[0].dir);
    found.push({ id: 'firefox', label: 'Firefox', version, profiles: firefox });
  }

  return found;
}

let cached = null;

/**
 * Sorgenti cookie per yt-dlp, dalla più usata alla meno recente:
 * { browser, profile, value: "chrome:Profile 2", label, ua, mtime }
 */
function cookieSources(refresh = false) {
  if (cached && !refresh) return cached;

  const list = [];
  for (const browser of detect()) {
    for (const profile of browser.profiles) {
      const value = profile.name ? `${browser.id}:${profile.name}` : browser.id;
      const label = profile.name ? `${browser.label} · ${profile.name}` : browser.label;
      list.push({
        browser: browser.id,
        profile: profile.name,
        value,
        label,
        ua: userAgent(browser.id, browser.version),
        mtime: profile.mtime,
        locked: Boolean(profile.locked),
      });
    }
  }

  // I database leggibili prima: un browser aperto blocca il suo file dei
  // cookie e yt-dlp non riesce nemmeno a copiarlo.
  list.sort((a, b) => {
    if (a.locked !== b.locked) return Number(a.locked) - Number(b.locked);
    if (b.mtime !== a.mtime) return b.mtime - a.mtime;
    const firefoxFirst = Number(b.browser === 'firefox') - Number(a.browser === 'firefox');
    if (firefoxFirst) return firefoxFirst;
    return a.label.localeCompare(b.label);
  });

  cached = list;
  return cached;
}

/**
 * Nomi dei cookie presenti nel database di un profilo, per i domini indicati.
 * Legge una copia del file (il browser chiuso non lo tiene bloccato, ma non va
 * comunque toccato l'originale). Nomi, domini e scadenze nel database non sono
 * cifrati: i valori non vengono letti.
 */
const sessionCache = new Map();

function cookieNamesFor(source, domains) {
  const file = source && source.cookies;
  if (!file || source.locked) return null;
  const key = `${file}|${mtimeOf(file)}|${domains.join(',')}`;
  if (sessionCache.has(key)) return sessionCache.get(key);

  let names = null;
  const copy = path.join(os.tmpdir(), `molidowloader-cookies-${process.pid}-${crypto.randomUUID()}.sqlite`);
  let db = null;
  try {
    fs.copyFileSync(file, copy);
    // eslint-disable-next-line global-require
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(copy, { readOnly: true });
    const firefox = source.browser === 'firefox';
    const table = firefox ? 'moz_cookies' : 'cookies';
    const host = firefox ? 'host' : 'host_key';
    // In secondi: i microsecondi di Chromium superano i numeri sicuri di JS.
    // Chromium conta dal 1601, Firefox dal 1970 (a volte in millisecondi).
    const expiry = firefox
      ? 'CASE WHEN expiry > 100000000000 THEN expiry / 1000 ELSE expiry END'
      : 'expires_utc / 1000000';
    const now = Math.floor(Date.now() / 1000) + (firefox ? 0 : 11644473600);
    const where = domains.map(() => `(${host} = ? OR ${host} LIKE ?)`).join(' OR ');
    const params = domains.flatMap((domain) => [`.${domain}`, `%.${domain}`]);
    const rows = db.prepare(`SELECT name, ${expiry} AS exp FROM ${table} WHERE ${where}`).all(...params);
    names = new Set(
      rows
        .filter((row) => {
          const exp = Number(row.exp) || 0;
          // 0 = cookie di sessione: valido finche' il browser non lo cancella.
          return !exp || exp > now;
        })
        .map((row) => row.name),
    );
  } catch {
    names = null;
  } finally {
    try {
      if (db) db.close();
    } catch {
      /* gia` chiuso */
    }
    try {
      fs.rmSync(copy, { force: true });
    } catch {
      /* la pulizia all'avvio riprova */
    }
  }
  sessionCache.set(key, names);
  return names;
}

/**
 * Per un sito con login (sites.js), le sorgenti cookie divise in tre gruppi:
 * con una sessione valida, senza sessione, e illeggibili (browser aperto o
 * database non leggibile). Serve a provare subito il profilo giusto.
 */
function sessionSources(site, refresh = false) {
  const sources = cookieSources(refresh);
  const result = { signedIn: [], signedOut: [], unknown: [] };
  if (!site || !Array.isArray(site.session)) {
    result.unknown = sources.slice();
    return result;
  }
  const profiles = new Map();
  for (const browser of detect()) {
    for (const profile of browser.profiles) {
      profiles.set(profile.name ? `${browser.id}:${profile.name}` : browser.id, profile);
    }
  }
  for (const source of sources) {
    const profile = profiles.get(source.value);
    const names = profile ? cookieNamesFor({ ...profile, browser: source.browser }, site.domains) : null;
    if (!names) result.unknown.push(source);
    else if (site.session.some((name) => names.has(name))) result.signedIn.push(source);
    else result.signedOut.push(source);
  }
  return result;
}

/** True se il profilo "browser[:profilo]" ha il database bloccato (browser aperto). */
function isLocked(value) {
  const wanted = String(value || '').trim();
  if (!wanted) return false;
  const source = cookieSources(true).find((item) => item.value === wanted);
  return Boolean(source && source.locked);
}

/** UA corrispondente a un valore "browser[:profilo]" (o null). */
function userAgentFor(value) {
  const wanted = String(value || '').trim();
  if (!wanted) return null;
  const source = cookieSources().find((item) => item.value === wanted);
  if (source) return source.ua;
  const browser = wanted.split(':')[0];
  if (!FALLBACK_VERSION[browser]) return null;
  return userAgent(browser, FALLBACK_VERSION[browser]);
}

/** Solo browser e profili, per popolare la UI. */
function listForUi() {
  return detect().map((browser) => ({
    id: browser.id,
    label: browser.label,
    version: browser.version,
    profiles: browser.profiles.map((profile) => ({
      value: profile.name ? `${browser.id}:${profile.name}` : browser.id,
      label: profile.name || 'default',
    })),
  }));
}

module.exports = {
  detect,
  cookieSources,
  sessionSources,
  isLocked,
  userAgentFor,
  listForUi,
  userAgent,
  refresh: () => {
    cached = null;
    return cookieSources();
  },
};
