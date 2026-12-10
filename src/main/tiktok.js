/* MoliDowloader — Copyright © 2026 Molinays · SPDX-License-Identifier: MIT */
'use strict';

/**
 * TikTok non serve i video ai visitatori anonimi sulla pagina normale:
 * risponde "TikTok is requiring login for access to this content" anche per i
 * video pubblici. Il player ufficiale (lo stesso iframe usato da oEmbed) però
 * legge un endpoint JSON pubblico, player/api/v1/items, che dichiara gli mp4
 * senza bisogno di cookie né di sessione.
 *
 * Qui lo interroghiamo e restituiamo il link diretto: il download vero e
 * proprio resta a yt-dlp, con titolo e qualità già scelti.
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';
const PLAYER_API = 'https://www.tiktok.com/player/api/v1/items';
const REQUEST_TIMEOUT = 15000;

function normalize(rawUrl) {
  const value = String(rawUrl || '').trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
}

function isTikTok(rawUrl) {
  try {
    const host = new URL(normalize(rawUrl)).hostname.toLowerCase();
    return host === 'tiktok.com' || host.endsWith('.tiktok.com');
  } catch {
    return false;
  }
}

/** ID del video da un link normale, embed, player o link breve. */
function videoId(rawUrl) {
  const value = String(rawUrl || '');
  const match = value.match(
    /tiktok\.com\/(?:@[^/?#]+\/(?:video|photo)|embed(?:\/v2)?|v|player\/v1)\/(\d{6,})/i,
  );
  if (match) return match[1];
  const query = value.match(/[?&](?:item_id|itemId|aweme_id)=(\d{6,})/);
  return query ? query[1] : '';
}

async function request(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  try {
    return await fetch(normalize(url), {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': options.ua || UA,
        accept: options.accept || 'application/json, text/plain, */*',
        'accept-language': 'en-US,en;q=0.9',
        ...(options.referer ? { referer: options.referer } : {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Primo URL http del player (le voci sono CDN diretti). */
function firstUrl(entry) {
  const list = (entry && entry.url_list) || [];
  return list.find((value) => /^https?:\/\//i.test(value)) || '';
}

/**
 * Profilo migliore: bitrate più alto, che è anche il formato che il player
 * usa per la riproduzione normale. I profili includono h264 e h265.
 */
function bestProfile(video) {
  const profiles = Array.isArray(video.profiles) ? [...video.profiles] : [];
  profiles.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
  for (const profile of profiles) {
    const url = firstUrl(profile.play_addr);
    if (url) return { url, profile };
  }
  return { url: firstUrl({ url_list: video.url_list }), profile: null };
}

function cleanTitle(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * Restituisce { url, title, duration, width, height, size, headers } per il
 * video TikTok, oppure lancia un errore leggibile.
 */
async function resolve(rawUrl, onLog) {
  const log = typeof onLog === 'function' ? onLog : () => {};
  let id = videoId(rawUrl);

  // Link breve (vm./vt.): seguo il redirect per arrivare all'ID.
  if (!id) {
    const page = await request(rawUrl, { accept: 'text/html,*/*', referer: 'https://www.tiktok.com/' });
    id = videoId(page.url || '');
    if (!id) {
      const html = await page.text().catch(() => '');
      id = videoId(html) || (html.match(/["']item_?[iI]d["']\s*:\s*["']?(\d{6,})/) || [])[1] || '';
    }
  }
  if (!id) throw new Error('Not a TikTok video link.');

  log(`Video id ${id}.`);
  const response = await request(`${PLAYER_API}?item_ids=${id}`, {
    referer: `https://www.tiktok.com/player/v1/${id}`,
  });
  if (!response.ok) throw new Error(`TikTok player API answered HTTP ${response.status}.`);

  const json = await response.json().catch(() => null);
  if (!json || typeof json !== 'object') throw new Error('TikTok player API returned an invalid response.');

  const item = Array.isArray(json.items) ? json.items[0] : null;
  if (!item) {
    // Un codice diverso da zero e` TikTok che rifiuta la richiesta (limite di
    // frequenza, regione): non dice niente sul video.
    if (json.status_code) {
      throw new Error(
        `TikTok refused the public player request (${json.status_code}${json.status_msg ? `: ${json.status_msg}` : ''}).`,
      );
    }
    throw new Error('TikTok did not return this video: it may be private, removed or region-locked.');
  }

  const video = item.video_info;
  if (!video) {
    throw new Error('This TikTok post is a photo or slideshow: there is no video to download.');
  }

  const { url, profile } = bestProfile(video);
  if (!url) throw new Error('TikTok did not expose a downloadable mp4 for this video.');

  const meta = video.meta || {};
  const title = cleanTitle(item.desc) || `TikTok ${id}`;
  const width = Number(meta.width) || Number(profile && profile.play_addr && profile.play_addr.width) || 0;
  const height = Number(meta.height) || Number(profile && profile.play_addr && profile.play_addr.height) || 0;
  log(`Found ${width && height ? `${width}x${height}` : 'video'}, ${Number(meta.duration) || '?'}s.`);

  return {
    id,
    url,
    title,
    duration: Number(meta.duration) || 0,
    width,
    height,
    size: Number(profile && profile.play_addr && profile.play_addr.data_size) || 0,
    headers: {
      'user-agent': UA,
      referer: 'https://www.tiktok.com/',
    },
  };
}

module.exports = {
  UA,
  isTikTok,
  videoId,
  resolve,
};
