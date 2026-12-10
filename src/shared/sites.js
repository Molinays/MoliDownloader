/* MoliDowloader — Copyright © 2026 Molinays · SPDX-License-Identifier: MIT */
'use strict';

/**
 * Siti per cui si può accedere dentro l'app. `session` sono i nomi dei cookie
 * che esistono solo dopo il login (gli stessi che controlla yt-dlp).
 * YouTube manca di proposito: Google rifiuta l'accesso nei browser incorporati.
 */
const SITES = [
  { id: 'tiktok', label: 'TikTok', login: 'https://www.tiktok.com/login', domains: ['tiktok.com'], session: ['sessionid', 'sid_tt'] },
  { id: 'instagram', label: 'Instagram', login: 'https://www.instagram.com/accounts/login/', domains: ['instagram.com'], session: ['sessionid'] },
  { id: 'facebook', label: 'Facebook', login: 'https://www.facebook.com/login/', domains: ['facebook.com', 'fb.watch'], session: ['c_user'] },
  { id: 'x', label: 'X (Twitter)', login: 'https://x.com/i/flow/login', domains: ['x.com', 'twitter.com'], session: ['auth_token'] },
  { id: 'reddit', label: 'Reddit', login: 'https://www.reddit.com/login/', domains: ['reddit.com', 'redd.it'], session: ['reddit_session'] },
  { id: 'vimeo', label: 'Vimeo', login: 'https://vimeo.com/log_in', domains: ['vimeo.com'], session: ['vimeo'] },
];

function matchesDomain(host, site) {
  const clean = String(host || '').toLowerCase().replace(/^\./, '');
  return site.domains.some((domain) => clean === domain || clean.endsWith(`.${domain}`));
}

/** Sito a cui appartiene un link, oppure null. */
function siteFor(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return null;
  let host = '';
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`).hostname;
  } catch {
    return null;
  }
  return SITES.find((site) => matchesDomain(host, site)) || null;
}

function siteById(id) {
  return SITES.find((site) => site.id === id) || null;
}

module.exports = {
  SITES,
  siteFor,
  siteById,
  matchesDomain,
};
