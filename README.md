# Deneige-Auto

Application communautaire de deneigement pour immeubles a logements. Met en relation les residents qui ont besoin de faire deneiger leur vehicule avec des deneigeurs disponibles dans leur secteur.

## Stack technique

| Couche | Technologies |
|--------|-------------|
| Mobile | Flutter 3.x, Dart, BLoC (flutter_bloc) |
| Backend | Node.js 18+, Express, MongoDB (Mongoose) |
| Temps reel | Socket.IO |
| Paiement | Stripe Connect |
| IA | Claude (Anthropic) — matching, analyse photo, prediction demande |
| Notifications | Firebase Cloud Messaging (FCM) |
| SMS | Twilio |
| Stockage | Cloudinary (images), Hive (cache local) |
| Emails | Resend |
| Admin web | React, Vite, Tailwind, React Query (servi sous `/admin`) |
| Localisation | Google Maps, Geolocator |
| Langues | Francais (principal), Anglais |

## Demarrage rapide

### Prerequis

- Flutter SDK >= 3.0.0
- Node.js >= 18.0.0
- MongoDB (local ou Atlas)
- Comptes : Stripe, Firebase, Twilio, Cloudinary, OpenWeatherMap

### Backend

```bash
cd backend
cp .env.example .env        # Configurer les variables d'environnement
npm install
npm run dev                  # Demarre sur le port 3000
```

### Application Flutter

```bash
flutter pub get
flutter run
```

Sur un telephone physique, passez l'adresse IP locale du PC (PC et telephone sur le meme Wi-Fi) :

```bash
flutter run --dart-define=API_URL=http://<IP_DU_PC>:3000/api
```

Avec les cles API : copiez `env.local.example` vers `env.local`, remplissez-le, puis lancez `.\run_dev.ps1` (Windows).
Pour l'emulateur Android, le backend est accessible a `http://10.0.2.2:3000/api`.

### Site admin

```bash
cd backend/admin-web
npm install
npm run dev                  # Vite, en developpement
```

En production, il est construit par `npm run build:admin` (dans `backend/`) et servi par le serveur sous `/admin`.

## Architecture

### Flutter — Clean Architecture + BLoC

```
lib/
├── core/
│   ├── config/          # Configuration (URLs API, cles, tarifs, taxes)
│   ├── di/              # Injection de dependances (GetIt)
│   ├── network/         # Client HTTP Dio + intercepteurs JWT
│   ├── routing/         # Navigation centralisee (routes nommees)
│   ├── services/        # Services transversaux (GPS, analytics, push, socket)
│   ├── cache/           # Cache offline Hive + file de synchronisation
│   ├── errors/          # Exceptions et Failures (pattern Either)
│   └── theme/           # Theme clair "Hivernal" (palette claire et sombre)
│
├── features/            # 22 modules metier
│   ├── auth/            # Authentification (login, register, JWT, reset password)
│   ├── reservation/     # Creation, modification et suivi de reservations (wizard 5 etapes)
│   ├── payment/         # Paiements Stripe, historique, remboursements
│   ├── snow_worker/     # Tableau de bord deneigeur (jobs, stats, disponibilite)
│   ├── notifications/   # Centre de notifications push
│   ├── ai_chat/         # Chat avec assistant IA (Claude)
│   ├── ai_features/     # Predictions meteo, suggestions IA
│   ├── disputes/        # Litiges client-deneigeur
│   ├── verification/    # Verification d'identite (piece + selfie)
│   ├── home/            # Accueil (meteo, reservations a venir)
│   ├── vehicule/        # Gestion des vehicules
│   ├── subscription/    # Ecran d'abonnements (pas encore relie au backend)
│   ├── profile/         # Profil utilisateur et parametres
│   ├── support/         # Demandes de support client
│   ├── chat/            # Messagerie en temps reel
│   ├── weather/         # Meteo (OpenWeatherMap)
│   └── ...              # settings, legal, activities, widgets, jobslist, client
│                        # (l'administration est dans le site admin web)
│
├── l10n/                # Fichiers de traduction ARB (fr, en)
└── main.dart            # Point d'entree
```

Chaque feature suit le pattern Clean Architecture :
```
feature/
├── data/
│   ├── datasources/     # Appels API (Dio)
│   ├── models/          # Modeles avec serialisation JSON
│   └── repositories/    # Implementation (Either<Failure, T>)
├── domain/
│   ├── entities/        # Entites metier (classes Dart pures)
│   ├── repositories/    # Contrats / interfaces
│   └── usecases/        # Cas d'utilisation
└── presentation/
    ├── bloc/            # Gestion d'etat (Events → BLoC → States)
    ├── pages/           # Pages plein ecran
    └── widgets/         # Composants UI reutilisables
```

### Backend Node.js

```
backend/
├── config/              # Database, constantes, enums, prompts IA, email
├── middleware/           # Auth JWT, validation, rate limiting
├── models/              # Schemas Mongoose (User, Reservation, Vehicle, etc.)
├── routes/              # 16 fichiers de routes Express
├── controllers/         # Litiges, notifications, paiements, Stripe Connect
│   ├── auth.js          # Inscription, connexion, profil
│   ├── reservations.js  # CRUD reservations, assignation, completion
│   ├── workers.js       # Jobs, disponibilite, stats deneigeur
│   ├── payments.js      # Stripe, remboursements, versements
│   ├── stripeConnect.js # Comptes Connect, comptes bancaires
│   ├── disputes.js      # Litiges et resolution
│   ├── admin.js         # Administration (users, stats, verifications)
│   ├── notifications.js # Tokens FCM, envoi, gestion
│   ├── aiChat.js        # Conversations IA
│   ├── aiFeatures.js    # Predictions, suggestions
│   ├── webhooks.js      # Webhooks Stripe
│   └── ...              # vehicles, support, messages, phone, parking-spots (ancien catalogue, non utilise)
├── services/            # 21 services (une regle metier par service)
│   ├── smartMatchingService.js       # Matching deneigeur-reservation (score)
│   ├── demandPredictionService.js    # Prediction de demande par zone
│   ├── disputeAnalysisService.js     # Analyse IA des litiges
│   ├── smartNotificationService.js   # Notifications contextuelles (ETA, meteo)
│   ├── photoAnalysisService.js       # Analyse IA des photos avant/apres
│   ├── identityVerificationService.js # Verification pieces d'identite
│   ├── firebaseService.js            # Push notifications FCM
│   ├── claudeService.js              # Integration Claude (Anthropic)
│   ├── twilioService.js              # SMS via Twilio
│   ├── dispatchService.js            # Notification des deneigeurs proches, relance
│   ├── payoutService.js              # Versements aux deneigeurs (part, pourboires, reprises)
│   ├── jobReleaseService.js          # Travail libere : reouvert ou rembourse
│   ├── workerReliabilityService.js   # Points de fiabilite sur 30 jours, suspensions datees
│   ├── expiredJobsService.js         # Reservations non faites avant l'heure limite
│   ├── orphanPaymentService.js       # Remboursement des paiements sans reservation
│   ├── pricingService.js             # Prix plancher verifie par le serveur
│   └── ...                           # cleanup, alertes admin, stats, logger
├── admin-web/           # Site d'administration (React + Vite)
├── tests/               # Tests Jest (29 fichiers)
└── server.js            # Point d'entree (Express, Socket.IO, cron)

Taches planifiees (`server.js`, fuseau America/Montreal) :
- toutes les 5 min : reservations expirees ;
- toutes les 10 min : remboursement des paiements sans reservation ;
- toutes les 30 min : litiges sans reponse dans le delai (alerte aux admins) ;
- tous les jours a 3 h : nettoyage de la base.
```

## Roles utilisateurs

| Role | Description |
|------|-------------|
| **Client** | Reserve un deneigement, paie via Stripe, note le deneigeur |
| **Deneigeur** | Consulte les jobs disponibles, accepte, execute, recoit le paiement |
| **Admin** | Via le site admin : utilisateurs, deneigeurs, reservations, verifications d'identite, litiges, finances, support, statistiques |

## Flux de reservation

1. Le client choisit son vehicule et saisit sa place (numero ou description)
2. Il indique l'adresse, puis la date et l'heure de depart (au plus tard dans 31 jours)
3. Il choisit les options de service
4. Il revise le recapitulatif (prix + taxes de sa province), paie par carte et confirme
5. Les deneigeurs proches sont notifies ; le premier qui accepte prend le travail
6. Le deneigeur passe en route, commence, prend les photos avant/apres et termine ; le travail doit etre fini 30 min avant l'heure de depart
7. Sa part (75 % du prix du service) lui est versee via Stripe Connect ; le client peut noter et laisser un pourboire

Statuts : `pending -> assigned -> enRoute -> inProgress -> completed`, ou `cancelled`.
Si le deneigeur se desiste, la reservation est reouverte s'il reste du temps, sinon le client est rembourse.

## Tarification

- Prix de base : 15,00 $ CAD
- Par cm de neige : 0,50 $ / cm
- Options : grattage vitres (5 $), deglacage portes (3 $), degagement roues (4 $), toit (8 $), sel (5 $), phares (3 $), perimetre (12 $), echappement (2 $)
- Facteur vehicule (VUS x1,2, camion x1,3, fourgonnette x1,25) et facteur stationnement (couvert, souterrain)
- Frais de service : 1,50 $ ; frais d'assurance : 0,75 $
- Taxes selon la province (Quebec : TPS 5 % + TVQ 9,975 %)
- Partage : 75 % du prix du service (hors taxes et frais) au deneigeur, 25 % a la plateforme ; pourboire 100 % au deneigeur
- Abonnements (39 $ / 129 $ / 399 $) : ecran present, pas encore relie au backend

Les tarifs sont definis dans `lib/core/config/app_config.dart` et `backend/config/constants.js` (`PRICING`) : ils doivent rester identiques, le serveur refuse un prix sous le plancher.

## Variables d'environnement

Copier `.env.example` dans `backend/.env` et configurer :

| Variable | Description |
|----------|-------------|
| `MONGODB_URI` | URI de connexion MongoDB |
| `JWT_SECRET` | Secret pour les tokens JWT |
| `STRIPE_SECRET_KEY` | Cle secrete Stripe |
| `RESEND_API_KEY`, `EMAIL_FROM` | Envoi des emails (Resend) |
| `FIREBASE_SERVICE_ACCOUNT` / `FIREBASE_PROJECT_ID` | Configuration Firebase Admin |
| `TWILIO_*` | Configuration Twilio (SMS) |
| `ANTHROPIC_API_KEY`, `AI_*` | Cle API Claude et activation de chaque fonction IA |
| `CLOUDINARY_*` | Configuration Cloudinary (images) |

Cote Flutter, les cles (OpenWeatherMap, Stripe publique, Google Maps, Firebase) sont passees par `--dart-define` (voir `env.local.example`).

Voir `.env.example` et `.env.production.example` pour la liste complete.

## Mise en production

Voir [docs/MISE_EN_PRODUCTION.md](docs/MISE_EN_PRODUCTION.md) : `railway run npm run preflight:prod` (dans `backend/`) verifie Stripe live, les webhooks et la base ; `.\build_prod.ps1` construit l'app Android de production a partir de `env.prod`.

## Commandes utiles

```bash
# Flutter
flutter pub get                 # Installer les dependances
flutter run --dart-define=API_URL=http://<IP_DU_PC>:3000/api   # Dev sur telephone
flutter test                    # Lancer les tests
flutter analyze                 # Verifier le code
flutter build apk --release     # Build Android
flutter build ios --release     # Build iOS

# Backend
cd backend
npm install                     # Installer les dependances
npm run dev                     # Dev avec hot reload
npm start                       # Production
npm test                        # Tests Jest

# Site admin
cd backend/admin-web
npm run dev                     # Dev
npx tsc -p tsconfig.app.json --noEmit   # Verification des types
```

Hooks lefthook : avant un commit, `dart format` + `flutter analyze` ; avant un push, tests Flutter et backend.

## Tests

### Flutter (78 fichiers de test)

```
test/
├── features/
│   ├── auth/           # Tests BLoC, datasource, repository, usecases
│   ├── payment/        # Tests BLoC et usecases paiement
│   ├── reservation/    # Tests BLoC, datasource, repository
│   ├── notifications/  # Tests BLoC notifications
│   ├── snow_worker/    # Tests BLoC deneigeur
│   ├── home/, support/, widgets/
│   └── vehicule/       # Tests BLoC vehicules
├── core/               # Tests des services transversaux
├── integration/        # Tests d'integration
├── fixtures/           # Donnees de test (user, payment, worker, etc.)
└── helpers/            # Mocks et utilitaires de test
```

### Backend

Tests via Jest + Supertest + mongodb-memory-server (29 fichiers dans `backend/tests/`, surtout les regles metier : annulations, litiges, versements, fiabilite, paiements).

## Feature flags

Configurables dans `lib/core/config/app_config.dart` :

| Flag | Statut | Description |
|------|--------|-------------|
| `enableWeatherAPI` | Actif | Integration meteo |
| `enableChatFeature` | V2 | Messagerie in-app |
| `enableFamilySharing` | V2 | Partage de compte familial |
| `enableMultiBuilding` | V2 | Support multi-immeubles |
