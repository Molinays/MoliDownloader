/* MoliDowloader — Copyright © 2026 Molinays · SPDX-License-Identifier: MIT */
'use strict';

/**
 * Accesso ai siti dentro l'app. Chrome ed Edge su Windows cifrano i cookie in
 * modo che yt-dlp non può leggerli: qui l'utente accede in una finestra
 * dell'app (la password la riceve solo il sito) e i cookie di quella sessione
 * vengono passati a yt-dlp in un file temporaneo, cancellato a fine download.
 */

const fs = require('fs');
const electron = require('electron');
const sites = require('../shared/sites');

const PARTITION = 'persist:accounts';

function accountsSession() {
  return electron.session.fromPartition(PARTITION);
}

/** Lo stesso user agent per la finestra di accesso e per yt-dlp. */
function userAgent() {
  const { app } = electron;
  const name = app.getName().replace(/[^\w.-]+/g, '');
  return app.userAgentFallback.replace(new RegExp(`\\s(?:Electron|${name})\\/\\S+`, 'gi'), '');
}

/** Cookie di Electron nel formato Netscape letto da yt-dlp (--cookies). */
function toNetscape(cookies) {
  const lines = ['# Netscape HTTP Cookie File', ''];
  for (const cookie of cookies || []) {
    const fields = [cookie.name, cookie.value, cookie.domain, cookie.path];
    if (!cookie.domain || fields.some((field) => /[\t\r\n]/.test(String(field || '')))) continue;
    const subdomains = !cookie.hostOnly && String(cookie.domain).startsWith('.');
    lines.push(
      [
        `${cookie.httpOnly ? '#HttpOnly_' : ''}${cookie.domain}`,
        subdomains ? 'TRUE' : 'FALSE',
        cookie.path || '/',
        cookie.secure ? 'TRUE' : 'FALSE',
        Math.floor(Number(cookie.expirationDate) || 0),
        cookie.name,
        cookie.value,
      ].join('\t'),
    );
  }
  return `${lines.join('\n')}\n`;
}

function isSignedIn(cookies, site) {
  return cookies.some(
    (cookie) => cookie.value && site.session.includes(cookie.name) && sites.matchesDomain(cookie.domain, site),
  );
}

async function siteCookies(site) {
  const all = await accountsSession().cookies.get({});
  return all.filter((cookie) => sites.matchesDomain(cookie.domain, site));
}

async function status() {
  const all = await accountsSession().cookies.get({});
  return sites.SITES.map((site) => ({ id: site.id, label: site.label, signedIn: isSignedIn(all, site) }));
}

/** Scrive il file dei cookie del sito; false se non c'è una sessione. */
async function exportCookies(siteId, file) {
  const site = sites.siteById(siteId);
  if (!site) return false;
  const cookies = await siteCookies(site);
  if (!isSignedIn(cookies, site)) return false;
  fs.writeFileSync(file, toNetscape(cookies), { encoding: 'utf8', mode: 0o600 });
  return true;
}

const openWindows = new Map();

/** Apre la pagina di accesso; si chiude da sola quando la sessione c'è. */
function signIn(siteId, parent) {
  const site = sites.siteById(siteId);
  if (!site) return Promise.reject(new Error('Sito sconosciuto'));
  if (openWindows.has(siteId)) {
    openWindows.get(siteId).win.focus();
    return openWindows.get(siteId).done;
  }

  const ses = accountsSession();
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const webPreferences = { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false };
  const win = new electron.BrowserWindow({
    parent: parent || undefined,
    width: 520,
    height: 760,
    autoHideMenuBar: true,
    title: `Accedi a ${site.label}`,
    webPreferences,
  });
  const agent = userAgent();

  const guard = (contents) => {
    contents.setUserAgent(agent);
    // Solo pagine web: niente tiktok://, instagram:// e simili.
    const block = (event, url) => {
      if (!/^https?:/i.test(url)) event.preventDefault();
    };
    contents.on('will-navigate', block);
    contents.on('will-redirect', block);
    contents.setWindowOpenHandler(({ url }) =>
      /^https:/i.test(url) || url === 'about:blank'
        ? { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences } }
        : { action: 'deny' },
    );
    contents.on('did-create-window', (child) => guard(child.webContents));
  };
  guard(win.webContents);

  // Con una sessione già presente (magari scaduta) la finestra non deve
  // chiudersi subito: si aspetta che il cookie di sessione cambi.
  const sessionValue = async () => {
    const cookies = await siteCookies(site);
    return cookies
      .filter((cookie) => site.session.includes(cookie.name))
      .map((cookie) => cookie.value)
      .sort()
      .join('|');
  };
  const before = sessionValue();

  let closing = null;
  const check = async () => {
    if (closing || win.isDestroyed()) return;
    if (!isSignedIn(await siteCookies(site), site)) return;
    if ((await sessionValue()) === (await before)) return;
    // Un attimo di margine: il sito scrive altri cookie dopo quello di sessione.
    if (!closing) {
      closing = setTimeout(() => {
        if (!win.isDestroyed()) win.close();
      }, 2000);
    }
  };
  const onChanged = () => {
    check().catch(() => {});
  };
  ses.cookies.on('changed', onChanged);

  const done = new Promise((resolve) => {
    win.on('closed', async () => {
      ses.cookies.removeListener('changed', onChanged);
      clearTimeout(closing);
      openWindows.delete(siteId);
      await ses.cookies.flushStore().catch(() => {});
      const cookies = await siteCookies(site).catch(() => []);
      resolve({ id: siteId, signedIn: isSignedIn(cookies, site) });
    });
  });
  openWindows.set(siteId, { win, done });
  win.loadURL(site.login).catch(() => {});
  return done;
}

async function signOut(siteId) {
  const site = sites.siteById(siteId);
  if (!site) throw new Error('Sito sconosciuto');
  const ses = accountsSession();
  for (const cookie of await siteCookies(site)) {
    const host = String(cookie.domain).replace(/^\./, '');
    await ses.cookies.remove(`https://${host}${cookie.path || '/'}`, cookie.name).catch(() => {});
  }
  for (const domain of site.domains) {
    await ses.clearStorageData({ origin: `https://www.${domain}` }).catch(() => {});
  }
  await ses.cookies.flushStore().catch(() => {});
  return { id: siteId, signedIn: false };
}

module.exports = {
  toNetscape,
  isSignedIn,
  userAgent,
  status,
  exportCookies,
  signIn,
  signOut,
};
