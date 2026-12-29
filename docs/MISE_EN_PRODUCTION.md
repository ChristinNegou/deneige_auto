# Mise en production

Liste à suivre dans l'ordre. Deux outils font les vérifications automatiques :

- `cd backend && railway run npm run preflight:prod` : vérifie la configuration du serveur
  Railway, Stripe live, les webhooks et la base de données. C'est en lecture seule.
- `.\build_prod.ps1` : construit l'app Android de production. Il refuse de construire si
  une clé, la signature ou l'état du dépôt ne conviennent pas.

## 1. Code

- [ ] Tout est commité, puis fusionné dans `main`.
- [ ] `flutter test` et `cd backend && npm test` passent (le hook pre-push les lance).
- [ ] La version est augmentée dans `pubspec.yaml` (`1.0.0+2` → `1.0.0+3`…). Google Play
      refuse un numéro de build déjà envoyé.

## 2. Stripe en mode live

1. Activer le compte : informations de l'entreprise, compte bancaire, identité.
2. Dans *Paramètres → Profil de l'entreprise*, remplacer le nom public **« Github »** par
   **Déneige Auto**. Ce nom apparaît aux clients et aux déneigeurs pendant l'inscription
   Stripe Connect.
3. Activer Connect en mode live (comptes **Express**, Canada).
4. Créer **deux** webhooks vers `https://<domaine-railway>/api/webhooks/stripe` :

   | Webhook | « Écouter les événements de » | Événements | Variable Railway |
   |---|---|---|---|
   | Plateforme | Votre compte | `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `transfer.created` | `STRIPE_WEBHOOK_SECRET` |
   | Connect | Comptes connectés | `account.updated`, `account.external_account.created` | `STRIPE_WEBHOOK_SECRET_CONNECT` |

5. Mettre les clés live dans Railway : `STRIPE_SECRET_KEY=sk_live_…` et
   `STRIPE_PUBLISHABLE_KEY=pk_live_…`. Dans l'app, la même `pk_live_` va dans `env.prod`.

Les comptes Connect créés en test n'existent pas en live : chaque déneigeur refait son
inscription aux paiements.

## 3. Serveur Railway

- [ ] `NODE_ENV=production` et `APP_URL=https://…`.
- [ ] `MONGODB_URI` pointe vers une base de **production** (Atlas), séparée de la base de test.
- [ ] `JWT_SECRET` : 64 caractères aléatoires, différent de celui du développement
      (`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`).
- [ ] Cloudinary, `RESEND_API_KEY` (courriels), `FIREBASE_SERVICE_ACCOUNT` (push).
- [ ] Un compte admin : `railway run node scripts/create-admin.js`.
- [ ] **`railway run npm run preflight:prod` n'affiche aucun point bloquant.**

## 4. Base de données

- [ ] Sauvegardes automatiques actives. Sur Atlas, les sauvegardes continues existent à
      partir du niveau M10 ; sinon, prévoir un `mongodump` quotidien.
- [ ] Essayer une fois de restaurer une sauvegarde sur une base de test.

## 5. App Android

1. Copier `env.prod.example` vers `env.prod` et le remplir (jamais commité).
2. Vérifier que `android/key.properties` et le keystore sont présents. **Sauvegarder le
   keystore hors du PC** : sans lui, plus aucune mise à jour n'est possible sur Google Play.
3. Lancer `.\build_prod.ps1` pour obtenir `build\app\outputs\bundle\release\app-release.aab`.
4. Installer d'abord une version de test : `.\build_prod.ps1 -Target apk`, puis l'installer
   sur un téléphone et faire un vrai paiement de quelques dollars (paiement, travail,
   versement au déneigeur, remboursement).

## 6. App iOS (sur un Mac)

- [x] Textes d'autorisation (localisation, appareil photo, photos) dans `ios/Runner/Info.plist`.
- [ ] **`ios/Runner/GoogleService-Info.plist` manquant** : à télécharger depuis la console
      Firebase (projet `deneigeauto`, app iOS `com.deniegeauto.deneigeAuto`). Sans ce
      fichier, l'app plante au démarrage sur iOS.
- [ ] Clé APNs téléversée dans Firebase, et capacité *Push Notifications* activée dans Xcode.
- [ ] Build : `flutter build ipa --release --dart-define=ENV=production`, avec les mêmes
      `--dart-define` que dans `env.prod`.

## 7. Stores

- [ ] Fiche Google Play : description, captures d'écran, icône, adresse de support.
- [ ] Google Play, formulaire *Sécurité des données* : position, photos, pièce d'identité,
      paiements traités par Stripe.
- [ ] Liens vers les conditions d'utilisation et la politique de confidentialité, à
      publier en ligne.
- [ ] Compte de démonstration (client et déneigeur) pour les testeurs de Google et d'Apple.

## 8. Avant d'ouvrir au public

- [ ] Essai réel à Trois-Rivières avec quelques clients et déneigeurs de confiance.
- [ ] Relecture juridique : conditions, confidentialité (Loi 25), statut des déneigeurs,
      assurance, inscription aux taxes (TPS/TVQ).
- [ ] Surveillance : alertes Crashlytics par courriel et alerte Railway si le serveur tombe.
