/**
 * Modèle Mongoose pour les utilisateurs (clients, déneigeurs et admins).
 * Gère le profil, les rôles, la vérification d'identité, les statistiques et les préférences.
 */

const mongoose = require('mongoose');

const RESET_TOKEN_MINUTES = 60;
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

// --- Schéma principal ---

const userSchema = new mongoose.Schema({
    email: {
        type: String,
        required: [true, 'L\'email est requis'],
        unique: true,
        lowercase: true,
        trim: true,
        match: [/^[\w-\.]+@([\w-]+\.)+[\w-]{2,}$/, 'Email invalide'],
    },
    password: {
        type: String,
        required: [true, 'Le mot de passe est requis'],
        minlength: [6, 'Le mot de passe doit contenir au moins 6 caractères'],
        select: false,
    },
    firstName: {
        type: String,
        required: [true, 'Le prénom est requis'],
        trim: true,
    },
    lastName: {
        type: String,
        required: [true, 'Le nom est requis'],
        trim: true,
    },
    // Demandee a l'inscription depuis novembre 2026 (absente des comptes
    // plus anciens).
    dateOfBirth: {
        type: Date,
    },
    phoneNumber: {
        type: String,
        required: [true, 'Le numéro de téléphone est requis'],
        trim: true,
        index: true,
    },
    phoneVerified: {
        type: Boolean,
        default: false,
    },
    role: {
        type: String,
        enum: ['client', 'snowWorker', 'admin'],
        default: 'client',
    },
    stripeCustomerId: {
        type: String,
        default: null,
    },
    photoUrl: {
        type: String,
    },
    isActive: {
        type: Boolean,
        default: true,
    },
    // Suspension fields (for all user types)
    isSuspended: {
        type: Boolean,
        default: false,
    },
    suspendedUntil: {
        type: Date,
        default: null,
    },
    suspensionReason: {
        type: String,
        default: null,
    },
    // Firebase Cloud Messaging token for push notifications
    fcmToken: {
        type: String,
        default: null,
    },
    // Notification preferences
    notificationSettings: {
        pushEnabled: {
            type: Boolean,
            default: true,
        },
        emailEnabled: {
            type: Boolean,
            default: true,
        },
        smsEnabled: {
            type: Boolean,
            default: false,
        },
    },
    // User preferences (app settings)
    userPreferences: {
        soundEnabled: {
            type: Boolean,
            default: true,
        },
        darkThemeEnabled: {
            type: Boolean,
            default: true,
        },
    },

    // Client-specific tracking (anti-abus et historique)
    clientProfile: {
        // Historique des annulations
        totalCancellations: {
            type: Number,
            default: 0,
        },
        lateCancellations: {
            type: Number,
            default: 0, // Annulations après que le worker soit en route
        },
        cancellationHistory: [{
            reservationId: {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'Reservation',
            },
            status: String, // Status de la réservation au moment de l'annulation
            fee: Number,
            cancelledAt: {
                type: Date,
                default: Date.now,
            },
        }],

        // Historique des litiges
        totalDisputes: {
            type: Number,
            default: 0,
        },
        disputesWon: {
            type: Number,
            default: 0,
        },
        disputesLost: {
            type: Number,
            default: 0,
        },

        // No-shows signalés
        noShowReports: {
            type: Number,
            default: 0,
        },

        // Avertissements
        warningCount: {
            type: Number,
            default: 0,
        },
        warnings: [{
            reason: String,
            issuedAt: {
                type: Date,
                default: Date.now,
            },
            issuedBy: {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'User',
            },
        }],

        // Score de fiabilité (0-100)
        reliabilityScore: {
            type: Number,
            default: 100,
            min: 0,
            max: 100,
        },

        // Statistiques
        totalReservations: {
            type: Number,
            default: 0,
        },
        completedReservations: {
            type: Number,
            default: 0,
        },
        totalSpent: {
            type: Number,
            default: 0,
        },

        // Chargebacks Stripe
        chargebackCount: {
            type: Number,
            default: 0,
        },
        chargebackHistory: [{
            stripeDisputeId: String,
            amount: Number,
            status: String,
            reason: String,
            createdAt: Date,
            resolvedAt: Date,
        }],
    },

    // --- Profil déneigeur (utilisé uniquement si role === 'snowWorker') ---
    workerProfile: {
        isAvailable: {
            type: Boolean,
            default: false,
        },
        currentLocation: {
            type: {
                type: String,
                enum: ['Point'],
                default: 'Point',
            },
            coordinates: {
                type: [Number], // [longitude, latitude]
                default: [0, 0],
            },
        },
        preferredZones: [{
            name: {
                type: String,
                required: true,
            },
            centerLat: {
                type: Number,
                required: true,
            },
            centerLng: {
                type: Number,
                required: true,
            },
            radiusKm: {
                type: Number,
                default: 5,
            },
        }],
        maxActiveJobs: {
            type: Number,
            default: 3,
        },
        vehicleType: {
            type: String,
            enum: ['car', 'truck', 'atv', 'other'],
            default: 'car',
        },
        equipmentList: [{
            type: String,
        }],
        // Worker notification preferences
        notificationPreferences: {
            newJobs: {
                type: Boolean,
                default: true,
            },
            urgentJobs: {
                type: Boolean,
                default: true,
            },
            tips: {
                type: Boolean,
                default: true,
            },
        },

        // Worker statistics
        totalJobsCompleted: {
            type: Number,
            default: 0,
        },
        totalEarnings: {
            type: Number,
            default: 0,
        },
        totalTipsReceived: {
            type: Number,
            default: 0,
        },
        averageRating: {
            type: Number,
            default: 0,
            min: 0,
            max: 5,
        },
        totalRatingsCount: {
            type: Number,
            default: 0,
        },

        // Payout information
        stripeConnectId: {
            type: String,
        },
        bankAccountLast4: {
            type: String,
        },

        // Cancellation tracking (suivi des annulations)
        totalCancellations: {
            type: Number,
            default: 0,
        },
        cancellationHistory: [{
            reservationId: {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'Reservation',
            },
            reason: {
                type: String,
                required: true,
            },
            // Fiabilite : cancel_before_route | cancel_en_route | expired
            kind: { type: String, default: null },
            points: { type: Number, default: 1 },
            cancelledAt: {
                type: Date,
                default: Date.now,
            },
        }],
        // Derniere suspension automatique (recidive) et remise a zero admin
        lastAutoSuspensionAt: { type: Date, default: null },
        incidentsResetAt: { type: Date, default: null },
        warningCount: {
            type: Number,
            default: 0,
        },
        isSuspended: {
            type: Boolean,
            default: false,
        },
        suspendedUntil: {
            type: Date,
            default: null,
        },
        suspensionReason: {
            type: String,
            default: null,
        },

        // Tracking des no-shows
        noShowCount: {
            type: Number,
            default: 0,
        },
        noShowHistory: [{
            reservationId: {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'Reservation',
            },
            reportedAt: {
                type: Date,
                default: Date.now,
            },
            disputeId: {
                type: mongoose.Schema.Types.ObjectId,
                ref: 'Dispute',
            },
            resolved: {
                type: Boolean,
                default: false,
            },
            resolution: String, // 'confirmed', 'dismissed', 'pending'
        }],

        // Tracking des litiges
        totalDisputes: {
            type: Number,
            default: 0,
        },
        disputesAgainst: {
            type: Number,
            default: 0, // Litiges ouverts contre ce worker
        },
        disputesWon: {
            type: Number,
            default: 0,
        },
        disputesLost: {
            type: Number,
            default: 0,
        },

        // Retards
        lateArrivals: {
            type: Number,
            default: 0,
        },
        onTimePercentage: {
            type: Number,
            default: 100,
            min: 0,
            max: 100,
        },

        // Score de fiabilité (0-100)
        reliabilityScore: {
            type: Number,
            default: 100,
            min: 0,
            max: 100,
        },

        // Qualité du travail
        qualityScore: {
            type: Number,
            default: 100,
            min: 0,
            max: 100,
        },
        qualityComplaints: {
            type: Number,
            default: 0,
        },

        // Identity Verification (KYC)
        identityVerification: {
            status: {
                type: String,
                enum: ['not_submitted', 'pending', 'approved', 'rejected', 'expired'],
                default: 'not_submitted',
            },
            // Submitted documents
            documents: {
                idFront: {
                    url: String,
                    publicId: String,
                    // Televerse en prive (lien signe necessaire)
                    private: Boolean,
                    uploadedAt: Date,
                },
                idBack: {
                    url: String,
                    publicId: String,
                    // Televerse en prive (lien signe necessaire)
                    private: Boolean,
                    uploadedAt: Date,
                },
                selfie: {
                    url: String,
                    publicId: String,
                    // Televerse en prive (lien signe necessaire)
                    private: Boolean,
                    uploadedAt: Date,
                },
            },
            // AI Analysis results
            aiAnalysis: {
                faceMatchScore: {
                    type: Number,
                    min: 0,
                    max: 100,
                },
                documentAuthenticityScore: {
                    type: Number,
                    min: 0,
                    max: 100,
                },
                livenessScore: {
                    type: Number,
                    min: 0,
                    max: 100,
                },
                overallScore: {
                    type: Number,
                    min: 0,
                    max: 100,
                },
                issues: [String],
                extractedData: {
                    documentType: String,
                    fullName: String,
                    expiryDate: String,
                },
                // Ce que l'IA conseille ; elle ne refuse jamais seule
                recommendation: String,
                summary: String,
                // Nom du compte au moment de l'analyse, et s'il correspond a la piece
                accountName: String,
                nameMatches: { type: Boolean, default: null },
                documentExpired: { type: Boolean, default: null },
                analyzedAt: Date,
                modelVersion: String,
            },
            // Decision
            decision: {
                result: {
                    type: String,
                    enum: ['approved', 'rejected'],
                },
                decidedBy: String, // 'auto' or admin ObjectId
                decidedAt: Date,
                reason: String,
                adminNotes: String,
            },
            // Metadata
            submittedAt: Date,
            verifiedAt: Date,
            expiresAt: Date,
            attemptsCount: {
                type: Number,
                default: 0,
            },
        },
    },

    resetPasswordToken: String,
    resetPasswordExpire: Date,
    resetTokenUsed: {
        type: Boolean,
        default: false,
    },
    // Dernier changement de mot de passe : les sessions ouvertes avant sont refusees
    passwordChangedAt: Date,
    // Refresh token pour JWT
    refreshToken: {
        type: String,
        select: false, // Ne pas inclure par défaut dans les requêtes
    },
    refreshTokenExpire: {
        type: Date,
        select: false,
    },
    createdAt: {
        type: Date,
        default: Date.now,
    },
    updatedAt: {
        type: Date,
        default: Date.now,
    },
});

// --- Index ---

// Index géospatial pour les requêtes de localisation des déneigeurs
userSchema.index({ 'workerProfile.currentLocation': '2dsphere' });

// Index de performance pour les requêtes courantes
// Note : l'index email est auto-créé par unique: true dans le schéma
userSchema.index({ role: 1 });                                         // Role-based queries
userSchema.index({ role: 1, 'workerProfile.isAvailable': 1 });         // Admin: available workers
userSchema.index({ role: 1, 'workerProfile.totalJobsCompleted': -1 }); // Admin: top workers ranking
userSchema.index({ role: 1, isActive: 1 });                            // Active users by role
userSchema.index({ role: 1, 'workerProfile.identityVerification.status': 1 }); // Admin: verification status

// --- Middleware pre-save ---

// Hash le mot de passe avant de sauvegarder
userSchema.pre('save', async function (next) {
    // Ne pas hasher si le mot de passe n'a pas été modifié
    if (!this.isModified('password')) {
        return next();
    }

    // Ne pas re-hasher si le mot de passe vient de phoneVerification deja hashe.
    // Le drapeau passe par $locals : un champ hors schema serait ignore par Mongoose.
    if (this.$locals.skipPasswordHash) {
        this.$locals.skipPasswordHash = false;
        return next();
    }

    try {
        const salt = await bcrypt.genSalt(10);
        this.password = await bcrypt.hash(this.password, salt);
        next();
    } catch (error) {
        next(error);
    }
});

// --- Méthodes d'instance ---

/**
 * Vérifie si le mot de passe fourni correspond au hash stocké.
 * @param {string} candidatePassword - Mot de passe en clair à vérifier
 * @returns {Promise<boolean>} true si le mot de passe correspond
 */
userSchema.methods.comparePassword = async function (candidatePassword) {
    return await bcrypt.compare(candidatePassword, this.password);
};

/**
 * Génère un token de réinitialisation de mot de passe, le hash et le stocke.
 * @returns {string} Le token en clair (à envoyer par email)
 */
userSchema.methods.getResetPasswordToken = function () {
    // Générer un token aléatoire
    const resetToken = crypto.randomBytes(32).toString('hex');

    // Hasher le token et le stocker dans la base de données
    this.resetPasswordToken = crypto
        .createHash('sha256')
        .update(resetToken)
        .digest('hex');

    // Expiration du lien : 1 heure (un courriel peut arriver en retard)
    this.resetPasswordExpire = Date.now() + RESET_TOKEN_MINUTES * 60 * 1000;

    // Réinitialiser le flag "utilisé" pour ce nouveau token
    this.resetTokenUsed = false;

    return resetToken;
};

/**
 * Génère un refresh token, le hash et le stocke avec une expiration de 30 jours.
 * @returns {string} Le refresh token en clair (à retourner au client)
 */
userSchema.methods.generateRefreshToken = function () {
    const refreshToken = crypto.randomBytes(40).toString('hex');

    // Hasher le refresh token pour le stocker
    this.refreshToken = crypto
        .createHash('sha256')
        .update(refreshToken)
        .digest('hex');

    // Expiration dans 30 jours
    this.refreshTokenExpire = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    return refreshToken;
};

/**
 * Vérifie si un refresh token est valide et non expiré.
 * @param {string} candidateToken - Le refresh token en clair à vérifier
 * @returns {boolean} true si le token est valide et non expiré
 */
userSchema.methods.verifyRefreshToken = function (candidateToken) {
    const hashedToken = crypto
        .createHash('sha256')
        .update(candidateToken)
        .digest('hex');

    return this.refreshToken === hashedToken && this.refreshTokenExpire > Date.now();
};

/**
 * Invalide le refresh token (déconnexion).
 */
userSchema.methods.invalidateRefreshToken = function () {
    this.refreshToken = undefined;
    this.refreshTokenExpire = undefined;
};

/**
 * Sérialise l'utilisateur en JSON en excluant les champs sensibles.
 * @returns {Object} Objet utilisateur sans mot de passe ni tokens
 */
userSchema.methods.toJSON = function () {
    const user = this.toObject();
    delete user.password;
    delete user.resetPasswordToken;
    delete user.resetPasswordExpire;
    delete user.refreshToken;
    delete user.refreshTokenExpire;
    delete user.__v;
    return user;
};

module.exports = mongoose.model('User', userSchema);