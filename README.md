# Déclic – suivi de formation Créativité et résolution de problèmes

Petit outil web (GitHub Pages) pour suivre mon parcours de 30 semaines : liens des formations, jalons, sessions d'étude, avancement et certificats.

## Comment ça marche

- Le site est un simple site statique (HTML, CSS, JavaScript), sans serveur.
- Le contenu du parcours (étapes, liens, heures, jalons) est dans `data/parcours.json`. Modifie ce fichier pour changer un lien ou ajouter une étape.
- Ma progression est enregistrée dans `data/progress.json`, dans ce dépôt. Chaque modification fait un commit via l'API GitHub : la même progression s'affiche sur PC et sur mobile.
- Pour écrire, chaque appareil a besoin d'un **jeton GitHub fine-grained** limité à ce dépôt, avec la permission *Contents : Read and write*. Le jeton reste dans le navigateur (localStorage) et n'est envoyé qu'à api.github.com.
- Sans jeton, le site s'affiche en lecture seule. Hors ligne, les modifications sont gardées sur l'appareil et envoyées au retour du réseau.
- Si deux appareils modifient en même temps, les changements sont fusionnés (la modification la plus récente gagne étape par étape, les sessions sont additionnées).

## Mise en route

1. Settings → Pages → Source : *Deploy from a branch*, branche `main`, dossier `/ (root)`.
2. Ouvre le site, clique sur « Connecter GitHub » et suis les étapes pour créer le jeton.
3. Sur téléphone : ouvre le site puis « Ajouter à l'écran d'accueil » pour l'avoir comme une appli.
