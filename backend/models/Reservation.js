/**
 * Modèle Mongoose pour les réservations de déneigement.
 * Gère le cycle de vie complet : création, assignation, suivi GPS, paiement, litiges et analyse IA.
 */

const mongoose = require('mongoose');

// --- Schéma principal ---

/** Options proposees dans l'application (ecran Options). */
const SERVICE_OPTIONS = [
    'windowScraping',
    'doorDeicing',
    'wheelClearance',
    'roofClearing',
    'saltSpreading',
    'lightsCleaning',
    'perimeterClearance',
    'exhaustCheck',
];

/** Equipement connu (memes cles que la liste d'equipement du deneigeur). */
const EQUIPMENT = [
    'shovel',
    'brush',
    'ice_scraper',
    'salt_spreader',
    'snow_blower',
    'roof_broom',
    'microfiber_cloth',
    'deicer_spray',
];

/** Equipement exige par chaque option (pelle et brosse toujours requises). */
const OPTION_EQUIPMENT = {
    windowScraping: ['ice_scraper'],
    doorDeicing: ['ice_scraper', 'deicer_spray'],
    roofClearing: ['roof_broom'],
    saltSpreading: ['salt_spreader'],
    lightsCleaning: ['microfiber_cloth'],
    // wheelClearance, perimeterClearance : la pelle suffit
    // exhaustCheck : simple verification visuelle
};

/**
 * Calcule l'equipement requis selon les options et la quantite de neige.
 * @param {{serviceOptions?: string[], snowDepthCm?: number}} reservation
 * @returns {string[]} Equipement requis, sans doublons
 */
const computeRequiredEquipment = (reservation) => {
    const required = ['shovel', 'brush'];
    for (const option of reservation.serviceOptions || []) {
        required.push(...(OPTION_EQUIPMENT[option] || []));
    }
    // Grosse bordee : souffleuse obligatoire
    if (reservation.snowDepthCm && reservation.snowDepthCm > 15) {
        required.push('snow_blower');
    }
    return [...new Set(required)];
};

const reservationSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: [true, 'L\'utilisateur est requis'],
    },
    vehicle: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Vehicle',
        required: [true, 'Le véhicule est requis'],
    },
    parkingSpot: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'ParkingSpot',
        default: null,
    },
    parkingSpotNumber: {
        type: String,
        trim: true,
        uppercase: true,
        default: null,
    },
    customLocation: {
        type: String,
        trim: true,
        default: null,
    },

    workerId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null,
    },
    departureTime: {
        type: Date,
        required: [true, 'L\'heure de départ est requise'],
    },
    deadlineTime: {
        type: Date,
        required: [true, 'L\'heure limite est requise'],
    },
    status: {
        type: String,
        enum: ['pending', 'assigned', 'enRoute', 'inProgress', 'completed', 'cancelled'],
        default: 'pending',
    },
    serviceOptions: [{
        type: String,
        enum: SERVICE_OPTIONS,
    }],
    snowDepthCm: {
        type: Number,
        min: 0,
        default: null,
    },
    basePrice: {
        type: Number,
        required: [true, 'Le prix de base est requis'],
        min: 0,
    },
    totalPrice: {
        type: Number,
        required: [true, 'Le prix total est requis'],
        min: 0,
    },
    isPriority: {
        type: Boolean,
        default: false,
    },
    urgencyMultiplier: {
        type: Number,
        default: 1.0,
        min: 1.0,
    },
    paymentMethod: {
        type: String,
        enum: ['card', 'cash', 'subscription'],
        required: [true, 'La méthode de paiement est requise'],
    },
    paymentStatus: {
        type: String,
        // pending_refund : annulee, remboursement Stripe a refaire (echec)
        enum: ['pending', 'paid', 'failed', 'pending_refund', 'refunded', 'partially_refunded'],
        default: 'pending',
    },
    // Decomposition du prix paye (calculee par le serveur a la creation).
    // Absente des anciennes reservations : leur part reste 75 % du total.
    pricing: {
        subtotal: { type: Number, default: null },     // prix du service, partage 75/25
        serviceFee: { type: Number, default: null },   // plateforme
        insuranceFee: { type: Number, default: null }, // plateforme
        taxAmount: { type: Number, default: null },    // reversee a l'Etat
        taxRate: { type: Number, default: null },
        provinceCode: { type: String, default: null },
    },
    paymentIntentId: {
        type: String,
        default: null,
    },
    completedAt: {
        type: Date,
        default: null,
    },
    cancelledAt: {
        type: Date,
        default: null,
    },
    cancelReason: {
        type: String,
        default: null,
    },
    cancelledBy: {
        type: String,
        enum: ['client', 'worker', 'system', null],
        default: null,
    },
    // Frais d'annulation facturés au client
    cancellationFee: {
        amount: {
            type: Number,
            default: 0,
        },
        percentage: {
            type: Number,
            default: 0,
        },
        charged: {
            type: Boolean,
            default: false,
        },
        chargedAt: {
            type: Date,
            default: null,
        },
    },
    // Montant remboursé au client
    refundAmount: {
        type: Number,
        default: 0,
    },
    refundedAt: {
        type: Date,
        default: null,
    },
    // Remboursement admin en cours (un seul a la fois)
    adminRefundLockedAt: {
        type: Date,
        default: null,
    },
    notes: {
        type: String,
        trim: true,
    },
    workerNotes: {
        type: String,
        trim: true,
    },
    photos: [{
        url: String,
        uploadedAt: {
            type: Date,
            default: Date.now,
        },
        type: {
            type: String,
            enum: ['before', 'after'],
        },
    }],
    rating: {
        type: Number,
        min: 1,
        max: 5,
        default: null,
    },
    review: {
        type: String,
        trim: true,
        maxlength: 500,
    },
    ratedAt: {
        type: Date,
        default: null,
    },

    // Tip from client to worker
    tip: {
        amount: {
            type: Number,
            default: 0,
            min: 0,
        },
        paidAt: {
            type: Date,
            default: null,
        },
        paymentIntentId: {
            type: String,
            default: null,
        },
    },

    // Payout information (versement au déneigeur)
    payout: {
        status: {
            type: String,
            // reversed : part reprise apres un litige ; cancelled : plus rien a verser ;
            // held : bloque par une contestation de carte (Stripe)
            enum: ['pending', 'pending_account', 'pending_payment', 'processing', 'completed', 'paid', 'failed', 'reversed', 'cancelled', 'held'],
            default: 'pending',
        },
        workerAmount: {
            type: Number,
            default: 0,
        },
        platformFee: {
            type: Number,
            default: 0,
        },
        tipAmount: {
            type: Number,
            default: 0,
        },
        // Part reprise au deneigeur (litige perdu)
        reversedAmount: {
            type: Number,
            default: 0,
        },
        reversalError: {
            type: String,
            default: null,
        },
        stripeFee: {
            type: Number,
            default: 0,
        },
        stripeTransferId: {
            type: String,
            default: null,
        },
        processedAt: {
            type: Date,
            default: null,
        },
        paidAt: {
            type: Date,
            default: null,
        },
        note: {
            type: String,
            default: null,
        },
        error: {
            type: String,
            default: null,
        },
    },

    // Tip amount (pourboire - montant simple pour faciliter les calculs)
    // Pourboire paye par le client (paiement Stripe distinct) et son
    // versement au deneigeur
    tipPaymentIntentId: {
        type: String,
        default: null,
    },
    tipPayout: {
        status: {
            type: String,
            enum: ['none', 'pending', 'paid', 'failed'],
            default: 'none',
        },
        stripeTransferId: { type: String, default: null },
        paidAt: { type: Date, default: null },
        error: { type: String, default: null },
    },
    tipAmount: {
        type: Number,
        default: 0,
        min: 0,
    },

    // Geolocation for proximity-based job discovery
    location: {
        type: {
            type: String,
            enum: ['Point'],
            default: 'Point',
        },
        coordinates: {
            type: [Number], // [longitude, latitude]
            default: [0, 0],
        },
        address: {
            type: String,
            trim: true,
        },
    },

    // Mise en relation : deneigeurs deja prevenus, alerte "personne n'a
    // encore accepte" envoyee au client.
    dispatch: {
        notifiedWorkers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
        clientAlertedAt: { type: Date, default: null },
        // Travail commence mais pas termine apres l'heure limite : signale
        // une seule fois au deneigeur et aux admins (jamais annule d'office)
        overdueFlaggedAt: { type: Date, default: null },
        // Rappel "heure limite proche" envoye au deneigeur (une seule fois)
        deadlineReminderSentAt: { type: Date, default: null },
    },

    // Worker tracking timestamps
    assignedAt: {
        type: Date,
        default: null,
    },
    workerEnRouteAt: {
        type: Date,
        default: null,
    },
    workerArrivedAt: {
        type: Date,
        default: null,
    },
    startedAt: {
        type: Date,
        default: null,
    },
    estimatedArrivalTime: {
        type: Date,
        default: null,
    },

    // Worker's last known location during job
    workerLocation: {
        type: {
            type: String,
            enum: ['Point'],
        },
        coordinates: {
            type: [Number],
        },
    },

    // Equipment required for this job (computed from service options and snow depth)
    requiredEquipment: [{
        type: String,
        enum: EQUIPMENT,
    }],

    // --- Litige et vérification ---

    // Litige associé
    dispute: {
        hasDispute: {
            type: Boolean,
            default: false,
        },
        disputeId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Dispute',
        },
        disputeType: String,
        disputeStatus: String,
        disputeOpenedAt: Date,
        disputeResolvedAt: Date,
    },

    // No-show tracking
    noShow: {
        reported: {
            type: Boolean,
            default: false,
        },
        reportedAt: Date,
        reportedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
        },
        confirmed: {
            type: Boolean,
            default: false,
        },
        confirmedAt: Date,
    },

    // Vérification de qualité du travail
    qualityVerification: {
        // Vérification GPS - worker était-il vraiment sur place?
        gpsVerified: {
            type: Boolean,
            default: false,
        },
        gpsData: [{
            coordinates: [Number], // [longitude, latitude]
            timestamp: Date,
            accuracy: Number, // en mètres
            event: {
                type: String,
                enum: ['enRoute', 'arrived', 'workStarted', 'workCompleted'],
            },
        }],
        distanceFromJobSite: Number, // distance en mètres au moment de la completion

        // Vérification du temps
        timeVerification: {
            expectedDuration: Number, // en minutes
            actualDuration: Number,   // en minutes
            isSuspicious: {
                type: Boolean,
                default: false,
            },
            suspiciousReason: String,
        },

        // Vérification des photos
        photoVerification: {
            beforePhotoCount: {
                type: Number,
                default: 0,
            },
            afterPhotoCount: {
                type: Number,
                default: 0,
            },
            photosValidated: {
                type: Boolean,
                default: false,
            },
            validationNotes: String,
        },

        // Score de qualité pour cette réservation (0-100)
        qualityScore: {
            type: Number,
            min: 0,
            max: 100,
        },

        // Client confirmation
        clientConfirmed: {
            type: Boolean,
            default: false,
        },
        clientConfirmedAt: Date,
        clientSatisfied: {
            type: Boolean,
            default: null,
        },
    },

    // Tracking de ponctualité
    punctuality: {
        scheduledArrival: Date,      // Heure d'arrivée prévue
        actualArrival: Date,         // Heure d'arrivée réelle
        delayMinutes: {
            type: Number,
            default: 0,
        },
        isLate: {
            type: Boolean,
            default: false,
        },
        lateNotified: {              // Worker a-t-il notifié son retard?
            type: Boolean,
            default: false,
        },
        lateReason: String,
    },

    // Flags d'alerte
    flags: {
        suspiciousActivity: {
            type: Boolean,
            default: false,
        },
        requiresReview: {
            type: Boolean,
            default: false,
        },
        flagReasons: [String],
        flaggedAt: Date,
        reviewedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
        },
        reviewedAt: Date,
        reviewNotes: String,
    },

    // --- Champs IA ---

    // Analyse IA des photos
    aiPhotoAnalysis: {
        qualityScore: {
            type: Number,
            min: 0,
            max: 100,
        },
        completenessScore: {
            type: Number,
            min: 0,
            max: 100,
        },
        issues: [String],
        summary: String,
        beforePhotoQuality: String,
        afterPhotoQuality: String,
        photosAnalyzed: {
            before: Number,
            after: Number,
        },
        analyzedAt: Date,
        modelVersion: String,
    },

    // Détails du matching intelligent
    matchDetails: {
        suggestedWorkers: [{
            workerId: {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'User',
            },
            workerName: String,
            score: Number,
            ranking: Number,
            factors: {
                distance: { value: Number, score: Number },
                availability: { value: Number, score: Number },
                rating: { value: Number, score: Number },
                equipment: { value: Boolean, score: Number },
                experience: { value: Number, score: Number },
                specialization: { value: Number, score: Number },
            },
            distanceKm: Number,
        }],
        matchedAt: Date,
        autoAssigned: {
            type: Boolean,
            default: false,
        },
        reasoning: String,
    },
}, {
    timestamps: true,
});




// --- Index ---

// Index composés pour les requêtes fréquentes
reservationSchema.index({ userId: 1, status: 1, departureTime: -1 });
reservationSchema.index({ workerId: 1, status: 1 });
reservationSchema.index({ departureTime: 1, status: 1 });
reservationSchema.index({ status: 1, createdAt: -1 }); // Pour admin dashboard
reservationSchema.index({ paymentStatus: 1, status: 1 }); // Pour rapports paiements
reservationSchema.index({ 'payout.status': 1, workerId: 1 }); // Pour versements workers

// Index pour requêtes de date (rapports, stats)
reservationSchema.index({ createdAt: -1 });
reservationSchema.index({ completedAt: -1 });

// Index pour recherche par paymentIntentId (webhooks Stripe). Unique : un
// paiement ne sert qu'a une seule reservation, meme si deux demandes de
// creation arrivent en meme temps. Les reservations sans paiement (null)
// ne sont pas concernees. Remplace l'ancien index "paymentIntentId_1" :
// node scripts/make-payment-intent-unique.js
reservationSchema.index(
    { paymentIntentId: 1 },
    {
        name: 'paymentIntentId_unique',
        unique: true,
        partialFilterExpression: { paymentIntentId: { $type: 'string' } },
    },
);

// Index pour les disputes
reservationSchema.index({ 'dispute.hasDispute': 1, 'dispute.disputeStatus': 1 });

// Index pour jobs expirés (cron job)
reservationSchema.index({ status: 1, deadlineTime: 1 });

// Geospatial index for location-based job discovery
reservationSchema.index({ 'location': '2dsphere' });

// Additional compound indexes for worker stats and filtering
reservationSchema.index({ workerId: 1, status: 1, completedAt: -1 }); // Worker history with dates
reservationSchema.index({ workerId: 1, rating: 1, ratedAt: -1 });     // Worker reviews/ratings
reservationSchema.index({ status: 1, createdAt: 1 });                  // Admin stats and fallback queries
reservationSchema.index({ cancelledBy: 1, cancelledAt: -1 });          // Cancellation tracking

// --- Propriétés virtuelles ---

// Méthode virtuelle pour savoir si c'est urgent (moins de 4 heures avant le départ)
reservationSchema.virtual('isUrgent').get(function() {
    const now = new Date();
    const hoursUntilDeparture = (this.departureTime - now) / (1000 * 60 * 60);
    return hoursUntilDeparture < 4; // Moins de 4 heures
});

// Méthode virtuelle pour l'icône du statut
reservationSchema.virtual('statusIcon').get(function() {
    const icons = {
        pending: '⏳',
        assigned: '👷',
        enRoute: '🚗',
        inProgress: '🚧',
        completed: '✅',
        cancelled: '❌',
    };
    return icons[this.status] || '❓';
});

// Méthode virtuelle pour le nom d'affichage du statut
reservationSchema.virtual('statusDisplayName').get(function() {
    const names = {
        pending: 'En attente',
        assigned: 'Assignée',
        enRoute: 'En route',
        inProgress: 'En cours',
        completed: 'Terminée',
        cancelled: 'Annulée',
    };
    return names[this.status] || 'Inconnu';
});

// --- Middleware pre-save ---

// Middleware pour calculer l'équipement requis
reservationSchema.pre('save', function(next) {
    this.requiredEquipment = computeRequiredEquipment(this);
    next();
});

// --- Méthodes statiques ---

/**
 * Récupère les réservations à venir d'un utilisateur (non terminées, non annulées).
 * @param {ObjectId} userId - Identifiant de l'utilisateur
 * @returns {Query} Réservations triées par date de départ croissante
 */
reservationSchema.statics.getUpcoming = function(userId) {
    return this.find({
        userId,
        status: { $in: ['pending', 'assigned', 'inProgress'] },
        departureTime: { $gte: new Date() },
    })
        .populate('vehicleId')
        .populate('parkingSpotId')
        .populate('workerId', 'firstName lastName phoneNumber')
        .sort({ departureTime: 1 });
};

// Validation: au moins un emplacement doit être défini
reservationSchema.pre('save', function(next) {
    if (!this.parkingSpot && !this.parkingSpotNumber && !this.customLocation) {
        return next(new Error('Un emplacement doit être fourni (place de parking, numéro ou description)'));
    }
    next();
});

// Options pour inclure les virtuals dans JSON
reservationSchema.set('toJSON', { virtuals: true });
reservationSchema.set('toObject', { virtuals: true });

reservationSchema.statics.computeRequiredEquipment = computeRequiredEquipment;
reservationSchema.statics.SERVICE_OPTIONS = SERVICE_OPTIONS;

module.exports = mongoose.model('Reservation', reservationSchema);