/* MoliDowloader — Copyright © 2026 Molinays · SPDX-License-Identifier: MIT */
'use strict';

/**
 * Traduce gli errori grezzi di yt-dlp, FFmpeg e del resolver in messaggi
 * dell'app: un codice, un titolo, una spiegazione e l'azione da proporre.
 * Il modulo e` puro JavaScript e viene usato sia dal processo principale sia
 * dal renderer, cosi` la scheda in coda e il popup dicono la stessa cosa.
 */

const links = require('./links');
const sites = require('./sites');

/**
 * Ogni tipo ha: codice, icona (glifo mostrato nel popup), titolo, messaggio,
 * suggerimento e azione. {service} diventa il nome del sito quando lo si
 * conosce ("YouTube", "Twitch"...), altrimenti "Questo sito".
 */
const KINDS = {
  login: {
    code: 'MD-101',
    icon: 'lock',
    title: 'Questo link richiede un account',
    message:
      '{service} chiede di aver fatto l\'accesso prima di riprodurre questo link. Senza accesso il download non può partire.',
    hint: 'Accedi al sito e il download riparte da solo. Chrome ed Edge tengono i cookie bloccati, quindi la strada che funziona è accedere dentro l\'app (oppure con Firefox).',
    action: 'login',
  },
  private: {
    code: 'MD-102',
    icon: 'lock',
    title: 'Questo contenuto è privato',
    message:
      'Il proprietario non ha reso pubblico questo link, quindi si può leggere solo accedendo con quell\'account.',
    hint: 'Se con il tuo account riesci a vederlo, accedi con quell\'account e riprova.',
    action: 'login',
  },
  members: {
    code: 'MD-103',
    icon: 'lock',
    title: 'Solo per membri o abbonati',
    message:
      'Questo video è riservato agli iscritti a pagamento del canale. yt-dlp può leggerlo solo da un account abbonato.',
    hint: 'Accedi con l\'account abbonato, poi riprova.',
    action: 'login',
  },
  cookies: {
    code: 'MD-104',
    icon: 'lock',
    title: 'Impossibile leggere i cookie del browser',
    message:
      'Il browser tiene i cookie cifrati o bloccati, quindi yt-dlp non può usare quella sessione. Su Windows succede con Chrome ed Edge.',
    hint: 'Accedi dentro l\'app da Accessi ai siti, oppure scegli Firefox come browser per i cookie in Altre opzioni.',
    action: 'login',
  },
  geo: {
    code: 'MD-201',
    icon: 'globe',
    title: 'Non disponibile nel tuo paese',
    message:
      'Il sito mostra questo contenuto solo in alcuni paesi e la tua rete non è tra questi.',
    hint: 'Imposta un proxy del paese giusto in Altre opzioni, oppure usa una VPN. L\'app non può aggirare da sola un blocco regionale.',
    action: 'none',
  },
  removed: {
    code: 'MD-202',
    icon: 'cross',
    title: 'Questo link non esiste più',
    message:
      'La pagina risulta inesistente: il video potrebbe essere stato eliminato, reso privato dopo la condivisione, oppure l\'indirizzo è scritto male.',
    hint: 'Apri il link nel browser per controllarlo, poi incolla di nuovo l\'indirizzo giusto.',
    action: 'none',
  },
  live: {
    code: 'MD-203',
    icon: 'clock',
    title: 'Non è ancora iniziato',
    message:
      'Questa pagina è una prima programmata o una diretta non ancora partita, quindi non c\'è ancora nessuna registrazione da salvare.',
    hint: 'Aspetta che inizi e scaricala mentre è in diretta, oppure torna quando la registrazione è pronta.',
    action: 'none',
  },
  unsupported: {
    code: 'MD-301',
    icon: 'plug',
    title: 'Sito non supportato',
    message:
      'yt-dlp non sa leggere questo indirizzo e il lettore integrato non ha trovato nessun video nella pagina.',
    hint: 'Aggiorna yt-dlp da Info: i siti nuovi vengono aggiunti di continuo. Se è già all\'ultima versione, probabilmente il sito nasconde il video dietro uno script.',
    action: 'update',
  },
  format: {
    code: 'MD-302',
    icon: 'wave',
    title: 'Nessun flusso utilizzabile',
    message:
      'La pagina ha risposto, ma nessuno dei suoi flussi si può salvare come file normale: il lettore potrebbe fornire solo frammenti o cifrarli.',
    hint: 'Riprova dal link del sito, oppure scegli un\'altra qualità. Se il sito ha cambiato lettore, aggiorna yt-dlp.',
    action: 'retry',
  },
  audioOnly: {
    code: 'MD-303',
    icon: 'wave',
    title: 'Il sito ha inviato solo l\'audio',
    message:
      'Il download è riuscito, ma il file non ha la traccia video: il sito ha fornito la versione solo audio di questo link.',
    hint: 'Riprova tra qualche minuto: diverse piattaforme pubblicano video e audio separatamente e il video non era ancora pronto.',
    action: 'retry',
  },
  twitchProcessing: {
    code: 'MD-304',
    icon: 'wave',
    title: 'Twitch sta ancora preparando questo video',
    message:
      'Il VOD esiste, ma Twitch ha fornito solo l\'audio. La versione video di questa registrazione non è ancora disponibile.',
    hint: 'Aspetta qualche minuto e riprova: quando Twitch finisce di preparare il video, l\'app scarica il video completo con l\'audio.',
    action: 'retry',
  },
  novideo: {
    code: 'MD-305',
    icon: 'cross',
    title: 'Questo post non contiene video',
    message:
      'Il link si apre, ma contiene solo testo o foto. Le presentazioni di foto non si possono salvare come video.',
    hint: 'Controlla il link e incolla l\'indirizzo del post che contiene il video.',
    action: 'none',
  },
  drm: {
    code: 'MD-204',
    icon: 'lock',
    title: 'Questo video è protetto da copia',
    message:
      '{service} protegge questo video con un DRM. MoliDowloader non rimuove le protezioni da copia.',
    hint: 'Usa il download offline offerto dal servizio stesso, se c\'è.',
    action: 'none',
  },
  blocked: {
    code: 'MD-404',
    icon: 'cross',
    title: 'Il sito ha rifiutato la richiesta',
    message:
      '{service} ha risposto "accesso negato": sta bloccando i download automatici, la tua rete o le richieste fatte senza account.',
    hint: 'Riprova tra poco. Se continua a non funzionare, accedi al sito o aggiorna yt-dlp da Info.',
    action: 'retry',
  },
  token: {
    code: 'MD-401',
    icon: 'key',
    title: 'Il link del flusso è scaduto',
    message:
      'Il lettore ha fornito un link temporaneo che non è più valido. Di solito questi link durano pochi minuti.',
    hint: 'Premi Riprova: l\'app chiede al sito un link nuovo e fa ripartire il download.',
    action: 'retry',
  },
  rate: {
    code: 'MD-402',
    icon: 'clock',
    title: 'Il sito sta limitando le richieste',
    message:
      'Il server ha risposto "troppe richieste": chiede all\'app di rallentare prima di inviare altri dati.',
    hint: 'Aspetta un minuto e riprova. Aiuta anche ridurre i download in parallelo in Altre opzioni.',
    action: 'retry',
  },
  network: {
    code: 'MD-403',
    icon: 'plug',
    title: 'Connessione interrotta',
    message:
      'Il download si è fermato durante il collegamento al server: la connessione è caduta, il proxy l\'ha rifiutata o il sito ha smesso di rispondere.',
    hint: 'Controlla la rete e premi Riprova. Se usi un proxy, verifica che sia attivo.',
    action: 'retry',
  },
  disk: {
    code: 'MD-501',
    icon: 'disk',
    title: 'Impossibile scrivere il file',
    message:
      'Il sistema ha rifiutato di scrivere il file: il disco è pieno, la cartella è di sola lettura oppure il percorso è troppo lungo.',
    hint: 'Libera un po\' di spazio o scegli un\'altra cartella in Altre opzioni, poi riprova.',
    action: 'none',
  },
  ffmpeg: {
    code: 'MD-502',
    icon: 'wave',
    title: 'FFmpeg non è riuscito a completare il file',
    message:
      'Le tracce video e audio sono state scaricate, ma unirle o convertirle non è riuscito. Il formato di origine è insolito o in parte danneggiato.',
    hint: 'Prova un altro formato o un\'altra qualità. Aggiornare yt-dlp e FFmpeg da Info risolve la maggior parte di questi casi.',
    action: 'update',
  },
  playlist: {
    code: 'MD-601',
    icon: 'list',
    title: 'Niente da scaricare in questa playlist',
    message:
      'La playlist è stata letta, ma non contiene elementi riproducibili: potrebbe essere vuota, privata o piena di elementi non disponibili.',
    hint: 'Apri la playlist nel browser per controllarla, poi incolla di nuovo il link.',
    action: 'none',
  },
  spotify: {
    code: 'MD-602',
    icon: 'note',
    title: 'Impossibile leggere Spotify',
    message:
      'La pagina pubblica di questo link Spotify non elenca i brani. Spotify mostra l\'elenco dei brani solo per i link pubblici.',
    hint: 'Controlla che la playlist o l\'album siano pubblici, poi incolla di nuovo il link. I singoli brani funzionano con il normale link di condivisione.',
    action: 'retry',
  },
  engine: {
    code: 'MD-701',
    icon: 'plug',
    title: 'Mancano i motori di download',
    message:
      'yt-dlp o FFmpeg non è installato nella cartella dell\'app, quindi non si può scaricare né convertire nulla.',
    hint: 'Apri Info e premi il pulsante di installazione del motore che manca, poi riprova.',
    action: 'update',
  },
  unknown: {
    code: 'MD-900',
    icon: 'cross',
    title: 'Download non riuscito',
    message:
      'Il download si è fermato prima che il file fosse completo.',
    hint: 'Apri il registro per vedere cosa ha risposto il sito. Se la causa era temporanea, riprovare di solito funziona.',
    action: 'retry',
  },
};

function text(value) {
  return String(value == null ? '' : value)
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ordine di controllo: i casi specifici vengono prima di quelli generici. */
const RULES = [
  {
    kind: 'engine',
    test: /(?:yt-dlp|ffmpeg|ffprobe) non trovato|yt-dlp not found|ffmpeg (?:not found|is missing)|engines? (?:are )?missing|spawn .*enoent/i,
  },
  {
    kind: 'playlist',
    test: /playlist is empty|did not list any playable|does not contain any playable|no entries (?:were )?found|empty playlist/i,
  },
  {
    kind: 'spotify',
    test: /could not read this spotify|spotify did not list|this is not a valid spotify link|spotify returned http/i,
  },
  {
    kind: 'members',
    test: /members[- ]only|only available to (?:members|subscribers|sponsors)|subscriber[- ]only|is only available to subscribers|paid membership/i,
  },
  {
    kind: 'cookies',
    test: /failed to decrypt with dpapi|app-bound encryption|could not (?:copy|find) .*cookies? database|failed to load cookies/i,
  },
  {
    kind: 'drm',
    test: /\bdrm\b/i,
  },
  {
    kind: 'private',
    test: /private video|this video is private|is private|has been made private|access denied.*private/i,
  },
  {
    kind: 'login',
    test: /sign in|log ?in required|login required|requires? (?:a )?(?:login|sign[- ]?in|account|authentication)|not a bot|confirm you(?:'|’)re not a bot|authentication required|account (?:is )?required|cookies? (?:are )?(?:needed|required)|requested content is not available, rate-limit reached or login required|may require a login|requiring login|only works when logged[- ]in|sent an empty media response|--cookies-from-browser|http error 401|unauthorized/i,
  },
  {
    kind: 'geo',
    test: /not available in your country|geo[- ]?(?:blocked|restricted)|blocked in your country|unavailable in your region|region[- ]locked|ip address is blocked from accessing this post/i,
  },
  {
    kind: 'live',
    test: /will begin in|premiere will|live event will|not started yet|is not live yet/i,
  },
  {
    kind: 'removed',
    test: /video unavailable|this video is unavailable|has been removed|no longer available|does not exist|has been deleted|content is not available|http error (?:404|410)|gone\b/i,
  },
  {
    kind: 'twitchProcessing',
    test: /twitch sta ancora elaborando|twitch is still processing|only audio is available right now/i,
  },
  {
    kind: 'audioOnly',
    test: /only returned an audio stream|no video to save|audio stream.*no video|file has no video/i,
  },
  {
    kind: 'novideo',
    test: /photo or slideshow|no video could be found|there is no video in this|no video in this (?:post|tweet)|there's no video/i,
  },
  {
    kind: 'token',
    test: /token (?:has )?expired|expired token|link may have expired|link del player potrebbe essere scaduto|the player rejected the stream/i,
  },
  {
    kind: 'blocked',
    test: /http error 403|forbidden|cloudflare|refused the public player request|ip address is blocked/i,
  },
  {
    kind: 'rate',
    test: /http error 429|too many requests|rate[- ]?limit|slow down/i,
  },
  {
    kind: 'ffmpeg',
    test: /ffmpeg|ffprobe|postprocess|conversion failed|merging of multiple formats|unable to merge/i,
  },
  {
    kind: 'disk',
    test: /no space left|enospc|permission denied|eacces|eperm|read-only file system|disk (?:is )?full|filename too long|path too long|unable to (?:write|open) (?:file|data)/i,
  },
  {
    kind: 'unsupported',
    test: /unsupported url|nessun video trovato nella pagina|no suitable extractor|is not a valid url|no video found on the page|this site is not supported|no video formats found/i,
  },
  {
    kind: 'format',
    test: /no downloadable|no usable stream|did not point to a playlist|no stream found|player did not (?:load|request)|cannot download|stream not found/i,
  },
  {
    kind: 'network',
    test: /getaddrinfo|failed to resolve|name resolution|transporterror|enotfound|econnreset|econnrefused|etimedout|network|connection|timed out|timeout|ssl|certificate|remote end closed|temporary failure|unable to download (?:video|web) data/i,
  },
  {
    kind: 'format',
    test: /unable to extract|extractor error|unexpected response|player response|signature/i,
  },
];

/** Nome usato quando il sito non e` riconosciuto: apre sempre la frase. */
const FALLBACK_SERVICE = 'Questo sito';

function serviceName(context) {
  if (context && context.serviceLabel) return context.serviceLabel;
  const url = context && context.url ? context.url : '';
  const label = url ? links.info(url).serviceLabel : '';
  return label || FALLBACK_SERVICE;
}

/**
 * Restituisce { code, kind, icon, title, message, hint, action, loginUrl, raw }.
 * `raw` e` il messaggio originale, utile nel log e nel popup.
 */
function explain(input, context) {
  const raw = text(input);
  const ctx = context || {};
  let kind = 'unknown';
  for (const rule of RULES) {
    if (rule.test.test(raw)) {
      kind = rule.kind;
      break;
    }
  }
  const source = KINDS[kind] || KINDS.unknown;
  const service = serviceName(ctx);
  const url = ctx.url || '';
  return {
    code: source.code,
    kind,
    icon: source.icon,
    title: source.title,
    message: source.message.replace(/\{service\}/g, service),
    hint: source.hint,
    action: source.action,
    serviceLabel: service === FALLBACK_SERVICE ? '' : service,
    loginUrl: url ? links.loginUrlFor(url) : '',
    account: (url && sites.siteFor(url) || {}).id || '',
    raw,
  };
}

module.exports = {
  KINDS,
  explain,
  text,
};
