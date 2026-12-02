# Authentification Montana — prototype

**Non déployé et non prêt pour la production.** Ne lancez pas le déploiement Render avant les vérifications ci-dessous. Aucun accès réel à Turso, Render ou Windows n'a été testé. L'aperçu web est une démonstration non authentifiée et ne protège pas les projets.

## Fonctionnement prévu

- Un compte est associé à une seule installation : au premier login, une clé publique Ed25519 est associée atomiquement au compte après validation du mot de passe et d'un défi signé. Un autre appareil ne peut pas se connecter avec le seul mot de passe. L'IP n'est pas utilisée pour l'association.
- La clé privée de l'installation est stockée séparément de la session et chiffrée avec `safeStorage` Electron. Une déconnexion ne la supprime pas. Perte de clé ou réinstallation peut nécessiter une réinitialisation administrative.
- Les défis sont aléatoires, à durée limitée et à usage unique ; ils lient l'opération, le compte ou la session, et la clé. Les jetons de session sont enregistrés sous forme d'empreintes et expirent après 30 jours. Les mots de passe sont hachés avec scrypt.
- Une preuve signée valide permet de démarrer hors ligne jusqu'à 5 jours après la dernière vérification, sans dépasser 30 jours. Au démarrage et pendant l'utilisation, la vérification se fait en arrière-plan (au plus une tentative toutes les 15 minutes par processus). Une réponse explicite `SESSION_INVALID` entraîne l'effacement de la session et le verrouillage des fenêtres ; une erreur réseau ne provoque pas de révocation. Après expiration de la preuve, une vérification en ligne devient obligatoire. Le délai réseau prévu est de 90 secondes par requête pour permettre le réveil de Render.
- Une désactivation ou un changement d'appareil révoque les sessions sur le serveur. Un appareil hors ligne peut néanmoins utiliser sa dernière preuve jusqu'à son expiration. Les projets restent locaux. L'utilisateur contrôlant sa machine peut contourner le client ou tenter de copier la clé ; il ne s'agit pas d'une preuve matérielle inviolable ni de la garantie d'une seule personne par compte.

## Tests locaux

```sh
cd auth-service
npm ci
npm test
cd ..
node --test electron/test-auth.cjs
```

Les tests utilisent une base libSQL locale et un stockage simulé. Ils ne prouvent pas la sécurité en conditions réelles ni le comportement de `safeStorage` sur Windows.

## Configuration cible, à ne pas activer avant validation

Une base Turso neuve doit recevoir `schema.sql`. Le serveur utilise `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, et `AUTH_PRIVATE_KEY` (clé privée Ed25519 PEM). Garder le jeton et la clé privée secrets, hors du dépôt, du client, de l'image et des journaux. L'URL Turso est `libsql://...`. `PORT` est fourni par Render. Le Dockerfile écoute sur `0.0.0.0`. L'URL publique du service Render et la clé publique transmise par l'administrateur sont intégrées dans `electron/auth-config.default.json` ; aucune clé privée ni aucun jeton n'y figure. Une configuration `auth-config.json` dans userData, si elle existe, prend priorité et doit être valide. Le couple clé privée/publique doit correspondre : l'ancienne clé publique fournie avant la régénération ne doit pas être utilisée. Cette configuration n'a pas encore été vérifiée en bout en bout sur Windows.

Attention : ce schéma est conçu pour une **base neuve**. `CREATE TABLE IF NOT EXISTS` ne migre pas une ancienne table `users` comportant `bound_ip` ; sauvegarder et préparer une migration explicite avant toute utilisation avec des données existantes. Ne jamais exposer le jeton Turso ni la clé privée dans la conversation.

Pour un essai sur Render, `AUTH_PROXY_MODE=render` n'utilise aucune IP ni aucun en-tête proxy pour les décisions : les tentatives sont limitées par compte. Un garde-fou en mémoire limite aussi chaque minute les défis (120), connexions (60) et requêtes de session (240) par processus. Il peut temporairement bloquer tous les clients en cas de surcharge ou d'attaque, disparaît au redémarrage et n'est pas une protection distribuée. La limite par compte peut être utilisée pour bloquer un compte ciblé. Les quotas de base, une protection anti-abus robuste et les essais réels restent nécessaires avant production. Les modes `direct` et `cloud-run` ne doivent pas être utilisés sur Render.

## Administration sans shell Render

`admin.cjs` est un outil **séparé** à exécuter sur l'ordinateur sécurisé de l'administrateur avec Node.js et les dépendances installées, et les variables Turso disponibles dans son environnement :

```sh
node admin.cjs create IDENTIFIANT
node admin.cjs disable IDENTIFIANT
node admin.cjs enable IDENTIFIANT
node admin.cjs reset-device IDENTIFIANT
```

La création demande le mot de passe dans un terminal interactif sans affichage. La désactivation et la réinitialisation de l'appareil révoquent les sessions dans une transaction. La commande de réinitialisation autorise ensuite la prochaine installation qui se connectera avec les bons identifiants. Garder le jeton dans un gestionnaire de secrets et limiter l'accès à l'ordinateur administrateur ; ne pas le saisir en argument de commande. Cette procédure doit encore être vérifiée avec une base Turso réelle et accompagnée d'une procédure sécurisée de remise des identifiants.

## Avant tout déploiement

1. Revoir la sécurité : prévention de la saturation des défis, limitation des tentatives derrière Render, limites de requêtes et de stockage, identifiants administrateur, courses et reprises après panne. Revoir les conditions de concurrence et les journaux.
2. Tester le schéma et les commandes d'administration sur une base de test Turso distincte, puis le déploiement Render Free et son réveil. Render gratuit ne garantit pas la disponibilité permanente.
3. Tester Electron sur Windows réel avec plusieurs fenêtres, le stockage chiffré, la première connexion, le changement de réseau, le reset d'appareil, la révocation, le mode hors ligne, l'horloge et la récupération des projets.
4. Générer la paire de clés de signature du serveur dans un environnement sûr, configurer les secrets dans Render et la clé publique dans le client. Construire et tester un nouvel installateur : l'ancien ne contient pas ces changements.
5. Vérifier et intégrer les modifications avec la branche Git distante avant publication ; le serveur n'est actuellement pas déployé et aucune configuration distante n'a été faite.

## Vérification documentaire Render

Render indique que le service doit écouter sur `0.0.0.0` et sur la variable `PORT` (10000 par défaut), ce que fait ce serveur. Render termine HTTPS en amont et relaie vers le conteneur. Source : https://render.com/docs/web-services. Le service gratuit se met en veille et utilise un stockage local éphémère : https://render.com/docs/free. La base et les sessions doivent donc rester dans Turso, pas dans le disque du conteneur.

Les requêtes passent par des proxys. L'adresse de la socket ne correspond pas forcément au client, et les en-têtes transmis par les clients peuvent être falsifiés. La documentation Render mentionne `X-Forwarded-For`, mais son exemple utilisant la première adresse ne suffit pas à démontrer que l'en-tête est protégé contre l'usurpation dans cette configuration. Le mode `render` ne s'appuie pas sur l'IP et évite de limiter tous les comptes sur l'adresse du proxy ; il ne fournit toutefois pas de limitation par client individuel. Voir https://render.com/articles/how-render-handles-ddos-attacks et https://community.render.com/t/accessing-client-ips-in-a-node-express-app/36282.

Cette analyse est documentaire : elle ne vérifie pas les paramètres de votre service Render et ne constitue pas un test de connexion à Turso.
