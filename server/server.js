#!/usr/bin/env node
/*
 * Serveur autonome de la plateforme de signalement urbain collaboratif.
 * Aucune dépendance : Node.js ≥ 22.13 (module intégré node:sqlite).
 *
 * Variables d'environnement :
 *   PORT          port d'écoute (8080)
 *   HOST          adresse d'écoute (0.0.0.0)
 *   DATA_DIR      dossier des données : base SQLite + photos (./data)
 *   ADMIN_TOKEN   jeton d'administration (changer le statut, supprimer n'importe quel signalement)
 *   TRUST_PROXY   "1" si le serveur est derrière un proxy inverse (lit X-Forwarded-For)
 *   MAX_PAR_HEURE nombre maximal de signalements par adresse IP et par heure (20)
 */
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.resolve(__dirname, "..");
const PUBLIC = path.join(ROOT, "public");
const PORT = +process.env.PORT || 8080;
const HOST = process.env.HOST || "0.0.0.0";
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, "data"));
const PHOTOS = path.join(DATA_DIR, "photos");
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";
const TRUST_PROXY = process.env.TRUST_PROXY === "1";
const MAX_PAR_HEURE = +process.env.MAX_PAR_HEURE || 20;
const MAX_BODY = 8 * 1024 * 1024;
const MAX_PHOTO = 5 * 1024 * 1024;

fs.mkdirSync(PHOTOS, { recursive: true });

/* ---------- référentiels ---------- */
const CATS = JSON.parse(
  fs.readFileSync(path.join(PUBLIC, "categories.js"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[\s\S]*?=/, "")
    .trim()
    .replace(/;$/, "")
);
const GROUPE = {};
for (const [g, l] of CATS) for (const c of l) GROUPE[c] = g;
const GRAVITES = ["faible", "moyenne", "forte"];
const AGES = ["", "moins de 15 ans", "15-24 ans", "25-39 ans", "40-54 ans", "55-69 ans", "70 ans et plus"];
const GENRES = ["", "Femme", "Homme", "Autre", "Ne souhaite pas répondre"];
const STATUTS = ["nouveau", "en_cours", "resolu", "rejete"];

/* Limite de la commune, lue dans le fond de carte */
const fond = JSON.parse(fs.readFileSync(path.join(PUBLIC, "fond-herrlisheim.json"), "utf8"));
const communeFeat = fond.features.find((f) => f.properties.k === "commune");
const COMMUNE = { nom: communeFeat?.properties.n || "Herrlisheim", code_postal: "67850" };
const polys = !communeFeat ? [] : communeFeat.geometry.type === "Polygon" ? [communeFeat.geometry.coordinates] : communeFeat.geometry.coordinates;
function dansCommune([lng, lat]) {
  if (!polys.length) return true;
  return polys.some((p) => {
    let ins = false;
    const r = p[0];
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) ins = !ins;
    }
    return ins;
  });
}

/* ---------- géométrie ---------- */
const R = 6371008.8, rad = (d) => (d * Math.PI) / 180;
function dist(a, b) {
  const dl = rad(b[1] - a[1]), dg = rad(b[0] - a[0]);
  const h = Math.sin(dl / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dg / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const longueur = (c) => c.slice(1).reduce((s, p, i) => s + dist(c[i], p), 0);
function surface(c) {
  const lat0 = rad(c.reduce((s, q) => s + q[1], 0) / c.length);
  const xy = c.map((q) => [rad(q[0]) * R * Math.cos(lat0), rad(q[1]) * R]);
  let s = 0;
  for (let i = 0; i < xy.length - 1; i++) s += xy[i][0] * xy[i + 1][1] - xy[i + 1][0] * xy[i][1];
  return Math.abs(s / 2);
}
const estPos = (p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n)) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
const arrondi = (p) => [+p[0].toFixed(6), +p[1].toFixed(6)];
function validerGeom(g) {
  if (!g || typeof g !== "object") throw new Erreur(400, "Géométrie manquante : la localisation est obligatoire.");
  let sommets, geom;
  if (g.type === "Point" && estPos(g.coordinates)) {
    geom = { type: "Point", coordinates: arrondi(g.coordinates) };
    sommets = [geom.coordinates];
  } else if (g.type === "LineString" && Array.isArray(g.coordinates) && g.coordinates.length >= 2 && g.coordinates.length <= 500 && g.coordinates.every(estPos)) {
    geom = { type: "LineString", coordinates: g.coordinates.map(arrondi) };
    sommets = geom.coordinates;
  } else if (g.type === "Polygon" && Array.isArray(g.coordinates) && g.coordinates.length === 1) {
    const r = g.coordinates[0];
    if (!Array.isArray(r) || r.length < 4 || r.length > 501 || !r.every(estPos)) throw new Erreur(400, "Zone invalide : au moins 3 sommets.");
    const ring = r.map(arrondi);
    if (ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) ring.push(ring[0]);
    geom = { type: "Polygon", coordinates: [ring] };
    sommets = ring;
  } else throw new Erreur(400, "Géométrie invalide : Point, LineString ou Polygon attendu.");
  if (!sommets.every(dansCommune)) throw new Erreur(400, `La localisation doit se trouver dans la commune de ${COMMUNE.nom}.`);
  return geom;
}

/* ---------- base de données ---------- */
const db = new DatabaseSync(path.join(DATA_DIR, "signalements.sqlite"));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS signalements(
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  groupe TEXT, categorie TEXT NOT NULL, gravite TEXT, description TEXT,
  type_geom TEXT NOT NULL, geom TEXT NOT NULL, longueur_m INTEGER, surface_m2 INTEGER,
  age TEXT, genre TEXT, commune_residence TEXT,
  commune TEXT, code_postal TEXT, statut TEXT NOT NULL DEFAULT 'nouveau',
  photo TEXT, jeton_hash TEXT NOT NULL, cree_le TEXT NOT NULL
);`);
const COLS_PUB = "id,date,groupe,categorie,gravite,description,type_geom,geom,longueur_m,surface_m2,age,genre,commune_residence,commune,code_postal,statut,photo";
const qListe = db.prepare(`SELECT ${COLS_PUB} FROM signalements ORDER BY cree_le DESC`);
const qUn = db.prepare(`SELECT ${COLS_PUB},jeton_hash FROM signalements WHERE id=?`);
const qAjout = db.prepare(`INSERT INTO signalements(id,date,groupe,categorie,gravite,description,type_geom,geom,longueur_m,surface_m2,age,genre,commune_residence,commune,code_postal,statut,photo,jeton_hash,cree_le)
  VALUES(:id,:date,:groupe,:categorie,:gravite,:description,:type_geom,:geom,:longueur_m,:surface_m2,:age,:genre,:commune_residence,:commune,:code_postal,'nouveau',:photo,:jeton_hash,:cree_le)`);
const qSuppr = db.prepare("DELETE FROM signalements WHERE id=?");
const qStatut = db.prepare("UPDATE signalements SET statut=? WHERE id=?");

/* ---------- utilitaires HTTP ---------- */
class Erreur extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const SEC = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: https://tile.openstreetmap.org; connect-src 'self'; frame-ancestors 'self'",
};
function envoyer(res, code, corps, type = "application/json; charset=utf-8", extra = {}) {
  const buf = Buffer.isBuffer(corps) ? corps : Buffer.from(typeof corps === "string" ? corps : JSON.stringify(corps));
  res.writeHead(code, { ...SEC, "Content-Type": type, "Content-Length": buf.length, ...extra });
  res.end(buf);
}
function lireCorps(req) {
  return new Promise((ok, ko) => {
    let n = 0; const parts = [];
    req.on("data", (c) => { n += c.length; if (n > MAX_BODY) { ko(new Erreur(413, "Requête trop volumineuse.")); req.destroy(); } else parts.push(c); });
    req.on("end", () => { try { ok(JSON.parse(Buffer.concat(parts).toString("utf8") || "{}")); } catch { ko(new Erreur(400, "JSON invalide.")); } });
    req.on("error", ko);
  });
}
const ip = (req) => (TRUST_PROXY && req.headers["x-forwarded-for"]?.split(",")[0].trim()) || req.socket.remoteAddress || "?";
const compteurs = new Map();
function limiter(req) {
  const k = ip(req), now = Date.now();
  const l = (compteurs.get(k) || []).filter((t) => now - t < 3600e3);
  if (l.length >= MAX_PAR_HEURE) throw new Erreur(429, "Trop de signalements envoyés depuis cette adresse. Réessayez plus tard.");
  l.push(now); compteurs.set(k, l);
}
setInterval(() => { const now = Date.now(); for (const [k, l] of compteurs) if (!l.some((t) => now - t < 3600e3)) compteurs.delete(k); }, 600e3).unref();
const hash = (t) => crypto.createHash("sha256").update(t).digest("hex");
const egal = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const estAdmin = (req) => !!ADMIN_TOKEN && egal(hash(req.headers.authorization || ""), hash("Bearer " + ADMIN_TOKEN));
const texte = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max) : "");
const choix = (v, liste, def) => (liste.includes(v) ? v : def);

function enregistrerPhoto(dataUrl, id) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || "");
  if (!m) throw new Erreur(400, "Photo invalide : JPEG, PNG ou WebP attendu.");
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > MAX_PHOTO) throw new Erreur(413, "Photo trop lourde (5 Mo maximum).");
  const sig = buf.subarray(0, 12);
  const ext = sig[0] === 0xff && sig[1] === 0xd8 ? "jpg" : sig.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? "png" : sig.subarray(8, 12).toString() === "WEBP" ? "webp" : null;
  if (!ext) throw new Erreur(400, "Le fichier envoyé n'est pas une image.");
  const nom = `${id}.${ext}`;
  fs.writeFileSync(path.join(PHOTOS, nom), buf);
  return nom;
}

/* ---------- export ---------- */
function centroide(g) {
  const c = g.type === "Point" ? [g.coordinates] : g.type === "LineString" ? g.coordinates : g.coordinates[0].slice(0, -1);
  return [c.reduce((s, p) => s + p[1], 0) / c.length, c.reduce((s, p) => s + p[0], 0) / c.length];
}
function wkt(g) {
  const s = (c) => c.map((p) => p[0] + " " + p[1]).join(", ");
  return g.type === "Point" ? `POINT (${g.coordinates[0]} ${g.coordinates[1]})` : g.type === "LineString" ? `LINESTRING (${s(g.coordinates)})` : `POLYGON ((${s(g.coordinates[0])}))`;
}
const COLS = ["id", "date", "commune", "code_postal", "groupe", "categorie", "gravite", "description", "type_geom", "latitude", "longitude", "longueur_m", "surface_m2", "wkt", "age", "genre", "commune_residence", "statut", "photo_url"];
function lignesExport(base) {
  return qListe.all().reverse().map((r) => {
    const g = JSON.parse(r.geom), [la, ln] = centroide(g);
    return { ...r, g, latitude: la.toFixed(6), longitude: ln.toFixed(6), wkt: wkt(g), photo_url: r.photo ? `${base}/photos/${r.photo}` : "" };
  });
}
function csv(base) {
  const q = (v) => { v = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(v) && isNaN(+v)) v = "'" + v; return /[";\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  return "\ufeff" + [COLS.join(";"), ...lignesExport(base).map((r) => COLS.map((c) => q(r[c])).join(";"))].join("\r\n");
}
function geojson(base) {
  return JSON.stringify({ type: "FeatureCollection", features: lignesExport(base).map((r) => { const p = {}; for (const c of COLS) if (c !== "wkt") p[c] = r[c]; return { type: "Feature", properties: p, geometry: r.g }; }) });
}
const baseUrl = (req) => {
  const proto = TRUST_PROXY && req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  return `${proto}://${req.headers.host || "localhost"}`;
};

/* ---------- fichiers statiques ---------- */
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
function statique(res, dossier, rel, cache) {
  const p = path.normalize(path.join(dossier, rel));
  if (!p.startsWith(dossier + path.sep)) throw new Erreur(404, "Introuvable.");
  let st; try { st = fs.statSync(p); } catch { throw new Erreur(404, "Introuvable."); }
  if (!st.isFile()) throw new Erreur(404, "Introuvable.");
  envoyer(res, 200, fs.readFileSync(p), MIME[path.extname(p)] || "application/octet-stream", { "Cache-Control": cache });
}

/* ---------- routes ---------- */
async function router(req, res) {
  const url = new URL(req.url, "http://x");
  const p = decodeURIComponent(url.pathname);
  const m = req.method;

  if (p === "/api/signalements" && m === "GET") return envoyer(res, 200, { commune: COMMUNE, signalements: qListe.all() }, undefined, { "Cache-Control": "no-store" });

  if (p === "/api/signalements" && m === "POST") {
    limiter(req);
    const b = await lireCorps(req);
    const categorie = texte(b.categorie, 120);
    if (!GROUPE[categorie]) throw new Erreur(400, "Catégorie inconnue.");
    const geom = validerGeom(b.geom);
    const id = crypto.randomUUID();
    const jeton = crypto.randomBytes(24).toString("base64url");
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const row = {
      id,
      date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`,
      groupe: GROUPE[categorie], categorie,
      gravite: choix(b.gravite, GRAVITES, "moyenne"),
      description: texte(b.description, 1500),
      type_geom: { Point: "point", LineString: "line", Polygon: "polygon" }[geom.type],
      geom: JSON.stringify(geom),
      longueur_m: geom.type === "LineString" ? Math.round(longueur(geom.coordinates)) : null,
      surface_m2: geom.type === "Polygon" ? Math.round(surface(geom.coordinates[0])) : null,
      age: choix(b.age, AGES, ""), genre: choix(b.genre, GENRES, ""),
      commune_residence: texte(b.commune_residence, 80),
      commune: COMMUNE.nom, code_postal: COMMUNE.code_postal,
      photo: null, jeton_hash: hash(jeton), cree_le: now.toISOString(),
    };
    if (b.photo) row.photo = enregistrerPhoto(b.photo, id);
    try { qAjout.run(row); } catch (e) { if (row.photo) fs.rmSync(path.join(PHOTOS, row.photo), { force: true }); throw e; }
    return envoyer(res, 201, { id, jetonSuppression: jeton });
  }

  let r = /^\/api\/signalements\/([0-9a-f-]{36})$/.exec(p);
  if (r && m === "DELETE") {
    const row = qUn.get(r[1]);
    if (!row) throw new Erreur(404, "Signalement introuvable.");
    const jeton = String(req.headers["x-jeton-suppression"] || "");
    if (!estAdmin(req) && !(jeton && egal(hash(jeton), row.jeton_hash))) throw new Erreur(403, "Seul l'auteur (depuis le même navigateur) ou un administrateur peut supprimer ce signalement.");
    qSuppr.run(r[1]);
    if (row.photo) fs.rmSync(path.join(PHOTOS, row.photo), { force: true });
    return envoyer(res, 200, { ok: true });
  }
  if (r && m === "PATCH") {
    if (!estAdmin(req)) throw new Erreur(403, "Réservé aux administrateurs.");
    const b = await lireCorps(req);
    if (!STATUTS.includes(b.statut)) throw new Erreur(400, "Statut attendu : " + STATUTS.join(", "));
    if (!qStatut.run(b.statut, r[1]).changes) throw new Erreur(404, "Signalement introuvable.");
    return envoyer(res, 200, { ok: true });
  }

  if (p === "/api/export.csv" && m === "GET") return envoyer(res, 200, csv(baseUrl(req)), "text/csv; charset=utf-8", { "Content-Disposition": 'attachment; filename="signalements.csv"', "Cache-Control": "no-store" });
  if (p === "/api/export.geojson" && m === "GET") return envoyer(res, 200, geojson(baseUrl(req)), "application/geo+json; charset=utf-8", { "Content-Disposition": 'attachment; filename="signalements.geojson"', "Cache-Control": "no-store" });

  r = /^\/photos\/([0-9a-f-]{36}\.(jpg|png|webp))$/.exec(p);
  if (r && m === "GET") return statique(res, PHOTOS, r[1], "public, max-age=86400");

  if (m === "GET" || m === "HEAD") return statique(res, PUBLIC, p === "/" ? "index.html" : p.slice(1), p.endsWith(".json") ? "public, max-age=3600" : "no-cache");
  throw new Erreur(405, "Méthode non autorisée.");
}

const server = http.createServer((req, res) => {
  router(req, res).catch((e) => {
    const code = e instanceof Erreur ? e.code : 500;
    if (code === 500) console.error(e);
    if (!res.headersSent) envoyer(res, code, { erreur: code === 500 ? "Erreur interne." : e.message });
  });
});
if (require.main === module) {
  server.listen(PORT, HOST, () => console.log(`Signalements ${COMMUNE.nom} : http://localhost:${PORT}  (données : ${DATA_DIR})${ADMIN_TOKEN ? "" : "  — ADMIN_TOKEN non défini : administration désactivée"}`));
}
module.exports = { server };
