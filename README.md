# plateforme-de-signalement-urbain-collaboratif

Carte collaborative et open source pour signaler les problèmes de l'**espace public** : passage piéton dangereux, trottoir étroit ou mal entretenu, chaussée dégradée, éclairage… Commune pilote : **Herrlisheim (67850)**.

## Fonctionnalités
- **Localisation obligatoire** : un **point**, une **ligne** (longueur en m) ou une **zone** (surface en m²), ou la latitude et la longitude saisies à la main. Un signalement hors de la commune est refusé (par la page et par le serveur).
- **Catégories** (Piétons, Vélo, Chaussée et circulation, Cadre de vie, Autre) et **gravité** sur 3 niveaux.
- **Photo** facultative, redimensionnée avant l'envoi.
- **Informations facultatives** : tranche d'âge, genre, commune de résidence. Aucun nom n'est demandé.
- Case à cocher confirmant que le problème est sur l'espace public.
- Liste filtrable, statistiques par catégorie, **statut** de traitement (nouveau, pris en charge, résolu, hors champ).
- **Export CSV** (séparateur `;`, UTF-8 avec BOM pour Excel, colonne `wkt` pour QGIS) et **GeoJSON**.

## Démarrer le serveur
Il faut **Node.js 22.13 ou plus récent**. Il n'y a aucune dépendance à installer : la base de données est SQLite, intégrée à Node.

```bash
npm start
```

Puis ouvrir http://localhost:8080. Les signalements et les photos sont enregistrés dans `data/` (ignoré par git).

### Avec Docker
```bash
docker build -t signalement-urbain .
docker run -d -p 8080:8080 -v signalements:/app/data -e ADMIN_TOKEN=changez-moi signalement-urbain
```

### Variables d'environnement
| Variable | Rôle | Défaut |
|---|---|---|
| `PORT` | port d'écoute | `8080` |
| `DATA_DIR` | dossier de la base et des photos | `./data` |
| `ADMIN_TOKEN` | jeton d'administration (statut, suppression) ; sans lui, l'administration est désactivée | — |
| `TRUST_PROXY` | `1` derrière un proxy inverse (Nginx, Caddy…) pour lire l'IP réelle et le HTTPS | — |
| `MAX_PAR_HEURE` | signalements maximum par adresse IP et par heure | `20` |

En production, placez le serveur derrière un proxy HTTPS (Caddy, Nginx) et sauvegardez régulièrement le dossier `data/`.

## API
| Méthode et chemin | Rôle |
|---|---|
| `GET /api/signalements` | liste de tous les signalements |
| `POST /api/signalements` | crée un signalement (JSON ; `geom` en GeoJSON, `photo` en data URL facultative) ; renvoie `id` et `jetonSuppression` |
| `DELETE /api/signalements/:id` | supprime ; en-tête `X-Jeton-Suppression` (l'auteur) ou `Authorization: Bearer <ADMIN_TOKEN>` |
| `PATCH /api/signalements/:id` | change le statut (admin) : `{"statut":"nouveau"\|"en_cours"\|"resolu"\|"rejete"}` |
| `GET /api/export.csv` | export CSV |
| `GET /api/export.geojson` | export GeoJSON |

Exemple : marquer un signalement comme résolu.
```bash
curl -X PATCH http://localhost:8080/api/signalements/ID -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"statut":"resolu"}'
```

L'auteur d'un signalement peut le supprimer depuis le même navigateur (le jeton est gardé dans le navigateur).

## Fichiers
- `public/index.html` — la page (HTML/JS, [Leaflet](https://leafletjs.com)).
- `public/categories.js` — liste des catégories, partagée par la page et le serveur : la modifier ici suffit.
- `public/fond-herrlisheim.json` — fond de carte vectoriel (routes, bâti, eau, limite communale) issu d'[Overture Maps](https://overturemaps.org) (données OpenStreetMap, ODbL). Le bouton « Fond OSM » affiche les tuiles OpenStreetMap.
- `server/server.js` — le serveur (API, photos, fichiers statiques). `npm test` lance ses tests.
- `outils/` — scripts Python pour régénérer le fond de carte (`pip install pyarrow shapely`) :
  `python outils/extraire_overture.py div|seg|water|bld` puis `python outils/construire_fond.py`
  (adapter l'emprise et le nom de commune pour une autre ville ; le serveur lit la limite communale dans ce fichier).

## Modes de fonctionnement de la page
1. **Serveur** (ce dépôt) : si `api/signalements` répond, les signalements sont partagés entre tous les visiteurs.
2. **Artefact claude.ai** : base partagée et photos fournies par la plateforme.
3. **Local** : sans serveur (fichier ouvert seul), les signalements restent dans le navigateur.

## Licence
Code sous licence MIT. Données du fond de carte : © contributeurs OpenStreetMap, ODbL, via Overture Maps.
