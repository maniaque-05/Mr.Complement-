/* ==========================================================================
   Mr.Complément — serveur de la boutique (Cloudflare Pages, mode « _worker.js »)

   Ce fichier ne sert QUE les adresses qui commencent par /api/ (voir _routes.json).
   Le reste du site (index.html, admin.html…) est servi directement par Cloudflare.

   Il faut, dans le projet Pages (Réglages) :
     - une liaison KV nommée        SHOP_KV         (stockage des prix, packs, historique)
     - un secret / une variable     ADMIN_PASSWORD  (mot de passe de départ de l'administrateur)

   Adresses :
     GET  /api/config.js          réglages publics (lus par la page client)
     POST /api/login              connexion de l'administrateur
     POST /api/logout             déconnexion
     GET  /api/admin/me           état de la connexion
     GET  /api/admin/config       réglages actuels (admin)
     PUT  /api/admin/config       enregistrer + publier (admin)
     GET  /api/admin/history      liste des anciennes versions (admin)
     POST /api/admin/restore      revenir à une ancienne version (admin)
     POST /api/admin/password     changer le mot de passe (admin)
     POST /api/track              (public) événements anonymes : produit présenté / ajouté au panier / commandé
     GET  /api/stats              (public) taux d'ajout au panier par produit, seulement quand l'échantillon est assez grand
     GET  /api/admin/stats        statistiques détaillées (admin) ?days=7|30|0 (0 = depuis le début)
     POST /api/admin/stats/reset  remettre les statistiques à zéro (admin)
   ========================================================================== */

import { DurableObject } from 'cloudflare:workers';

const SESSION_DAYS = 7;
const MAX_HISTORY = 40;
const MAX_BODY = 120000;
const PBKDF2_ITER = 100000;
const KEY_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const COOKIE = 'mm_admin';
const enc = new TextEncoder();

/* ---------- Réponses ---------- */
const SEC = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
};
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'" }, SEC, headers),
  });
}
function err(status, code, message, extra) {
  return json(Object.assign({ error: code, message }, extra || {}), status);
}

/* ---------- Outils de chiffrement ---------- */
function b64(bytes) {
  let s = '';
  bytes = new Uint8Array(bytes);
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function unb64(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
function randomId(n) {
  const a = new Uint8Array(n || 12);
  crypto.getRandomValues(a);
  return Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('');
}
async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
  return Array.from(new Uint8Array(sig), (x) => x.toString(16).padStart(2, '0')).join('');
}
/* comparaison en temps constant (on compare des empreintes de même longueur) */
async function safeEqual(a, b) {
  const k = 'mm-compare';
  const [ha, hb] = await Promise.all([hmacHex(k, String(a)), hmacHex(k, String(b))]);
  let d = 0;
  for (let i = 0; i < ha.length; i++) d |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return d === 0;
}
async function derive(password, saltB64, iter) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(saltB64), iterations: iter || PBKDF2_ITER }, base, 256);
  return b64(bits);
}

/* ---------- Stockage ---------- */
async function kvGetJson(env, key) {
  const v = await env.SHOP_KV.get(key, 'json');
  return v || null;
}
const loadConfig = (env) => kvGetJson(env, 'config');
const loadAuth = (env) => kvGetJson(env, 'auth');
async function loadHistory(env) {
  const h = await kvGetJson(env, 'history');
  return Array.isArray(h) ? h : [];
}

/* ---------- Nettoyage des réglages reçus (on ne fait jamais confiance au navigateur) ---------- */
function cleanInt(v, max) {
  const n = typeof v === 'number' ? v : parseInt(String(v == null ? '' : v).replace(/\D/g, ''), 10);
  return Number.isFinite(n) && n > 0 && n <= (max || 99999999) ? Math.round(n) : null;
}
function cleanStr(v, max, fallback) {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
  return s || fallback || '';
}
function eachKey(obj, fn) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
  Object.keys(obj).forEach((k) => {
    if (KEY_RE.test(k)) fn(k, obj[k]);
  });
}
function sanitize(c) {
  c = c && typeof c === 'object' ? c : {};
  const out = {
    v: 1,
    updatedAt: 0,
    shopName: cleanStr(c.shopName, 60, 'Mr.Complément'),
    whatsapp: String(c.whatsapp == null ? '' : c.whatsapp).replace(/\D/g, '').replace(/^00/, '').slice(0, 15),
    currency: cleanStr(c.currency, 8, 'FCFA'),
    prices: {},
    oldPrices: {},
    soldOut: {},
    soon: {},
    soldOutVariants: {},
    badges: {},
    desc: {},
    packs: [],
  };
  eachKey(c.prices, (k, v) => { const n = cleanInt(v); if (n) out.prices[k] = n; });
  eachKey(c.oldPrices, (k, v) => { const n = cleanInt(v); if (n) out.oldPrices[k] = n; });
  eachKey(c.soldOut, (k, v) => { if (v) out.soldOut[k] = true; });
  eachKey(c.soon, (k, v) => { if (v) out.soon[k] = true; });
  eachKey(c.soldOutVariants, (k, v) => {
    if (!Array.isArray(v)) return;
    const names = [];
    v.slice(0, 20).forEach((x) => { const s = cleanStr(x, 40); if (s && names.indexOf(s) < 0) names.push(s); });
    if (names.length) out.soldOutVariants[k] = names;
  });
  eachKey(c.badges, (k, v) => { if (v === 'promo' || v === 'new') out.badges[k] = v; });
  eachKey(c.desc, (k, v) => { const s = cleanStr(v, 1200); if (s) out.desc[k] = s; });
  const seen = {};
  (Array.isArray(c.packs) ? c.packs : []).slice(0, 20).forEach((p) => {
    if (!p || typeof p !== 'object') return;
    let id = KEY_RE.test(String(p.id)) ? String(p.id) : 'pk' + randomId(4);
    while (seen[id]) id = 'pk' + randomId(4);
    seen[id] = true;
    const items = (Array.isArray(p.items) ? p.items : []).filter((x) => KEY_RE.test(String(x))).slice(0, 10).map(String);
    if (!items.length) return;
    out.packs.push({ id, name: cleanStr(p.name, 60, 'Pack'), desc: cleanStr(p.desc, 300), price: cleanInt(p.price), items });
  });
  return out;
}

/* ---------- Session ---------- */
function secretFor(env, auth) {
  return String(env.ADMIN_PASSWORD) + '|' + ((auth && auth.sid) || '');
}
async function makeToken(env, auth) {
  const payload = Date.now() + SESSION_DAYS * 86400000 + '.' + randomId(8);
  return payload + '.' + (await hmacHex(secretFor(env, auth), payload));
}
function cookieOf(request, name) {
  const h = request.headers.get('cookie') || '';
  const parts = h.split(/;\s*/);
  for (let i = 0; i < parts.length; i++) {
    const j = parts[i].indexOf('=');
    if (j > 0 && parts[i].slice(0, j) === name) return parts[i].slice(j + 1);
  }
  return '';
}
function sessionCookie(token, maxAge) {
  return COOKIE + '=' + token + '; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=' + maxAge;
}
async function isAuthed(request, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const t = cookieOf(request, COOKIE);
  const m = /^(\d+)\.([0-9a-f]+)\.([0-9a-f]{64})$/.exec(t);
  if (!m || Number(m[1]) < Date.now()) return false;
  const auth = await loadAuth(env);
  const good = await hmacHex(secretFor(env, auth), m[1] + '.' + m[2]);
  return safeEqual(m[3], good);
}
async function passwordOk(env, auth, pw) {
  if (await safeEqual(pw, env.ADMIN_PASSWORD)) return true;   /* mot de passe de secours (Cloudflare) */
  if (auth && auth.hash) return safeEqual(await derive(pw, auth.salt, auth.iter), auth.hash);
  return false;
}

/* ---------- Lecture du corps de requête ---------- */
async function readJson(request) {
  const txt = await request.text();
  if (txt.length > MAX_BODY) throw Object.assign(new Error('too_big'), { status: 413 });
  try {
    return JSON.parse(txt || '{}');
  } catch (e) {
    throw Object.assign(new Error('bad_json'), { status: 400 });
  }
}
function sameOrigin(request) {
  const o = request.headers.get('origin');
  if (!o) return true;
  try { return new URL(o).host === new URL(request.url).host; } catch (e) { return false; }
}

/* ---------- Réglages publics ---------- */
function jsSafe(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
async function publicConfigJs(env) {
  const h = Object.assign({ 'content-type': 'application/javascript; charset=utf-8', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  if (!env.SHOP_KV) return new Response('/* stockage non relié : réglages de config.js utilisés */', { headers: Object.assign({ 'cache-control': 'no-store' }, h) });
  try {
    const cfg = await loadConfig(env);
    if (!cfg) return new Response('/* aucun réglage publié : réglages de config.js utilisés */', { headers: Object.assign({ 'cache-control': 'public, max-age=15' }, h) });
    const pub = Object.assign({}, cfg, { publishedAt: cfg.updatedAt });
    return new Response('window.SHOP_CONFIG=' + jsSafe(pub) + ';', { headers: Object.assign({ 'cache-control': 'public, max-age=15' }, h) });
  } catch (e) {
    return new Response('/* indisponible : réglages de config.js utilisés */', { headers: Object.assign({ 'cache-control': 'no-store' }, h) });
  }
}


/* ==========================================================================
   Statistiques (vrai comptage) — Durable Object avec base SQLite
   Pourquoi pas le KV : le KV ne sait pas compter sans perdre des événements quand plusieurs clients arrivent en même temps
   (et il est limité à 1 000 écritures par jour). Ici chaque compteur est exact.

   Modèle : une ligne par (jour, produit, visiteur anonyme) avec trois indicateurs 0/1 : vu, ajouté au panier, commandé.
   Un « visiteur » est un identifiant aléatoire gardé dans le navigateur : aucun nom, numéro ni adresse IP n'est enregistré.
   ========================================================================== */
const MIN_VIEWERS_PUBLIC = 20;      /* en dessous, le pourcentage n'est pas affiché aux clients (trop peu de visiteurs pour être fiable) */
const PUBLIC_WINDOW_DAYS = 90;
const TZ_OFFSET_MS = 3600000;       /* Bénin : UTC+1, pour que « aujourd'hui » corresponde à la journée du vendeur */
function dayStr(ms) { return new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 10); }
function daysAgoStr(n) { return dayStr(Date.now() - n * 86400000); }

export class Stats extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS pv(
      day TEXT NOT NULL, product TEXT NOT NULL, vid TEXT NOT NULL,
      viewed INTEGER NOT NULL DEFAULT 0, carted INTEGER NOT NULL DEFAULT 0, ordered INTEGER NOT NULL DEFAULT 0,
      qty INTEGER NOT NULL DEFAULT 0, oqty INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(day, product, vid))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS vr(day TEXT NOT NULL, product TEXT NOT NULL, variant TEXT NOT NULL, adds INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, product, variant))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS rl(k TEXT PRIMARY KEY, h INTEGER NOT NULL, n INTEGER NOT NULL)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS pv_day ON pv(day)`);
  }

  /* limite d'événements par heure et par clé (visiteur / adresse) : évite qu'un script gonfle les chiffres */
  limited(key, add, max) {
    const h = Math.floor(Date.now() / 3600000);
    const row = this.sql.exec('SELECT h, n FROM rl WHERE k = ?', key).toArray()[0];
    const n = (row && row.h === h ? row.n : 0) + add;
    if (n > max) return true;
    this.sql.exec('INSERT INTO rl(k,h,n) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET h=excluded.h, n=excluded.n', key, h, n);
    return false;
  }

  track(vid, ipKey, events) {
    if (this.limited('v:' + vid, events.length, 150) || this.limited('i:' + ipKey, events.length, 600)) return { ok: false, limited: true };
    const day = dayStr(Date.now());
    for (const e of events) {
      if (e.t === 'view') {
        this.sql.exec('INSERT INTO pv(day,product,vid,viewed) VALUES(?,?,?,1) ON CONFLICT(day,product,vid) DO UPDATE SET viewed=1', day, e.p, vid);
      } else if (e.t === 'cart') {
        this.sql.exec('INSERT INTO pv(day,product,vid,carted,qty) VALUES(?,?,?,1,?) ON CONFLICT(day,product,vid) DO UPDATE SET carted=1, qty=qty+excluded.qty', day, e.p, vid, e.q);
        if (e.v) this.sql.exec('INSERT INTO vr(day,product,variant,adds) VALUES(?,?,?,?) ON CONFLICT(day,product,variant) DO UPDATE SET adds=adds+excluded.adds', day, e.p, e.v, e.q);
      } else if (e.t === 'order') {
        this.sql.exec('INSERT INTO pv(day,product,vid,ordered,oqty) VALUES(?,?,?,1,?) ON CONFLICT(day,product,vid) DO UPDATE SET ordered=1, oqty=oqty+excluded.oqty', day, e.p, vid, e.q);
      }
    }
    if (Math.random() < 0.02) {   /* ménage : on garde 13 mois */
      const old = daysAgoStr(400);
      this.sql.exec('DELETE FROM pv WHERE day < ?', old);
      this.sql.exec('DELETE FROM vr WHERE day < ?', old);
      this.sql.exec('DELETE FROM rl WHERE h < ?', Math.floor(Date.now() / 3600000) - 3);
    }
    return { ok: true };
  }

  /* agrégats sur [since, until[ (jours « AAAA-MM-JJ ») */
  agg(since, until) {
    const products = {};
    this.sql.exec(
      `SELECT product, COUNT(*) AS vis, SUM(v) AS viewers, SUM(v*c) AS view_cart, SUM(v*o) AS view_order, SUM(c) AS carters, SUM(o) AS orderers, SUM(q) AS qty, SUM(oq) AS oqty FROM (
         SELECT product, vid, MAX(viewed) AS v, MAX(carted) AS c, MAX(ordered) AS o, SUM(qty) AS q, SUM(oqty) AS oq FROM pv WHERE day >= ? AND day < ? GROUP BY product, vid
       ) GROUP BY product`, since, until
    ).toArray().forEach((r) => {
      products[r.product] = { viewers: r.viewers || 0, viewCart: r.view_cart || 0, viewOrder: r.view_order || 0, carters: r.carters || 0, orderers: r.orderers || 0, qty: r.qty || 0, oqty: r.oqty || 0 };
    });
    const t = this.sql.exec(
      `SELECT COUNT(*) AS visitors, SUM(v) AS viewers, SUM(c) AS carters, SUM(o) AS orderers FROM (
         SELECT vid, MAX(viewed) AS v, MAX(carted) AS c, MAX(ordered) AS o FROM pv WHERE day >= ? AND day < ? GROUP BY vid)`, since, until
    ).toArray()[0] || {};
    return { products, totals: { visitors: t.visitors || 0, viewers: t.viewers || 0, carters: t.carters || 0, orderers: t.orderers || 0 } };
  }

  summary(days) {
    const end = daysAgoStr(-1);                       /* demain : borne exclusive */
    const since = days ? daysAgoStr(days - 1) : '0000-00-00';
    const cur = this.agg(since, end);
    let prev = null;
    if (days) prev = this.agg(daysAgoStr(2 * days - 1), since);
    const variants = {};
    this.sql.exec('SELECT product, variant, SUM(adds) AS adds FROM vr WHERE day >= ? GROUP BY product, variant ORDER BY adds DESC', since).toArray()
      .forEach((r) => { (variants[r.product] = variants[r.product] || []).push({ name: r.variant, adds: r.adds }); });
    const daily = this.sql.exec('SELECT day, SUM(viewed) AS views, SUM(carted) AS carts, SUM(ordered) AS orders FROM pv WHERE day >= ? GROUP BY day ORDER BY day', days ? since : daysAgoStr(89)).toArray();
    return { days, since, current: cur, previous: prev, variants, daily, minPublic: MIN_VIEWERS_PUBLIC };
  }

  /* ce que voient les clients : pourcentage de visiteurs qui ont ajouté le produit au panier, seulement si l'échantillon est assez grand */
  publicStats() {
    const a = this.agg(daysAgoStr(PUBLIC_WINDOW_DAYS - 1), daysAgoStr(-1)).products;
    const ids = Object.keys(a);
    const ranked = ids.filter((id) => a[id].viewers >= MIN_VIEWERS_PUBLIC).sort((x, y) => (a[y].viewCart / a[y].viewers) - (a[x].viewCart / a[x].viewers) || a[y].viewCart - a[x].viewCart);
    const out = {};
    ranked.forEach((id, i) => {
      out[id] = { n: a[id].viewers, r: Math.round((100 * a[id].viewCart) / a[id].viewers), k: ranked.length >= 3 ? i + 1 : 0 };
    });
    return { min: MIN_VIEWERS_PUBLIC, days: PUBLIC_WINDOW_DAYS, products: out, ranked: ranked.length };
  }

  reset() {
    this.sql.exec('DELETE FROM pv');
    this.sql.exec('DELETE FROM vr');
    this.sql.exec('DELETE FROM rl');
    return { ok: true };
  }
}

let catalogIds = null, catalogAt = 0;
async function knownProducts(request, env) {
  if (catalogIds && Date.now() - catalogAt < 600000) return catalogIds;
  try {
    const r = await env.ASSETS.fetch(new Request(new URL('/catalog.json', request.url)));
    const list = await r.json();
    catalogIds = {};
    list.forEach((p) => { if (p && KEY_RE.test(String(p.id))) catalogIds[p.id] = true; });
    catalogAt = Date.now();
  } catch (e) { /* catalogue illisible : on garde l'ancien s'il y en a un */ }
  return catalogIds;
}
function statsStub(env) { return env.STATS ? env.STATS.get(env.STATS.idFromName('main')) : null; }

async function handleTrack(request, env) {
  if (!sameOrigin(request)) return err(403, 'forbidden', 'Requête refusée.');
  const stub = statsStub(env);
  if (!stub) return new Response(null, { status: 204 });
  const txt = await request.text();
  if (txt.length > 4000) return err(413, 'too_big', 'Envoi trop volumineux.');
  let body;
  try { body = JSON.parse(txt); } catch (e) { return err(400, 'bad_json', 'Requête illisible.'); }
  const vid = String(body && body.vid || '');
  if (!/^[a-f0-9]{16,64}$/.test(vid) || !Array.isArray(body.ev)) return err(400, 'bad', 'Requête illisible.');
  const known = await knownProducts(request, env);
  const events = [];
  body.ev.slice(0, 20).forEach((e) => {
    if (!e || (e.t !== 'view' && e.t !== 'cart' && e.t !== 'order')) return;
    const p = String(e.p || '');
    if (!known || !known[p]) return;
    const q = Math.max(1, Math.min(99, parseInt(e.q, 10) || 1));
    const v = cleanStr(e.v, 40);
    events.push({ t: e.t, p, q, v: e.t === 'cart' ? v : '' });
  });
  if (!events.length) return json({ ok: true, n: 0 });
  const ip = request.headers.get('cf-connecting-ip') || 'inconnu';
  const ipKey = (await hmacHex('mm-ip', ip + '|' + dayStr(Date.now()))).slice(0, 16);   /* empreinte du jour : on ne garde pas l'adresse */
  return json(await stub.track(vid, ipKey, events));
}

/* ---------- Routes ---------- */
async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;

  if (path === '/api/config.js' && (method === 'GET' || method === 'HEAD')) return publicConfigJs(env);

  if (path === '/api/track' && method === 'POST') return handleTrack(request, env);
  if (path === '/api/stats' && method === 'GET') {
    const stub = statsStub(env);
    if (!stub) return json({ min: MIN_VIEWERS_PUBLIC, products: {}, ranked: 0 }, 200, { 'cache-control': 'public, max-age=120' });
    return json(await stub.publicStats(), 200, { 'cache-control': 'public, max-age=120' });
  }

  if (!path.startsWith('/api/')) return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });

  if (!env.SHOP_KV) {
    return err(503, 'no_kv', 'Le stockage (KV) n’est pas encore relié au projet : liaison « SHOP_KV » manquante dans les réglages Cloudflare.');
  }

  if (path === '/api/admin/me' && method === 'GET') {
    return json({ configured: !!env.ADMIN_PASSWORD, auth: await isAuthed(request, env) });
  }

  /* toutes les actions qui modifient quelque chose */
  if (method !== 'GET') {
    if (!sameOrigin(request) || request.headers.get('x-requested-with') !== 'mm-admin') return err(403, 'forbidden', 'Requête refusée.');
  }

  if (path === '/api/login' && method === 'POST') {
    if (!env.ADMIN_PASSWORD) return err(503, 'not_configured', 'Le mot de passe administrateur n’est pas encore défini sur Cloudflare (variable ADMIN_PASSWORD).');
    const ip = request.headers.get('cf-connecting-ip') || 'inconnu';
    const rl = 'rl:' + ip;
    const tries = parseInt(await env.SHOP_KV.get(rl), 10) || 0;
    if (tries >= 8) return err(429, 'too_many', 'Trop de tentatives. Réessaie dans 15 minutes.');
    const body = await readJson(request);
    const auth = await loadAuth(env);
    if (!(await passwordOk(env, auth, String(body.password == null ? '' : body.password).slice(0, 200)))) {
      await env.SHOP_KV.put(rl, String(tries + 1), { expirationTtl: 900 });
      return err(401, 'bad_password', 'Mot de passe incorrect.');
    }
    if (tries) await env.SHOP_KV.delete(rl);
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie(await makeToken(env, auth), SESSION_DAYS * 86400) });
  }

  if (path === '/api/logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
  }

  if (path.startsWith('/api/admin/')) {
    if (!(await isAuthed(request, env))) return err(401, 'auth', 'Session expirée : reconnecte-toi.');

    if (path === '/api/admin/config' && method === 'GET') {
      const cfg = await loadConfig(env);
      return json({ config: cfg, updatedAt: cfg ? cfg.updatedAt : 0 });
    }

    if (path === '/api/admin/config' && method === 'PUT') {
      const body = await readJson(request);
      const current = await loadConfig(env);
      const curTs = current ? current.updatedAt : 0;
      if ((Number(body.baseUpdatedAt) || 0) !== curTs) {
        return err(409, 'conflict', 'Les réglages ont été modifiés depuis un autre appareil ou onglet. Recharge pour voir la dernière version.', { config: current, updatedAt: curTs });
      }
      const cfg = sanitize(body.config);
      cfg.updatedAt = Math.max(Date.now(), curTs + 1);
      const history = await loadHistory(env);
      history.unshift({ at: cfg.updatedAt, summary: cleanStr(body.summary, 300, 'Modification'), cfg });
      await env.SHOP_KV.put('config', JSON.stringify(cfg));
      await env.SHOP_KV.put('history', JSON.stringify(history.slice(0, MAX_HISTORY)));
      return json({ ok: true, config: cfg, updatedAt: cfg.updatedAt });
    }

    if (path === '/api/admin/stats' && method === 'GET') {
      const stub = statsStub(env);
      if (!stub) return err(503, 'no_stats', 'Les statistiques ne sont pas encore activées : la liaison « STATS » (Durable Object) manque dans le projet Cloudflare.');
      const d = parseInt(url.searchParams.get('days'), 10);
      return json(await stub.summary(d === 7 || d === 30 || d === 90 ? d : 0));
    }

    if (path === '/api/admin/stats/reset' && method === 'POST') {
      const stub = statsStub(env);
      if (!stub) return err(503, 'no_stats', 'Les statistiques ne sont pas encore activées.');
      return json(await stub.reset());
    }

    if (path === '/api/admin/history' && method === 'GET') {
      const h = await loadHistory(env);
      return json({ history: h.map((e) => ({ at: e.at, summary: e.summary })) });
    }

    if (path === '/api/admin/restore' && method === 'POST') {
      const body = await readJson(request);
      const history = await loadHistory(env);
      const entry = history.filter((e) => e.at === Number(body.at))[0];
      if (!entry) return err(404, 'not_found', 'Cette version n’existe plus.');
      const current = await loadConfig(env);
      const cfg = sanitize(entry.cfg);
      cfg.updatedAt = Math.max(Date.now(), (current ? current.updatedAt : 0) + 1);
      history.unshift({ at: cfg.updatedAt, summary: cleanStr(body.summary, 300, 'Retour à une ancienne version'), cfg });
      await env.SHOP_KV.put('config', JSON.stringify(cfg));
      await env.SHOP_KV.put('history', JSON.stringify(history.slice(0, MAX_HISTORY)));
      return json({ ok: true, config: cfg, updatedAt: cfg.updatedAt });
    }

    if (path === '/api/admin/password' && method === 'POST') {
      const body = await readJson(request);
      const auth = await loadAuth(env);
      if (!(await passwordOk(env, auth, String(body.current == null ? '' : body.current).slice(0, 200)))) {
        return err(401, 'bad_password', 'Le mot de passe actuel est incorrect.');
      }
      const next = String(body.next == null ? '' : body.next);
      if (next.length < 10 || next.length > 100) return err(400, 'weak', 'Le nouveau mot de passe doit faire entre 10 et 100 caractères.');
      const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
      const rec = { salt, iter: PBKDF2_ITER, hash: await derive(next, salt, PBKDF2_ITER), sid: randomId(8), at: Date.now() };
      await env.SHOP_KV.put('auth', JSON.stringify(rec));
      return json({ ok: true }, 200, { 'set-cookie': sessionCookie(await makeToken(env, rec), SESSION_DAYS * 86400) });
    }
  }

  return err(404, 'not_found', 'Adresse inconnue.');
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (e) {
      const status = (e && e.status) || 500;
      return err(status, status === 500 ? 'server' : e.message, status === 413 ? 'Envoi trop volumineux.' : status === 400 ? 'Requête illisible.' : 'Erreur du serveur. Réessaie dans un instant.');
    }
  },
};
