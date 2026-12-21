# plateforme-de-signalement-urbain-collaboratif

Carte collaborative et open source pour signaler les problèmes de l'**espace public** (passage piéton dangereux, trottoir étroit ou mal entretenu, chaussée dégradée, éclairage…). Commune pilote : **Herrlisheim (67850)**.

## Fonctionnalités
- Signalement localisé obligatoire : **point**, **ligne** (longueur en m) ou **zone** (surface en m²), ou saisie manuelle latitude/longitude ; refusé hors de la commune.
- Classement par catégorie (Piétons, Vélo, Chaussée et circulation, Cadre de vie, Autre) et gravité.
- Photo facultative (redimensionnée avant envoi).
- Informations facultatives : tranche d'âge, genre, commune de résidence.
- Confirmation que le problème est sur l'espace public (pas de propriétés privées).
- Liste filtrable, statistiques par catégorie.
- Export **CSV** (séparateur `;`, UTF-8, colonne `wkt` pour QGIS) et **GeoJSON**.

## Fichiers
- `index.html` — l'application (HTML/JS, [Leaflet](https://leafletjs.com)).
- `fond-herrlisheim.json` — fond de carte vectoriel (routes, bâti, eau, limite communale) issu d'[Overture Maps](https://overturemaps.org) (données OpenStreetMap, ODbL).
- `outils/` — scripts Python pour régénérer le fond de carte (`pip install pyarrow shapely`) :
  `python outils/extraire_overture.py div|seg|water|bld` puis `python outils/construire_fond.py`
  (adapter l'emprise et le nom de commune pour une autre ville).

## Stockage des données
La page a été écrite pour fonctionner comme artefact claude.ai (base partagée et envoi de photos fournis par la plateforme). Hors de claude.ai, elle bascule en **mode local** : les signalements restent dans le navigateur (localStorage) et l'export utilise « Copier le CSV ». Une version autonome avec serveur de stockage partagé reste à faire.

Lancer en local : `python3 -m http.server` dans ce dossier, puis ouvrir http://localhost:8000.
