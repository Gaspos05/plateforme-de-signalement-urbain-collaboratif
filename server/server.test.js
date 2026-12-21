"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "signalements-"));
process.env.ADMIN_TOKEN = "jeton-admin-de-test";
process.env.MAX_PAR_HEURE = "5";
const { server } = require("./server.js");

let base;
test.before(() => new Promise((ok) => server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; ok(); })));
test.after(() => { server.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

const post = (b) => fetch(base + "/api/signalements", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
const PT = { type: "Point", coordinates: [7.9086, 48.7337] }; // centre de Herrlisheim
// plus petit JPEG valide (1×1)
const JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

test("sert la page et le fond de carte", async () => {
  const r = await fetch(base + "/");
  assert.equal(r.status, 200);
  assert.match(await r.text(), /signalements espace public/);
  assert.equal((await fetch(base + "/fond-herrlisheim.json")).status, 200);
  assert.equal((await fetch(base + "/../server/server.js")).status, 404);
});

test("refuse un signalement sans localisation, hors commune ou de catégorie inconnue", async () => {
  assert.equal((await post({ categorie: "Trottoir trop étroit" })).status, 400);
  assert.equal((await post({ categorie: "Trottoir trop étroit", geom: { type: "Point", coordinates: [7.75, 48.58] } })).status, 400);
  assert.equal((await post({ categorie: "Inventée", geom: PT })).status, 400);
});

test("cycle complet : création, lecture, export, statut, suppression", async () => {
  const r = await post({ categorie: "Passage piéton dangereux", gravite: "forte", description: "=CMD()", geom: PT, age: "25-39 ans", genre: "Femme", commune_residence: "Herrlisheim", photo: JPEG });
  assert.equal(r.status, 201);
  const { id, jetonSuppression } = await r.json();

  const line = await post({ categorie: "Trottoir trop étroit", geom: { type: "LineString", coordinates: [[7.9080, 48.7330], [7.9090, 48.7330]] } });
  const idLine = (await line.json()).id;

  const liste = (await (await fetch(base + "/api/signalements")).json()).signalements;
  const s = liste.find((x) => x.id === id);
  assert.equal(s.groupe, "Piétons");
  assert.equal(s.jeton_hash, undefined, "le jeton ne doit pas être exposé");
  assert.ok(s.photo);
  assert.equal((await fetch(base + "/photos/" + s.photo)).status, 200);
  const l = liste.find((x) => x.id === idLine);
  assert.ok(l.longueur_m > 65 && l.longueur_m < 80, "longueur ≈ 73 m");

  const brut = Buffer.from(await (await fetch(base + "/api/export.csv")).arrayBuffer());
  assert.deepEqual([...brut.subarray(0, 3)], [0xef, 0xbb, 0xbf], "BOM UTF-8 pour Excel");
  const csv = brut.toString("utf8");
  assert.match(csv, /^\ufeffid;date;commune/);
  assert.match(csv, /POINT \(7\.9086 48\.7337\)/);
  assert.match(csv, /'=CMD\(\)/, "protection contre l'injection de formules");
  const gj = await (await fetch(base + "/api/export.geojson")).json();
  assert.equal(gj.features.length, 2);

  const patch = (h) => fetch(`${base}/api/signalements/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json", ...h }, body: JSON.stringify({ statut: "resolu" }) });
  assert.equal((await patch({})).status, 403);
  assert.equal((await patch({ Authorization: "Bearer jeton-admin-de-test" })).status, 200);

  const del = (h, i = id) => fetch(`${base}/api/signalements/${i}`, { method: "DELETE", headers: h });
  assert.equal((await del({ "X-Jeton-Suppression": "mauvais" })).status, 403);
  assert.equal((await del({ "X-Jeton-Suppression": jetonSuppression })).status, 200);
  assert.equal((await fetch(base + "/photos/" + s.photo)).status, 404);
  assert.equal((await del({ Authorization: "Bearer jeton-admin-de-test" }, idLine)).status, 200);
});

test("limite le nombre d'envois par adresse", async () => {
  let dernier;
  for (let i = 0; i < 6; i++) dernier = await post({ categorie: "Autre problème", geom: PT });
  assert.equal(dernier.status, 429);
});
