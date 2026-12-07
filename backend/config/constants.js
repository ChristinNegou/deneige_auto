/**
 * Constantes de configuration métier de l'application Deneige Auto.
 * Centralise les frais de plateforme, politiques d'annulation, limites de débit,
 * tarification, géolocalisation et paramètres Stripe.
 * @module config/constants
 */

module.exports = {
    // ============== FRAIS DE PLATEFORME ==============
    // Commission sur le prix du SERVICE (hors taxes, hors frais de service et
    // d'assurance) : les taxes vont a l'Etat, les frais a la plateforme.
    PLATFORM_FEE_PERCENT: 0.25, // 25% commission plateforme
    WORKER_PERCENT: 0.75, // 75% du prix du service pour le déneigeur

    // ============== POLITIQUE D'ANNULATION ==============
    CANCELLATION_POLICY: {
        // Frais si déneigeur en route
        EN_ROUTE_FEE_PERCENT: 50,
        // Frais si travail commencé
        IN_PROGRESS_FEE_PERCENT: 100,
    },

    // ============== FIABILITE DES DENEIGEURS ==============
    // Points par defaillance, comptes sur 30 jours glissants
    // (services/workerReliabilityService.js)
    RELIABILITY: {
        WINDOW_DAYS: 30,
        POINTS: {
            cancel_before_route: 1, // annule un travail accepte, avant d'etre en route
            cancel_en_route: 2,     // annule en route ou pendant le travail
            expired: 3,             // travail accepte jamais effectue
        },
        WARNING_POINTS: 3,
        SUSPENSION_POINTS: 6,
        SUSPENSION_DAYS: 7,
        // Seconde suspension en moins de 90 jours : plus longue
        REPEAT_WINDOW_DAYS: 90,
        REPEAT_SUSPENSION_DAYS: 30,
    },

    // ============== UPLOAD DE FICHIERS ==============
    FILE_UPLOAD: {
        MAX_FILE_SIZE: 10 * 1024 * 1024, // 10 MB
        MAX_PHOTO_SIZE: 5 * 1024 * 1024, // 5 MB pour les photos de profil
        ALLOWED_PHOTO_TYPES: ['image/jpeg', 'image/png', 'image/webp'],
        MAX_JOB_PHOTOS: 10,
    },

    // ============== VÉRIFICATION TÉLÉPHONE ==============
    PHONE_VERIFICATION: {
        CODE_EXPIRY_MINUTES: 15,
        RESEND_WAIT_SECONDS: 60,
        MAX_ATTEMPTS: 5,
    },

    // ============== GÉOLOCALISATION ==============
    GEOLOCATION: {
        DEFAULT_SEARCH_RADIUS_KM: 50,
        MAX_SEARCH_RADIUS_KM: 100,
        EARTH_RADIUS_METERS: 6371e3,
    },

    // ============== DÉLAIS ET TIMEOUTS ==============
    TIMING: {
        // Grace period after departure time for no-show (minutes)
        NO_SHOW_GRACE_MINUTES: 30,
        // Durée minimum attendue pour un travail (minutes)
        MIN_WORK_DURATION_MINUTES: 15,
        // Temps estimé avant arrivée (minutes)
        DEFAULT_ETA_MINUTES: 15,
        // Seuil d'urgence (heures avant départ)
        URGENCY_THRESHOLD_HOURS: 4,
    },

    // ============== TARIFICATION ==============
    // Tarifs en CAD : doivent rester identiques a lib/core/config/app_config.dart
    PRICING: {
        BASE_PRICE: 15.0,
        PRICE_PER_CM_OVER_10: 0.5,
        SERVICE_FEE: 1.5,
        INSURANCE_FEE: 0.75,
        OPTION_SURCHARGES: {
            windowScraping: 5.0,
            doorDeicing: 3.0,
            wheelClearance: 4.0,
            roofClearing: 8.0,
            saltSpreading: 5.0,
            lightsCleaning: 3.0,
            perimeterClearance: 12.0,
            exhaustCheck: 2.0,
        },
        VEHICLE_FACTORS: { sedan: 1.0, car: 1.0, coupe: 1.0, hatchback: 1.0, suv: 1.2, truck: 1.3, van: 1.25 },
        // Facteur le plus bas de l'app pour chaque niveau (souterrain : 0.6 a 0.8)
        PARKING_FACTORS: { outdoor: 1.0, ground: 1.0, covered: 0.85, underground: 0.6 },
        // Taxe la plus basse au Canada (TPS seule) : sert de plancher
        MIN_TAX_RATE: 0.05,
        // Taxes de vente totales par province (TPS + TVP/TVQ, ou TVH), comme
        // lib/core/services/tax_service.dart. Servent a separer, dans le prix
        // paye, les taxes (reversees a l'Etat) du prix du service.
        TAX_RATES: {
            QC: 0.14975, ON: 0.13, NB: 0.15, NL: 0.15, NS: 0.14, PE: 0.15,
            BC: 0.12, SK: 0.11, MB: 0.12, AB: 0.05, NT: 0.05, NU: 0.05, YT: 0.05,
        },
        // Province par defaut (zone de service : Trois-Rivieres)
        DEFAULT_PROVINCE: 'QC',
        // Pourboire minimum
        MIN_TIP_CAD: 1,
    },

    // ============== RATE LIMITING ==============
    RATE_LIMITS: {
        AUTH: {
            WINDOW_MS: 15 * 60 * 1000, // 15 minutes
            MAX_ATTEMPTS: 5,
        },
        SMS: {
            WINDOW_MS: 15 * 60 * 1000, // 15 minutes
            MAX_ATTEMPTS: 3,
        },
        PAYMENT: {
            WINDOW_MS: 60 * 1000, // 1 minute
            MAX_ATTEMPTS: 10,
        },
        UPLOAD: {
            WINDOW_MS: 60 * 1000, // 1 minute
            MAX_ATTEMPTS: 20,
        },
        GENERAL: {
            WINDOW_MS: 60 * 1000, // 1 minute
            MAX_ATTEMPTS: 100,
        },
    },

    // ============== STRIPE ==============
    STRIPE: {
        // Frais Stripe estimés (2.9% + 0.30$)
        FEE_PERCENT: 0.029,
        FEE_FIXED_CENTS: 30,
        // Montant minimum pour paiement en cents
        MIN_PAYMENT_CENTS: 50,
    },

    // ============== NOTIFICATIONS ==============
    NOTIFICATIONS: {
        // TTL des notifications en jours
        TTL_DAYS: 90,
        // Limite par page
        DEFAULT_PAGE_SIZE: 20,
        MAX_PAGE_SIZE: 100,
    },

    // ============== PAGINATION ==============
    PAGINATION: {
        DEFAULT_PAGE_SIZE: 20,
        MAX_PAGE_SIZE: 100,
    },
};
