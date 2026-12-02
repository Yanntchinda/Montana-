# Projet : authentification liée à une installation

Statut : travail en cours, non déployé. Une première version de la clé d’installation et des défis est implémentée et testée localement. La vérification en arrière-plan, l’administration compatible Render Free, la revue de sécurité et les tests réels restent à faire. Ne pas déployer en production.

## Objectif

Un compte actif est associé à une seule clé d'installation à la fois, et non à une adresse IP. Un changement de réseau ne doit pas bloquer le compte. La première connexion réussie associe atomiquement la clé publique au compte ; les connexions suivantes avec une autre clé sont refusées même si le mot de passe est correct. L'administrateur peut réinitialiser l'association, ce qui révoque aussi les sessions serveur. Les données de projets locaux ne sont pas supprimées.

## Proposition de conception à mettre en œuvre

- Générer une paire de clés Ed25519 par installation dans le processus principal Electron. Stocker la clé privée à part de la session, chiffrée par safeStorage, afin qu'une déconnexion ne change pas l'identité de l'installation. Ne jamais envoyer la clé privée au serveur. Une réinstallation ou perte de cette clé peut nécessiter une réinitialisation administrative.
- Utiliser un défi serveur aléatoire, à courte durée de vie et à usage unique, signé par la clé privée de l'installation. Lier la signature à l'opération, au compte ou à la session et au défi pour empêcher les rejeux et substitutions. Vérifier la signature au premier rattachement et aux vérifications ultérieures. Utiliser TLS et rejeter les requêtes malformées.
- Associer la clé publique au compte par une opération atomique pour éviter que deux premières connexions concurrentes enregistrent deux appareils. Lier chaque session à cette clé et vérifier que l'association est toujours active.
- Mettre à jour les commandes d'administration : réinitialiser l'appareil, révoquer ses sessions et enregistrer les événements utiles sans secrets. Prévoir une procédure d'administration sécurisée compatible avec Render Free, qui ne fournit pas de shell ni de jobs ponctuels.
- Conserver la preuve signée hors ligne, limitée à 5 jours, et l'expiration de session à 30 jours. Au démarrage, une preuve valide permet l'ouverture immédiate. Le renouvellement en arrière-plan doit être non bloquant ; une réponse définitive de révocation doit être distinguée d'une panne réseau ou d'un réveil lent. Le comportement exact de blocage immédiat en cas de révocation reste à confirmer avec l'utilisateur. Une preuve hors ligne existante ne peut pas être révoquée à distance tant que l'appareil reste hors ligne.
- Adapter les délais réseau au réveil de Render sans bloquer l'interface. Traiter les courses entre déconnexion, vérification en arrière-plan et fenêtres multiples.
- L'IP ne sera plus une condition d'accès. Les limites anti-abus peuvent toutefois utiliser l'IP uniquement après validation du comportement du proxy Render ; ne pas faire confiance à des en-têtes fournis par les clients sans configuration et test du proxy.

## Vérifications nécessaires avant utilisation réelle

Tests unitaires et d'intégration : première association et courses concurrentes, mauvais mot de passe, signature invalide, défi expiré ou rejoué, deuxième installation refusée, changement de réseau autorisé, reset et révocation, déconnexion puis reconnexion, indisponibilité et réveil lent, limites de temps et plusieurs fenêtres. Vérifier la migration du schéma et l'absence de secrets dans le dépôt et les journaux. Tester avec Turso et Render réels ainsi que sur Electron Windows. Faire une revue de sécurité avant production.

Les garanties locales restent limitées : une personne contrôlant sa machine peut modifier le client ou tenter de copier sa clé. Il ne s'agit pas d'une preuve matérielle inviolable ni d'une garantie d'une personne par compte.
