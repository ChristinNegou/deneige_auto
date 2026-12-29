/**
 * Routes d'administration : tableau de bord, gestion utilisateurs/réservations, nettoyage BD et vérification d'identité.
 * @module routes/admin
 */

const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { protect, authorize } = require('../middleware/auth');
const User = require('../models/User');
const Reservation = require('../models/Reservation');
const { releaseWorkerJob } = require('../services/jobReleaseService');
const Notification = require('../models/Notification');
const SupportRequest = require('../models/SupportRequest');
const Transaction = require('../models/Transaction');
const { runFullCleanup, getDatabaseStats, RETENTION_CONFIG } = require('../services/databaseCleanupService');
const identityVerificationService = require('../services/identityVerificationService');
const { getUserStats } = require('../services/userStatsService');
const { documentUrl } = require('../config/cloudinary');
const { payoutReservation, payoutTip, recoverWorkerShare, pendingPayoutsFilter, DUE_PAYOUT_STATUSES } = require('../services/payoutService');
const { workerShareOf, platformFeeOf } = require('../services/pricingService');

const adminOnly = authorize('admin');

// --- Utilitaires de sécurité ---

// Whitelist des champs de tri autorisés pour éviter NoSQL injection
const ALLOWED_USER_SORT_FIELDS = ['createdAt', 'firstName', 'lastName', 'email', 'role', 'isActive'];
const ALLOWED_RESERVATION_SORT_FIELDS = ['createdAt', 'departureTime', 'status', 'totalPrice', 'paymentStatus'];

// Whitelist des champs modifiables pour les utilisateurs (évite Object.assign non contrôlé)
const ALLOWED_USER_UPDATE_FIELDS = ['firstName', 'lastName', 'email', 'phoneNumber', 'photoUrl'];

// Fonction pour échapper les caractères spéciaux regex (évite ReDoS)
const escapeRegex = (string) => {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

// Fonction pour valider et sécuriser le champ de tri
const validateSortField = (sortBy, allowedFields) => {
    return allowedFields.includes(sortBy) ? sortBy : 'createdAt';
};

// Message d'erreur générique pour la production
const getErrorMessage = (error) => {
    if (process.env.NODE_ENV === 'production') {
        return 'Une erreur est survenue';
    }
    return error.message;
};

// --- Tableau de bord ---

/**
 * GET /api/admin/stats/users
 * Inscriptions (totaux, 12 derniers mois) et activite des clients et
 * deneigeurs par ville.
 * @param {string} [req.query.period=year] - month | quarter | year | all
 * @param {string} [req.query.city] - limite les classements a une ville
 */
router.get('/stats/users', protect, adminOnly, async (req, res) => {
    try {
        const period = ['month', 'quarter', 'year', 'all'].includes(req.query.period) ? req.query.period : 'year';
        const city = typeof req.query.city === 'string' && req.query.city.trim() ? req.query.city.trim().slice(0, 100) : undefined;
        res.json({ success: true, stats: await getUserStats({ period, city }) });
    } catch (error) {
        console.error('Erreur statistiques comptes:', error);
        res.status(500).json({ success: false, message: getErrorMessage(error) });
    }
});

/**
 * GET /api/admin/dashboard
 * Retourne les statistiques globales : utilisateurs, réservations, revenus et support.
 * Inclut les totaux, les données du mois en cours et les tendances.
 */
// --- Revenus : ce qui est reellement garde ---

/**
 * Reservations qui rapportent : travaux termines payes (en entier ou en
 * partie), et annulations dont les frais ont ete retenus. Datees a la fin du
 * travail ou a l'annulation.
 */
const revenueMatch = (since = null, until = null) => {
    const range = (field) => (since || until
        ? { [field]: { ...(since && { $gte: since }), ...(until && { $lte: until }) } }
        : {});
    return {
        $or: [
            { status: 'completed', paymentStatus: { $in: ['paid', 'partially_refunded'] }, ...range('completedAt') },
            { status: 'cancelled', 'cancellationFee.charged': true, ...range('cancelledAt') },
        ],
    };
};

/** Montant garde : prix moins les remboursements, ou frais d'annulation. */
const keptExpr = {
    $cond: [
        { $eq: ['$status', 'completed'] },
        { $subtract: ['$totalPrice', { $ifNull: ['$refundAmount', 0] }] },
        { $ifNull: ['$cancellationFee.amount', 0] },
    ],
};

/** Part du deneigeur, moins ce qui lui a ete repris apres un litige. */
const workerKeptExpr = {
    $max: [0, {
        $subtract: [
            { $ifNull: ['$payout.workerAmount', 0] },
            {
                $cond: [
                    { $in: ['$payout.status', ['paid', 'completed', 'reversed']] },
                    { $ifNull: ['$payout.reversedAmount', 0] },
                    0, // pas encore verse : workerAmount est deja reduit
                ],
            },
        ],
    }],
};

const earnedAtExpr = { $ifNull: ['$completedAt', '$cancelledAt'] };

router.get('/dashboard', protect, adminOnly, async (req, res) => {
    try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const thisMonth = new Date(today.getFullYear(), today.getMonth(), 1);
        const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);

        // Stats globales
        const [
            totalUsers,
            totalClients,
            totalWorkers,
            activeWorkers,
            totalReservations,
            completedReservations,
            cancelledReservations,
            todayReservations,
            monthlyReservations,
            pendingReservations,
            // Support stats
            totalSupportRequests,
            pendingSupportRequests,
            inProgressSupportRequests,
            resolvedSupportRequests,
            closedSupportRequests,
            todaySupportRequests,
            avgResponseTimeResult,
        ] = await Promise.all([
            User.countDocuments(),
            User.countDocuments({ role: 'client' }),
            User.countDocuments({ role: 'snowWorker' }),
            User.countDocuments({ role: 'snowWorker', 'workerProfile.isAvailable': true }),
            Reservation.countDocuments(),
            Reservation.countDocuments({ status: 'completed' }),
            Reservation.countDocuments({ status: 'cancelled' }),
            Reservation.countDocuments({ createdAt: { $gte: today } }),
            Reservation.countDocuments({ createdAt: { $gte: thisMonth } }),
            Reservation.countDocuments({ status: 'pending' }),
            // Support stats
            SupportRequest.countDocuments(),
            SupportRequest.countDocuments({ status: 'pending' }),
            SupportRequest.countDocuments({ status: 'in_progress' }),
            SupportRequest.countDocuments({ status: 'resolved' }),
            SupportRequest.countDocuments({ status: 'closed' }),
            SupportRequest.countDocuments({ createdAt: { $gte: today } }),
            // Temps de réponse moyen
            SupportRequest.aggregate([
                { $match: { status: { $in: ['resolved', 'closed'] }, resolvedAt: { $exists: true, $ne: null } } },
                {
                    $project: {
                        responseTime: { $subtract: ['$resolvedAt', '$createdAt'] },
                    },
                },
                {
                    $group: {
                        _id: null,
                        avgResponseTime: { $avg: '$responseTime' },
                    },
                },
            ]),
        ]);

        // Revenus
        const revenueStats = await Reservation.aggregate([
            { $match: revenueMatch() },
            {
                $group: {
                    _id: null,
                    totalRevenue: { $sum: keptExpr },
                    totalPlatformFees: { $sum: '$payout.platformFee' },
                    totalWorkerPayouts: { $sum: workerKeptExpr },
                    totalTips: { $sum: '$tipAmount' },
                    totalStripeFees: { $sum: { $ifNull: ['$payout.stripeFee', 0] } },
                    reservationCount: { $sum: 1 },
                },
            },
        ]);

        const monthlyRevenueStats = await Reservation.aggregate([
            { $match: revenueMatch(thisMonth) },
            {
                $group: {
                    _id: null,
                    revenue: { $sum: keptExpr },
                    platformFees: { $sum: '$payout.platformFee' },
                    stripeFees: { $sum: { $ifNull: ['$payout.stripeFee', 0] } },
                    tips: { $sum: '$tipAmount' },
                },
            },
        ]);

        // Réservations par jour (7 derniers jours)
        const sevenDaysAgo = new Date(today);
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

        const dailyReservations = await Reservation.aggregate([
            { $match: { createdAt: { $gte: sevenDaysAgo } } },
            {
                $group: {
                    _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'America/Toronto' } },
                    count: { $sum: 1 },
                    revenue: {
                        $sum: {
                            $cond: [{ $eq: ['$status', 'completed'] }, '$totalPrice', 0],
                        },
                    },
                },
            },
            { $sort: { _id: 1 } },
        ]);

        // Top 5 déneigeurs
        const topWorkers = await User.find({ role: 'snowWorker' })
            .select('firstName lastName workerProfile.totalJobsCompleted workerProfile.totalEarnings workerProfile.averageRating')
            .sort({ 'workerProfile.totalJobsCompleted': -1 })
            .limit(5);

        res.json({
            success: true,
            stats: {
                users: {
                    total: totalUsers,
                    clients: totalClients,
                    workers: totalWorkers,
                    activeWorkers,
                },
                reservations: {
                    total: totalReservations,
                    completed: completedReservations,
                    cancelled: cancelledReservations,
                    pending: pendingReservations,
                    today: todayReservations,
                    thisMonth: monthlyReservations,
                    completionRate: totalReservations > 0
                        ? ((completedReservations / totalReservations) * 100).toFixed(1)
                        : 0,
                },
                revenue: {
                    total: revenueStats[0]?.totalRevenue || 0,
                    platformFeesGross: revenueStats[0]?.totalPlatformFees || 0,
                    stripeFees: revenueStats[0]?.totalStripeFees || 0,
                    platformFeesNet: (revenueStats[0]?.totalPlatformFees || 0) - (revenueStats[0]?.totalStripeFees || 0),
                    workerPayouts: revenueStats[0]?.totalWorkerPayouts || 0,
                    tips: revenueStats[0]?.totalTips || 0,
                    reservationCount: revenueStats[0]?.reservationCount || 0,
                    thisMonth: monthlyRevenueStats[0]?.revenue || 0,
                    monthlyPlatformFeesGross: monthlyRevenueStats[0]?.platformFees || 0,
                    monthlyStripeFees: monthlyRevenueStats[0]?.stripeFees || 0,
                    monthlyPlatformFeesNet: (monthlyRevenueStats[0]?.platformFees || 0) - (monthlyRevenueStats[0]?.stripeFees || 0),
                    monthlyTips: monthlyRevenueStats[0]?.tips || 0,
                },
                charts: {
                    dailyReservations,
                },
                topWorkers: topWorkers.map(w => ({
                    id: w._id,
                    name: `${w.firstName} ${w.lastName}`,
                    jobsCompleted: w.workerProfile?.totalJobsCompleted || 0,
                    totalEarnings: w.workerProfile?.totalEarnings || 0,
                    rating: w.workerProfile?.averageRating || 0,
                })),
                support: {
                    total: totalSupportRequests,
                    pending: pendingSupportRequests,
                    inProgress: inProgressSupportRequests,
                    resolved: resolvedSupportRequests,
                    closed: closedSupportRequests,
                    todayNew: todaySupportRequests,
                    avgResponseTimeHours: avgResponseTimeResult[0]
                        ? Math.round(avgResponseTimeResult[0].avgResponseTime / (1000 * 60 * 60))
                        : 0,
                },
            },
        });
    } catch (error) {
        console.error('Erreur dashboard admin:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

// --- Gestion des utilisateurs ---

/**
 * GET /api/admin/users
 * Liste tous les utilisateurs avec pagination, filtre par rôle et recherche textuelle.
 * @param {string} [req.query.role] - Filtrer par rôle (client, snowWorker, admin)
 * @param {string} [req.query.search] - Recherche par nom ou courriel
 * @param {string} [req.query.sortBy='createdAt'] - Champ de tri (whitelist sécurisée)
 */
router.get('/users', protect, adminOnly, async (req, res) => {
    try {
        const { page = 1, limit = 20, role, search, sortBy = 'createdAt', order = 'desc' } = req.query;

        const query = {};
        if (role && ['client', 'snowWorker', 'admin'].includes(role)) {
            query.role = role;
        }
        if (search) {
            // Échapper les caractères spéciaux pour éviter ReDoS
            const safeSearch = escapeRegex(search);
            query.$or = [
                { firstName: { $regex: safeSearch, $options: 'i' } },
                { lastName: { $regex: safeSearch, $options: 'i' } },
                { email: { $regex: safeSearch, $options: 'i' } },
                { phoneNumber: { $regex: safeSearch, $options: 'i' } },
            ];
        }

        const sortOrder = order === 'desc' ? -1 : 1;
        const skip = (parseInt(page) - 1) * parseInt(limit);
        // Valider le champ de tri contre la whitelist
        const safeSortBy = validateSortField(sortBy, ALLOWED_USER_SORT_FIELDS);

        const [users, total] = await Promise.all([
            User.find(query)
                .select('-password -resetPasswordToken -resetPasswordExpire')
                .sort({ [safeSortBy]: sortOrder })
                .skip(skip)
                .limit(parseInt(limit)),
            User.countDocuments(query),
        ]);

        res.json({
            success: true,
            users,
            pagination: {
                page: parseInt(page),
                limit: parseInt(limit),
                total,
                pages: Math.ceil(total / parseInt(limit)),
            },
        });
    } catch (error) {
        console.error('Erreur liste utilisateurs:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * GET /api/admin/users/:id
 * Retourne les détails complets d'un utilisateur (profil, véhicules, réservations récentes).
 */
router.get('/users/:id', protect, adminOnly, async (req, res) => {
    try {
        const user = await User.findById(req.params.id)
            .select('-password -resetPasswordToken -resetPasswordExpire');

        if (!user) {
            return res.status(404).json({
                success: false,
                message: 'Utilisateur non trouvé',
            });
        }

        // Stats supplémentaires si c'est un client
        let clientStats = null;
        if (user.role === 'client') {
            const reservations = await Reservation.find({ userId: user._id });
            clientStats = {
                totalReservations: reservations.length,
                completedReservations: reservations.filter(r => r.status === 'completed').length,
                cancelledReservations: reservations.filter(r => r.status === 'cancelled').length,
                totalSpent: reservations
                    .filter(r => r.paymentStatus === 'paid')
                    .reduce((sum, r) => sum + r.totalPrice, 0),
            };
        }

        // Stats supplémentaires si c'est un worker
        let workerStats = null;
        if (user.role === 'snowWorker') {
            const jobs = await Reservation.find({ workerId: user._id });
            workerStats = {
                totalJobs: jobs.length,
                completedJobs: jobs.filter(r => r.status === 'completed').length,
                cancelledJobs: jobs.filter(r => r.status === 'cancelled' && r.cancelledBy === 'worker').length,
                averageRating: user.workerProfile?.averageRating || 0,
                totalEarnings: user.workerProfile?.totalEarnings || 0,
            };
        }

        res.json({
            success: true,
            user,
            clientStats,
            workerStats,
        });
    } catch (error) {
        console.error('Erreur détails utilisateur:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * PATCH /api/admin/users/:id
 * Modifie les champs autorisés d'un utilisateur (whitelist sécurisée).
 */
router.patch('/users/:id', protect, adminOnly, async (req, res) => {
    try {
        const { isActive, role, ...updateData } = req.body;

        // Un admin ne se retire pas son propre acces
        if (req.params.id === String(req.user.id) && (isActive === false || (role && role !== req.user.role))) {
            return res.status(400).json({
                success: false,
                message: 'Vous ne pouvez pas changer votre propre rôle ni désactiver votre compte.',
            });
        }

        const user = await User.findById(req.params.id);
        if (!user) {
            return res.status(404).json({
                success: false,
                message: 'Utilisateur non trouvé',
            });
        }

        // Mettre à jour les champs autorisés
        if (typeof isActive === 'boolean') user.isActive = isActive;
        if (role && ['client', 'snowWorker', 'admin'].includes(role)) user.role = role;

        // Seulement mettre à jour les champs dans la whitelist (évite injection de champs sensibles)
        for (const field of ALLOWED_USER_UPDATE_FIELDS) {
            if (updateData[field] !== undefined) {
                user[field] = updateData[field];
            }
        }
        await user.save();

        res.json({
            success: true,
            message: 'Utilisateur mis à jour',
            user,
        });
    } catch (error) {
        console.error('Erreur modification utilisateur:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * POST /api/admin/users/:id/suspend
 * Suspend un utilisateur avec raison et durée optionnelle. Notifie l'utilisateur.
 * @param {string} req.body.reason - Raison de la suspension
 * @param {number} [req.body.durationDays] - Durée en jours (null = indéterminée)
 */
router.post('/users/:id/suspend', protect, adminOnly, async (req, res) => {
    try {
        const { reason, days = 7 } = req.body;

        if (req.params.id === String(req.user.id)) {
            return res.status(400).json({ success: false, message: 'Vous ne pouvez pas vous suspendre vous-même.' });
        }
        const duration = parseInt(days, 10);
        if (!Number.isInteger(duration) || duration < 1 || duration > 365) {
            return res.status(400).json({ success: false, message: 'La durée doit être entre 1 et 365 jours.' });
        }

        const user = await User.findById(req.params.id);
        if (!user) {
            return res.status(404).json({
                success: false,
                message: 'Utilisateur non trouvé',
            });
        }

        const suspendedUntil = new Date();
        suspendedUntil.setDate(suspendedUntil.getDate() + duration);

        // Set suspension at root level (for all users)
        user.isSuspended = true;
        user.suspendedUntil = suspendedUntil;
        user.suspensionReason = reason || 'Suspendu par un administrateur';
        user.isActive = false;

        // Also set in workerProfile if snowWorker (for backwards compatibility)
        if (user.role === 'snowWorker' && user.workerProfile) {
            user.workerProfile.isSuspended = true;
            user.workerProfile.suspendedUntil = suspendedUntil;
            user.workerProfile.suspensionReason = reason || 'Suspendu par un administrateur';
            user.workerProfile.isAvailable = false; // Disable availability
        }
        await user.save();

        // Notifier l'utilisateur
        await Notification.createNotification({
            userId: user._id,
            type: 'systemNotification',
            title: 'Compte suspendu',
            message: `Votre compte a été suspendu jusqu'au ${suspendedUntil.toLocaleDateString('fr-CA')}. Raison: ${reason || 'Non spécifiée'}`,
            priority: 'urgent',
        });

        // Ses travaux ne doivent pas rester bloques : il n'a plus acces a l'app
        const jobs = { released: 0, started: 0, activeReservations: 0 };
        if (user.role === 'snowWorker') {
            const accepted = await Reservation.find({ workerId: user._id, status: { $in: ['assigned', 'enRoute'] } });
            for (const job of accepted) {
                // Pas de points de fiabilite : c'est l'admin qui le retire
                const released = await releaseWorkerJob(job, user._id, 'Déneigeur suspendu par un administrateur')
                    .catch((err) => { console.error('⚠️ Travail non libéré:', job._id, err.message); return null; });
                if (released) jobs.released += 1;
            }
            jobs.started = await Reservation.countDocuments({ workerId: user._id, status: 'inProgress' });
        } else {
            jobs.activeReservations = await Reservation.countDocuments({
                userId: user._id, status: { $in: ['pending', 'assigned', 'enRoute', 'inProgress'] },
            });
        }

        const details = [];
        if (jobs.released) details.push(`${jobs.released} travail(aux) accepté(s) libéré(s) pour d’autres déneigeurs ou remboursé(s)`);
        if (jobs.started) details.push(`${jobs.started} travail(aux) déjà commencé(s) à suivre`);
        if (jobs.activeReservations) details.push(`${jobs.activeReservations} réservation(s) payée(s) qui continuent`);

        res.json({
            success: true,
            message: `Utilisateur suspendu jusqu'au ${suspendedUntil.toLocaleDateString('fr-CA')}${details.length ? `. ${details.join(', ')}.` : ''}`,
            jobs,
            user,
        });
    } catch (error) {
        console.error('Erreur suspension utilisateur:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * POST /api/admin/users/:id/unsuspend
 * Lève la suspension d'un utilisateur et le notifie.
 */
router.post('/users/:id/unsuspend', protect, adminOnly, async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user) {
            return res.status(404).json({
                success: false,
                message: 'Utilisateur non trouvé',
            });
        }

        // Clear suspension at root level (for all users)
        user.isSuspended = false;
        user.suspendedUntil = null;
        user.suspensionReason = null;
        user.isActive = true;

        // Also clear in workerProfile if snowWorker (for backwards compatibility)
        if (user.role === 'snowWorker' && user.workerProfile) {
            user.workerProfile.isSuspended = false;
            user.workerProfile.suspendedUntil = null;
            user.workerProfile.suspensionReason = null;
        }
        await user.save();

        // Notifier l'utilisateur
        await Notification.createNotification({
            userId: user._id,
            type: 'systemNotification',
            title: 'Suspension levée',
            message: 'Votre compte a été réactivé. Vous pouvez reprendre vos activités.',
            priority: 'high',
        });

        res.json({
            success: true,
            message: 'Suspension levée',
            user,
        });
    } catch (error) {
        console.error('Erreur lever suspension:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

// --- Gestion des réservations ---

/**
 * GET /api/admin/reservations
 * Liste toutes les réservations avec pagination, filtres et recherche.
 * @param {string} [req.query.status] - Filtrer par statut
 * @param {string} [req.query.paymentStatus] - Filtrer par statut de paiement
 * @param {string} [req.query.search] - Recherche par nom de client/déneigeur
 */
router.get('/reservations', protect, adminOnly, async (req, res) => {
    try {
        const {
            page = 1,
            limit = 20,
            status,
            startDate,
            endDate,
            sortBy = 'createdAt',
            order = 'desc'
        } = req.query;

        const query = {};
        // Valider le status contre les valeurs autorisées
        const validStatuses = ['pending', 'assigned', 'inProgress', 'completed', 'cancelled'];
        if (status && validStatuses.includes(status)) {
            query.status = status;
        }
        if (startDate || endDate) {
            query.departureTime = {};
            if (startDate) query.departureTime.$gte = new Date(startDate);
            if (endDate) query.departureTime.$lte = new Date(endDate);
        }

        const sortOrder = order === 'desc' ? -1 : 1;
        const skip = (parseInt(page) - 1) * parseInt(limit);
        // Valider le champ de tri contre la whitelist
        const safeSortBy = validateSortField(sortBy, ALLOWED_RESERVATION_SORT_FIELDS);

        const [reservations, total] = await Promise.all([
            Reservation.find(query)
                .populate('userId', 'firstName lastName email phoneNumber')
                .populate('workerId', 'firstName lastName phoneNumber')
                .populate('vehicle')
                .sort({ [safeSortBy]: sortOrder })
                .skip(skip)
                .limit(parseInt(limit)),
            Reservation.countDocuments(query),
        ]);

        res.json({
            success: true,
            reservations,
            pagination: {
                page: parseInt(page),
                limit: parseInt(limit),
                total,
                pages: Math.ceil(total / parseInt(limit)),
            },
        });
    } catch (error) {
        console.error('Erreur liste réservations:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * GET /api/admin/reservations/:id
 * Retourne les détails complets d'une réservation (client, déneigeur, véhicule, paiement).
 */
router.get('/reservations/:id', protect, adminOnly, async (req, res) => {
    try {
        const reservation = await Reservation.findById(req.params.id)
            .populate('userId', 'firstName lastName email phoneNumber')
            .populate('workerId', 'firstName lastName phoneNumber workerProfile')
            .populate('vehicle')
            .populate('parkingSpot');

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        res.json({
            success: true,
            reservation,
        });
    } catch (error) {
        console.error('Erreur détails réservation:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * PATCH /api/admin/reservations/:id
 * Modifie une réservation (surcharge admin : statut, paiement, déneigeur, etc.).
 */
router.patch('/reservations/:id', protect, adminOnly, async (req, res) => {
    try {
        // Whitelist des champs modifiables pour les réservations. Pas le
        // statut : "terminee" sans versement ou "annulee" sans remboursement
        // casseraient l'argent ; passer par le remboursement ou les litiges.
        const allowedFields = ['workerNotes', 'adminNotes', 'priority'];
        const updateData = {};

        for (const field of allowedFields) {
            if (req.body[field] !== undefined) {
                updateData[field] = req.body[field];
            }
        }

        const reservation = await Reservation.findByIdAndUpdate(
            req.params.id,
            updateData,
            { new: true, runValidators: true }
        )
            .populate('userId', 'firstName lastName email')
            .populate('workerId', 'firstName lastName');

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        res.json({
            success: true,
            message: 'Réservation mise à jour',
            reservation,
        });
    } catch (error) {
        console.error('Erreur modification réservation:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * POST /api/admin/reservations/:id/refund
 * Rembourse manuellement une réservation via Stripe (complet ou partiel).
 * @param {number} [req.body.amount] - Montant du remboursement (partiel). Omis = remboursement total.
 * @param {string} [req.body.reason] - Raison du remboursement
 */
router.post('/reservations/:id/refund', protect, adminOnly, async (req, res) => {
    try {
        const { amount, reason } = req.body;
        const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

        const reservation = await Reservation.findById(req.params.id);
        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        if (!reservation.paymentIntentId) {
            return res.status(400).json({
                success: false,
                message: 'Aucun paiement Stripe associé',
            });
        }

        // Calculer le montant maximum remboursable. Apres une annulation, les
        // frais retenus ont deja paye la compensation du deneigeur : ils ne
        // se remboursent pas (seul le reste du prix est du au client)
        const alreadyRefunded = reservation.refundAmount || 0;
        const retainedFee = reservation.status === 'cancelled' && reservation.cancellationFee?.charged
            ? (reservation.cancellationFee.amount || 0) : 0;
        const maxRefundable = Math.round((reservation.totalPrice - retainedFee - alreadyRefunded) * 100) / 100;

        // Validation du montant de remboursement avec vérification NaN
        const parsedAmount = amount ? parseFloat(amount) : maxRefundable;

        if (isNaN(parsedAmount) || !Number.isFinite(parsedAmount)) {
            return res.status(400).json({
                success: false,
                message: 'Le montant de remboursement doit être un nombre valide',
            });
        }

        const refundAmount = parsedAmount;

        if (refundAmount <= 0) {
            return res.status(400).json({
                success: false,
                message: 'Le montant du remboursement doit être supérieur à 0',
            });
        }

        if (refundAmount > maxRefundable) {
            return res.status(400).json({
                success: false,
                message: `Le montant demandé (${refundAmount.toFixed(2)}$) dépasse le maximum remboursable (${maxRefundable.toFixed(2)}$)`,
            });
        }

        if (maxRefundable <= 0) {
            return res.status(400).json({
                success: false,
                message: 'Cette réservation a déjà été entièrement remboursée',
            });
        }

        // Un seul remboursement a la fois (double clic, deux admins) : verrou
        // pose seulement si rien n'a ete rembourse entre-temps
        const lockedAt = new Date();
        const locked = await Reservation.findOneAndUpdate(
            {
                _id: reservation._id,
                refundAmount: alreadyRefunded === 0 ? { $in: [0, null] } : alreadyRefunded,
                $or: [
                    { adminRefundLockedAt: null },
                    { adminRefundLockedAt: { $lt: new Date(lockedAt.getTime() - 2 * 60 * 1000) } },
                ],
            },
            { $set: { adminRefundLockedAt: lockedAt } },
        );
        if (!locked) {
            return res.status(409).json({
                success: false,
                code: 'REFUND_IN_PROGRESS',
                message: 'Un remboursement vient d’être fait ou est en cours pour cette réservation. Rafraîchissez la page.',
            });
        }

        let refund;
        try {
            refund = await stripe.refunds.create({
                payment_intent: reservation.paymentIntentId,
                amount: Math.round(refundAmount * 100),
                reason: 'requested_by_customer',
                metadata: {
                    adminId: req.user.id,
                    adminReason: reason || 'Admin refund',
                },
            }, { idempotencyKey: `admin_refund_${reservation._id}_${lockedAt.getTime()}` });
        } catch (stripeError) {
            await Reservation.updateOne({ _id: reservation._id }, { $set: { adminRefundLockedAt: null } });
            throw stripeError;
        }

        // Statut sur le total rembourse, pas sur ce seul remboursement
        const totalRefunded = Math.round((alreadyRefunded + refundAmount) * 100) / 100;
        reservation.refundAmount = totalRefunded;
        reservation.refundedAt = new Date();
        reservation.paymentStatus = totalRefunded >= reservation.totalPrice - 0.005 ? 'refunded' : 'partially_refunded';
        // Le document a ete lu avant le verrou (deja null en memoire) :
        // forcer l'ecriture pour liberer le verrou
        reservation.adminRefundLockedAt = null;
        reservation.markModified('adminRefundLockedAt');
        await reservation.save();

        // Le deneigeur perd sa part (75 %) du montant rembourse, comme apres
        // un litige perdu : virement annule ou versement en attente reduit.
        // Pas apres une annulation : il n'a touche que la compensation payee
        // par les frais, qui ne sont pas rembourses.
        let workerShareRecovered = 0;
        if (reservation.workerId && reservation.status !== 'cancelled') {
            const recovery = await recoverWorkerShare(
                reservation, refundAmount, `Remboursement admin : ${reason || 'sans motif'}`);
            workerShareRecovered = recovery.recovered;
            if (recovery.error) console.error('[admin refund] Part du déneigeur non reprise:', recovery.error);
        }

        res.json({
            success: true,
            workerShareRecovered,
            message: `Remboursement de ${refundAmount.toFixed(2)}$ effectué`,
            refund: {
                id: refund.id,
                amount: refundAmount,
                status: refund.status,
            },
        });
    } catch (error) {
        console.error('Erreur remboursement:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

// --- Gestion des déneigeurs ---

/**
 * GET /api/admin/workers
 * Liste tous les déneigeurs avec filtres de disponibilité et suspension.
 */
router.get('/workers', protect, adminOnly, async (req, res) => {
    try {
        const { available, suspended } = req.query;

        const query = { role: 'snowWorker' };
        if (available === 'true') query['workerProfile.isAvailable'] = true;
        if (available === 'false') query['workerProfile.isAvailable'] = false;
        if (suspended === 'true') query['workerProfile.isSuspended'] = true;
        if (suspended === 'false') query['workerProfile.isSuspended'] = { $ne: true };

        const workers = await User.find(query)
            .select('-password')
            .sort({ 'workerProfile.totalJobsCompleted': -1 });

        res.json({
            success: true,
            workers,
            count: workers.length,
        });
    } catch (error) {
        console.error('Erreur liste workers:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * GET /api/admin/workers/:id/jobs
 * Retourne l'historique des jobs d'un déneigeur avec pagination.
 */
router.get('/workers/:id/jobs', protect, adminOnly, async (req, res) => {
    try {
        const { page = 1, limit = 20 } = req.query;
        const skip = (parseInt(page) - 1) * parseInt(limit);

        const [jobs, total] = await Promise.all([
            Reservation.find({ workerId: req.params.id })
                .populate('userId', 'firstName lastName')
                .populate('vehicle')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(parseInt(limit)),
            Reservation.countDocuments({ workerId: req.params.id }),
        ]);

        res.json({
            success: true,
            jobs,
            pagination: {
                page: parseInt(page),
                limit: parseInt(limit),
                total,
                pages: Math.ceil(total / parseInt(limit)),
            },
        });
    } catch (error) {
        console.error('Erreur historique jobs:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

// --- Notifications administrateur ---

/**
 * POST /api/admin/notifications/broadcast
 * Diffuse une notification à tous les utilisateurs ou à un groupe ciblé par rôle.
 * @param {string} req.body.title - Titre de la notification
 * @param {string} req.body.message - Contenu du message
 * @param {string} [req.body.targetRole] - Rôle cible (client, snowWorker)
 */
router.post('/notifications/broadcast', protect, adminOnly, async (req, res) => {
    try {
        const { title, message, priority = 'normal', targetRole } = req.body;

        if (!title || !message) {
            return res.status(400).json({
                success: false,
                message: 'Titre et message requis',
            });
        }
        if (targetRole && !['client', 'snowWorker'].includes(targetRole)) {
            return res.status(400).json({ success: false, message: 'Destinataires invalides' });
        }

        // Clients et deneigeurs non suspendus (pas les admins)
        const users = await User.find({
            role: targetRole || { $in: ['client', 'snowWorker'] },
            isSuspended: { $ne: true },
        }).select('_id');

        // Vraie notification : enregistree ET envoyee en push (selon le
        // reglage de chacun), par petits groupes
        let sent = 0;
        for (let i = 0; i < users.length; i += 20) {
            const batch = users.slice(i, i + 20);
            const results = await Promise.allSettled(batch.map((user) => Notification.createNotification({
                userId: user._id,
                type: 'systemNotification',
                title,
                message,
                priority,
            })));
            sent += results.filter((r) => r.status === 'fulfilled').length;
        }

        res.json({
            success: true,
            message: `Annonce envoyée à ${sent} utilisateur(s)`,
            count: sent,
        });
    } catch (error) {
        console.error('Erreur broadcast notification:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * POST /api/admin/notifications/test
 * Envoie une notification test à un utilisateur via FCM et base de données.
 * @param {string} req.body.userId - ID de l'utilisateur cible
 * @param {string} [req.body.title] - Titre de la notification
 * @param {string} [req.body.message] - Contenu du message
 */
router.post('/notifications/test', protect, adminOnly, async (req, res) => {
    const { sendPushNotification, initializeFirebase } = require('../services/firebaseService');

    try {
        const { userId, email } = req.body;

        // Vérifier que Firebase est initialisé
        const firebaseApp = initializeFirebase();
        const firebaseStatus = firebaseApp ? 'initialized' : 'not_configured';

        // Trouver l'utilisateur
        let user;
        if (userId) {
            user = await User.findById(userId);
        } else if (email) {
            user = await User.findOne({ email: email.toLowerCase() });
        } else {
            // Si aucun paramètre, envoyer à l'admin qui fait la requête
            user = await User.findById(req.user.id);
        }

        if (!user) {
            return res.status(404).json({
                success: false,
                message: 'Utilisateur non trouvé',
            });
        }

        // Envoyer directement la notification push pour avoir le résultat
        let fcmResult = null;
        if (user.fcmToken && firebaseApp) {
            fcmResult = await sendPushNotification(
                user.fcmToken,
                '🧪 Test Notification',
                `Ceci est un test de notification push envoyé à ${user.firstName} ${user.lastName}`,
                {
                    type: 'test',
                    timestamp: new Date().toISOString(),
                }
            );
        }

        // Créer aussi la notification en base
        const notification = await Notification.createNotification({
            userId: user._id,
            type: 'systemNotification',
            title: '🧪 Test Notification',
            message: `Ceci est un test de notification push envoyé à ${user.firstName} ${user.lastName}`,
            priority: 'high',
        });

        res.json({
            success: true,
            message: `Notification envoyée à ${user.email}`,
            notification: {
                id: notification._id,
                title: notification.title,
                message: notification.message,
            },
            firebase: {
                status: firebaseStatus,
                result: fcmResult,
            },
            user: {
                id: user._id,
                email: user.email,
                firstName: user.firstName,
                hasFcmToken: !!user.fcmToken,
                tokenPreview: user.fcmToken ? user.fcmToken.substring(0, 30) + '...' : null,
            },
        });
    } catch (error) {
        console.error('Erreur test notification:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
            error: process.env.NODE_ENV !== 'production' ? error.message : undefined,
        });
    }
});

/**
 * GET /api/admin/notifications/fcm-status
 * Retourne le statut FCM de tous les utilisateurs (tokens enregistrés, actifs).
 */
router.get('/notifications/fcm-status', protect, adminOnly, async (req, res) => {
    try {
        const users = await User.find({}, 'email firstName lastName role fcmToken notificationSettings createdAt')
            .sort({ createdAt: -1 })
            .lean();

        const stats = {
            total: users.length,
            withFcmToken: 0,
            withoutFcmToken: 0,
            byRole: {},
        };

        const usersWithToken = [];
        const usersWithoutToken = [];

        users.forEach(user => {
            const hasToken = !!user.fcmToken;
            if (hasToken) {
                stats.withFcmToken++;
                usersWithToken.push({
                    id: user._id,
                    email: user.email,
                    name: `${user.firstName} ${user.lastName}`,
                    role: user.role,
                    tokenPreview: user.fcmToken.substring(0, 20) + '...',
                    pushEnabled: user.notificationSettings?.pushEnabled !== false,
                });
            } else {
                stats.withoutFcmToken++;
                usersWithoutToken.push({
                    id: user._id,
                    email: user.email,
                    name: `${user.firstName} ${user.lastName}`,
                    role: user.role,
                });
            }

            // Stats par rôle
            if (!stats.byRole[user.role]) {
                stats.byRole[user.role] = { total: 0, withToken: 0 };
            }
            stats.byRole[user.role].total++;
            if (hasToken) stats.byRole[user.role].withToken++;
        });

        res.json({
            success: true,
            stats,
            usersWithToken,
            usersWithoutToken,
        });
    } catch (error) {
        console.error('Erreur FCM status:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

// --- Rapports ---

/**
 * GET /api/admin/reports/revenue
 * Génère un rapport de revenus par période (jour, semaine, mois, année).
 * Inclut les revenus totaux, la commission plateforme et les gains déneigeurs.
 * @param {string} [req.query.period='month'] - Période d'agrégation
 * @param {string} [req.query.startDate] - Date de début (ISO 8601)
 * @param {string} [req.query.endDate] - Date de fin (ISO 8601)
 */
router.get('/reports/revenue', protect, adminOnly, async (req, res) => {
    try {
        const { period = 'month', startDate, endDate } = req.query;

        // Rangee a la date du gain (fin du travail ou annulation), heure du Quebec
        let groupBy;
        switch (period) {
            case 'day':
                groupBy = { $dateToString: { format: '%Y-%m-%d', date: earnedAtExpr, timezone: 'America/Toronto' } };
                break;
            case 'week':
                groupBy = { $week: { date: earnedAtExpr, timezone: 'America/Toronto' } };
                break;
            case 'month':
            default:
                groupBy = { $dateToString: { format: '%Y-%m', date: earnedAtExpr, timezone: 'America/Toronto' } };
        }

        const report = await Reservation.aggregate([
            { $match: revenueMatch(startDate ? new Date(startDate) : null, endDate ? new Date(endDate) : null) },
            {
                $group: {
                    _id: groupBy,
                    totalRevenue: { $sum: keptExpr },
                    platformFees: { $sum: '$payout.platformFee' },
                    workerPayouts: { $sum: workerKeptExpr },
                    tips: { $sum: '$tipAmount' },
                    count: { $sum: 1 },
                },
            },
            { $sort: { _id: 1 } },
        ]);

        res.json({
            success: true,
            report,
            period,
        });
    } catch (error) {
        console.error('Erreur rapport revenus:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

// --- Gestion de la base de données ---

/**
 * GET /api/admin/database/stats
 * Retourne les statistiques de la base de données (nombre de documents par collection).
 */
router.get('/database/stats', protect, adminOnly, async (req, res) => {
    try {
        const stats = await getDatabaseStats();

        res.json({
            success: true,
            stats,
            retentionConfig: RETENTION_CONFIG,
        });
    } catch (error) {
        console.error('Erreur stats database:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * POST /api/admin/database/cleanup
 * Lance un nettoyage manuel de la base de données selon la configuration de rétention.
 */
router.post('/database/cleanup', protect, adminOnly, async (req, res) => {
    try {
        console.log(`🧹 Nettoyage manuel lancé par admin: ${req.user.id}`);

        const result = await runFullCleanup();

        res.json({
            success: result.success,
            message: `Nettoyage terminé: ${result.totalDeleted} éléments supprimés, ${result.totalUpdated} mis à jour`,
            result,
        });
    } catch (error) {
        console.error('Erreur nettoyage database:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * GET /api/admin/database/retention-config
 * Retourne la configuration de rétention des données (durées par type de document).
 */
router.get('/database/retention-config', protect, adminOnly, async (req, res) => {
    res.json({
        success: true,
        config: RETENTION_CONFIG,
        description: {
            readNotifications: `Notifications lues supprimées après ${RETENTION_CONFIG.readNotifications} jours`,
            unreadNotifications: `Notifications non lues supprimées après ${RETENTION_CONFIG.unreadNotifications} jours`,
            messagesAfterCompletion: `Messages supprimés ${RETENTION_CONFIG.messagesAfterCompletion} jours après fin de réservation`,
            completedReservationData: `Photos des réservations terminées supprimées après ${RETENTION_CONFIG.completedReservationData} jours`,
            cancelledReservationData: `Données des réservations annulées nettoyées après ${RETENTION_CONFIG.cancelledReservationData} jours`,
        },
    });
});

// --- Gestion des jobs expirés ---

const { processExpiredJobs, getExpiredJobsStats, findExpiredJobs, CONFIG: EXPIRED_JOBS_CONFIG } = require('../services/expiredJobsService');

/**
 * GET /api/admin/expired-jobs/stats
 * Retourne les statistiques des jobs expirés (compteurs, dernier traitement).
 */
router.get('/expired-jobs/stats', protect, adminOnly, async (req, res) => {
    try {
        const stats = await getExpiredJobsStats();
        res.json({
            success: true,
            stats,
            config: EXPIRED_JOBS_CONFIG,
        });
    } catch (error) {
        console.error('Erreur stats jobs expires:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la recuperation des stats',
        });
    }
});

/**
 * GET /api/admin/expired-jobs/list
 * Liste les jobs actuellement expirés (dépassement de deadline).
 */
router.get('/expired-jobs/list', protect, adminOnly, async (req, res) => {
    try {
        const expiredJobs = await findExpiredJobs();
        res.json({
            success: true,
            count: expiredJobs.length,
            jobs: expiredJobs.map(job => ({
                id: job._id,
                status: job.status,
                deadlineTime: job.deadlineTime,
                departureTime: job.departureTime,
                minutesOverdue: Math.floor((new Date() - job.deadlineTime) / (1000 * 60)),
                client: job.userId ? {
                    id: job.userId._id,
                    name: `${job.userId.firstName} ${job.userId.lastName}`,
                    email: job.userId.email,
                } : null,
                worker: job.workerId ? {
                    id: job.workerId._id,
                    name: `${job.workerId.firstName} ${job.workerId.lastName}`,
                    email: job.workerId.email,
                } : null,
                vehicle: job.vehicle ? {
                    brand: job.vehicle.brand,
                    model: job.vehicle.model,
                    licensePlate: job.vehicle.licensePlate,
                } : null,
            })),
        });
    } catch (error) {
        console.error('Erreur liste jobs expires:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la recuperation des jobs expires',
        });
    }
});

/**
 * POST /api/admin/expired-jobs/process
 * Déclenche manuellement le traitement des jobs expirés (annulation et notification).
 */
router.post('/expired-jobs/process', protect, adminOnly, async (req, res) => {
    try {
        console.log(`\n🔧 Traitement manuel des jobs expires declenche par admin ${req.user.email}`);
        const results = await processExpiredJobs();
        res.json({
            success: true,
            message: 'Traitement des jobs expires termine',
            results,
        });
    } catch (error) {
        console.error('Erreur traitement manuel:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors du traitement',
            error: error.message,
        });
    }
});

/**
 * GET /api/admin/workers/warnings
 * Liste les déneigeurs ayant des avertissements actifs (annulations excessives).
 */
router.get('/workers/warnings', protect, adminOnly, async (req, res) => {
    try {
        const workers = await User.find({
            role: 'snowWorker',
            'workerProfile.warningCount': { $gt: 0 },
        }).select('firstName lastName email workerProfile.warningCount workerProfile.isSuspended workerProfile.cancellationHistory');

        res.json({
            success: true,
            count: workers.length,
            workers: workers.map(w => ({
                id: w._id,
                name: `${w.firstName} ${w.lastName}`,
                email: w.email,
                warningCount: w.workerProfile?.warningCount || 0,
                isSuspended: w.workerProfile?.isSuspended || false,
                cancellationHistory: w.workerProfile?.cancellationHistory || [],
            })),
        });
    } catch (error) {
        console.error('Erreur liste workers warnings:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la recuperation',
        });
    }
});

/**
 * POST /api/admin/workers/:id/reset-warnings
 * Réinitialise les avertissements d'un déneigeur et le notifie.
 */
router.post('/workers/:id/reset-warnings', protect, adminOnly, async (req, res) => {
    try {
        const worker = await User.findById(req.params.id);

        if (!worker || worker.role !== 'snowWorker') {
            return res.status(404).json({
                success: false,
                message: 'Worker non trouve',
            });
        }

        worker.workerProfile.warningCount = 0;
        worker.workerProfile.isSuspended = false;
        worker.workerProfile.suspendedAt = null;
        worker.workerProfile.suspendedUntil = null;
        worker.workerProfile.suspensionReason = null;
        // Les points de fiabilite repartent de zero
        worker.workerProfile.incidentsResetAt = new Date();
        await worker.save();

        // Notifier le worker
        await Notification.createNotification({
            userId: worker._id,
            type: 'systemNotification',
            title: 'Avertissements reinitialises',
            message: 'Vos avertissements ont ete reinitialises par un administrateur. Votre compte est de nouveau actif.',
        });

        res.json({
            success: true,
            message: `Avertissements de ${worker.firstName} ${worker.lastName} reinitialises`,
        });
    } catch (error) {
        console.error('Erreur reset warnings:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la reinitialisation',
        });
    }
});

// --- Réconciliation financière Stripe ---

/**
 * GET /api/admin/finance/reconciliation
 * Compare les données locales avec Stripe pour détecter les écarts de paiement.
 * @param {string} [req.query.startDate] - Date de début
 * @param {string} [req.query.endDate] - Date de fin
 */
router.get('/finance/reconciliation', protect, adminOnly, async (req, res) => {
    try {
        const { startDate, endDate } = req.query;

        // Dates par defaut: 30 derniers jours
        const end = endDate ? new Date(endDate) : new Date();
        const start = startDate ? new Date(startDate) : new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);

        // 1. Donnees locales depuis la base de donnees
        const localStats = await Reservation.aggregate([
            {
                $match: {
                    status: 'completed',
                    paymentStatus: 'paid',
                    completedAt: { $gte: start, $lte: end },
                },
            },
            {
                $group: {
                    _id: null,
                    totalRevenue: { $sum: '$totalPrice' },
                    platformFees: { $sum: '$payout.platformFee' },
                    workerPayouts: { $sum: '$payout.workerAmount' },
                    stripeFees: { $sum: { $ifNull: ['$payout.stripeFee', 0] } },
                    tips: { $sum: '$tipAmount' },
                    count: { $sum: 1 },
                },
            },
        ]);

        // 2. Donnees Stripe - Balance et transactions
        let stripeData = {
            balance: null,
            charges: { total: 0, count: 0 },
            transfers: { total: 0, count: 0 },
            refunds: { total: 0, count: 0 },
            fees: 0,
        };

        try {
            // Solde Stripe actuel
            const balance = await stripe.balance.retrieve();
            stripeData.balance = {
                available: balance.available.reduce((sum, b) => sum + b.amount, 0) / 100,
                pending: balance.pending.reduce((sum, b) => sum + b.amount, 0) / 100,
                currency: 'CAD',
            };

            // Charges (paiements recus) dans la periode
            const charges = await stripe.charges.list({
                created: {
                    gte: Math.floor(start.getTime() / 1000),
                    lte: Math.floor(end.getTime() / 1000),
                },
                limit: 100,
            });

            for (const charge of charges.data) {
                if (charge.status === 'succeeded') {
                    stripeData.charges.total += charge.amount / 100;
                    stripeData.charges.count++;
                    // Frais Stripe
                    if (charge.balance_transaction) {
                        try {
                            const txn = await stripe.balanceTransactions.retrieve(charge.balance_transaction);
                            stripeData.fees += txn.fee / 100;
                        } catch (e) {
                            // Ignorer si impossible de recuperer
                        }
                    }
                }
            }

            // Transferts vers les workers
            const transfers = await stripe.transfers.list({
                created: {
                    gte: Math.floor(start.getTime() / 1000),
                    lte: Math.floor(end.getTime() / 1000),
                },
                limit: 100,
            });

            for (const transfer of transfers.data) {
                stripeData.transfers.total += transfer.amount / 100;
                stripeData.transfers.count++;
            }

            // Remboursements
            const refunds = await stripe.refunds.list({
                created: {
                    gte: Math.floor(start.getTime() / 1000),
                    lte: Math.floor(end.getTime() / 1000),
                },
                limit: 100,
            });

            for (const refund of refunds.data) {
                if (refund.status === 'succeeded') {
                    stripeData.refunds.total += refund.amount / 100;
                    stripeData.refunds.count++;
                }
            }

        } catch (stripeError) {
            console.error('Erreur Stripe API:', stripeError.message);
            stripeData.error = 'Impossible de recuperer les donnees Stripe';
        }

        // 3. Calculer les ecarts
        const local = localStats[0] || { totalRevenue: 0, platformFees: 0, workerPayouts: 0, stripeFees: 0, tips: 0, count: 0 };

        const discrepancies = {
            revenue: {
                local: local.totalRevenue,
                stripe: stripeData.charges.total,
                difference: stripeData.charges.total - local.totalRevenue,
                percentDiff: local.totalRevenue > 0
                    ? (((stripeData.charges.total - local.totalRevenue) / local.totalRevenue) * 100).toFixed(2)
                    : 0,
            },
            workerPayouts: {
                local: local.workerPayouts,
                stripe: stripeData.transfers.total,
                difference: stripeData.transfers.total - local.workerPayouts,
            },
            stripeFees: {
                local: local.stripeFees,
                stripe: stripeData.fees,
                difference: stripeData.fees - local.stripeFees,
            },
            transactionCount: {
                local: local.count,
                stripe: stripeData.charges.count,
                difference: stripeData.charges.count - local.count,
            },
        };

        // 4. Trouver les reservations potentiellement desynchronisees
        const problematicReservations = await Reservation.find({
            completedAt: { $gte: start, $lte: end },
            $or: [
                { status: 'completed', paymentStatus: { $ne: 'paid' } },
                { paymentIntentId: { $exists: true }, 'payout.status': 'pending' },
            ],
        }).select('_id totalPrice status paymentStatus paymentIntentId payout.status createdAt')
          .limit(20);

        res.json({
            success: true,
            period: {
                start: start.toISOString(),
                end: end.toISOString(),
            },
            localDatabase: {
                totalRevenue: local.totalRevenue,
                platformFeesGross: local.platformFees,
                platformFeesNet: local.platformFees - local.stripeFees,
                workerPayouts: local.workerPayouts,
                stripeFees: local.stripeFees,
                tips: local.tips,
                reservationCount: local.count,
            },
            stripe: {
                balance: stripeData.balance,
                chargesTotal: stripeData.charges.total,
                chargesCount: stripeData.charges.count,
                transfersTotal: stripeData.transfers.total,
                transfersCount: stripeData.transfers.count,
                refundsTotal: stripeData.refunds.total,
                refundsCount: stripeData.refunds.count,
                feesTotal: stripeData.fees,
                error: stripeData.error || null,
            },
            discrepancies,
            problematicReservations: problematicReservations.map(r => ({
                id: r._id,
                totalPrice: r.totalPrice,
                status: r.status,
                paymentStatus: r.paymentStatus,
                payoutStatus: r.payout?.status,
                paymentIntentId: r.paymentIntentId,
                createdAt: r.createdAt,
            })),
            recommendations: generateReconciliationRecommendations(discrepancies, problematicReservations.length),
        });
    } catch (error) {
        console.error('Erreur reconciliation:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la reconciliation',
        });
    }
});

/**
 * Genere des recommandations basees sur les ecarts detectes
 */
function generateReconciliationRecommendations(discrepancies, problematicCount) {
    const recommendations = [];

    if (Math.abs(discrepancies.revenue.difference) > 10) {
        recommendations.push({
            type: 'warning',
            message: `Ecart de revenus de ${discrepancies.revenue.difference.toFixed(2)}$ detecte`,
            action: 'Verifier les webhooks Stripe et les reservations non synchronisees',
        });
    }

    if (Math.abs(discrepancies.transactionCount.difference) > 0) {
        recommendations.push({
            type: 'warning',
            message: `${Math.abs(discrepancies.transactionCount.difference)} transaction(s) non synchronisee(s)`,
            action: 'Executer une synchronisation manuelle des paiements',
        });
    }

    if (problematicCount > 0) {
        recommendations.push({
            type: 'action',
            message: `${problematicCount} reservation(s) avec statut de paiement suspect`,
            action: 'Examiner les reservations listees et corriger manuellement si necessaire',
        });
    }

    if (discrepancies.stripeFees.difference > 5) {
        recommendations.push({
            type: 'info',
            message: 'Les frais Stripe locaux different des frais reels',
            action: 'Mettre a jour le calcul des frais Stripe (actuellement estime a 2.9% + 0.30$)',
        });
    }

    if (recommendations.length === 0) {
        recommendations.push({
            type: 'success',
            message: 'Aucun ecart significatif detecte',
            action: 'Les donnees sont synchronisees',
        });
    }

    return recommendations;
}

/**
 * POST /api/admin/finance/sync-stripe
 * Synchronise les données locales avec Stripe (statuts de paiement, transferts).
 */
router.post('/finance/sync-stripe', protect, adminOnly, async (req, res) => {
    try {
        const { startDate, endDate } = req.body;

        // Dates par defaut: 30 derniers jours
        const end = endDate ? new Date(endDate) : new Date();
        const start = startDate ? new Date(startDate) : new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);

        const syncResults = {
            paymentsUpdated: 0,
            refundsRecorded: 0,
            transfersUpdated: 0,
            errors: [],
            details: [],
        };

        // 1. Synchroniser les paiements (PaymentIntents)
        try {
            const paymentIntents = await stripe.paymentIntents.list({
                created: {
                    gte: Math.floor(start.getTime() / 1000),
                    lte: Math.floor(end.getTime() / 1000),
                },
                limit: 100,
            });

            for (const pi of paymentIntents.data) {
                if (pi.status === 'succeeded' && pi.metadata?.reservationId) {
                    // Valider que reservationId est un ObjectId valide
                    const reservationId = pi.metadata.reservationId;
                    if (!mongoose.Types.ObjectId.isValid(reservationId)) {
                        continue; // Ignorer les IDs invalides (ex: "temp")
                    }
                    const reservation = await Reservation.findById(reservationId);

                    if (reservation && reservation.paymentStatus !== 'paid') {
                        reservation.paymentStatus = 'paid';
                        reservation.paymentIntentId = pi.id;
                        await reservation.save();

                        syncResults.paymentsUpdated++;
                        syncResults.details.push({
                            type: 'payment',
                            reservationId: reservation._id,
                            amount: pi.amount / 100,
                            message: `Paiement ${pi.id} synchronise`,
                        });
                    }
                }
            }
        } catch (error) {
            syncResults.errors.push(`Erreur sync paiements: ${error.message}`);
        }

        // 2. Synchroniser les remboursements
        try {
            const refunds = await stripe.refunds.list({
                created: {
                    gte: Math.floor(start.getTime() / 1000),
                    lte: Math.floor(end.getTime() / 1000),
                },
                limit: 100,
            });

            for (const refund of refunds.data) {
                if (refund.status === 'succeeded') {
                    // Trouver la reservation associee via le payment_intent
                    const reservation = await Reservation.findOne({
                        paymentIntentId: refund.payment_intent,
                        paymentStatus: { $ne: 'refunded' },
                    });

                    if (reservation) {
                        const refundAmount = refund.amount / 100;
                        const isFullRefund = refundAmount >= reservation.totalPrice * 0.95;

                        reservation.paymentStatus = isFullRefund ? 'refunded' : 'partially_refunded';
                        reservation.refundAmount = (reservation.refundAmount || 0) + refundAmount;
                        reservation.refundId = refund.id;
                        reservation.refundedAt = new Date(refund.created * 1000);
                        await reservation.save();

                        syncResults.refundsRecorded++;
                        syncResults.details.push({
                            type: 'refund',
                            reservationId: reservation._id,
                            amount: refundAmount,
                            message: `Remboursement ${refund.id} synchronise`,
                        });
                    }
                }
            }
        } catch (error) {
            syncResults.errors.push(`Erreur sync remboursements: ${error.message}`);
        }

        // 3. Synchroniser les transferts (payouts workers)
        try {
            const transfers = await stripe.transfers.list({
                created: {
                    gte: Math.floor(start.getTime() / 1000),
                    lte: Math.floor(end.getTime() / 1000),
                },
                limit: 100,
            });

            for (const transfer of transfers.data) {
                if (transfer.metadata?.reservationId) {
                    // Valider que reservationId est un ObjectId valide
                    const reservationId = transfer.metadata.reservationId;
                    if (!mongoose.Types.ObjectId.isValid(reservationId)) {
                        continue; // Ignorer les IDs invalides
                    }
                    const reservation = await Reservation.findById(reservationId);

                    if (reservation && reservation.payout?.status !== 'completed') {
                        reservation.payout = reservation.payout || {};
                        reservation.payout.status = 'completed';
                        reservation.payout.transferId = transfer.id;
                        reservation.payout.paidAt = new Date(transfer.created * 1000);
                        await reservation.save();

                        syncResults.transfersUpdated++;
                        syncResults.details.push({
                            type: 'transfer',
                            reservationId: reservation._id,
                            amount: transfer.amount / 100,
                            message: `Transfert ${transfer.id} synchronise`,
                        });
                    }
                }
            }
        } catch (error) {
            syncResults.errors.push(`Erreur sync transferts: ${error.message}`);
        }

        // 4. Corriger les reservations avec statut incoherent
        try {
            const problematicReservations = await Reservation.find({
                completedAt: { $gte: start, $lte: end },
                status: 'completed',
                paymentStatus: 'pending',
                paymentIntentId: { $exists: true, $ne: null },
            });

            for (const reservation of problematicReservations) {
                try {
                    const pi = await stripe.paymentIntents.retrieve(reservation.paymentIntentId);

                    if (pi.status === 'succeeded') {
                        reservation.paymentStatus = 'paid';
                        await reservation.save();

                        syncResults.paymentsUpdated++;
                        syncResults.details.push({
                            type: 'payment_fix',
                            reservationId: reservation._id,
                            amount: reservation.totalPrice,
                            message: `Statut paiement corrige pour ${reservation._id}`,
                        });
                    }
                } catch (piError) {
                    // PaymentIntent non trouve, ignorer
                }
            }
        } catch (error) {
            syncResults.errors.push(`Erreur correction statuts: ${error.message}`);
        }

        const totalUpdates = syncResults.paymentsUpdated + syncResults.refundsRecorded + syncResults.transfersUpdated;

        res.json({
            success: true,
            message: totalUpdates > 0
                ? `Synchronisation terminee: ${totalUpdates} mise(s) a jour effectuee(s)`
                : 'Aucune mise a jour necessaire - les donnees sont deja synchronisees',
            period: {
                start: start.toISOString(),
                end: end.toISOString(),
            },
            results: syncResults,
        });
    } catch (error) {
        console.error('Erreur sync-stripe:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la synchronisation avec Stripe',
        });
    }
});

/**
 * POST /api/admin/finance/cleanup-test-reservations
 * Supprime les réservations de test (complétées sans paiement réel).
 */
router.post('/finance/cleanup-test-reservations', protect, adminOnly, async (req, res) => {
    try {
        const { dryRun = true } = req.body;

        // Trouver les reservations de test
        const testReservations = await Reservation.find({
            status: 'completed',
            paymentStatus: 'pending',
            $or: [
                { paymentIntentId: { $exists: false } },
                { paymentIntentId: null }
            ]
        }).select('_id totalPrice status paymentStatus createdAt');

        const summary = {
            found: testReservations.length,
            totalAmount: testReservations.reduce((sum, r) => sum + (r.totalPrice || 0), 0),
            reservations: testReservations.map(r => ({
                id: r._id,
                totalPrice: r.totalPrice,
                createdAt: r.createdAt,
            })),
            deleted: 0,
            dryRun,
        };

        if (!dryRun && testReservations.length > 0) {
            const result = await Reservation.deleteMany({
                status: 'completed',
                paymentStatus: 'pending',
                $or: [
                    { paymentIntentId: { $exists: false } },
                    { paymentIntentId: null }
                ]
            });
            summary.deleted = result.deletedCount;
        }

        res.json({
            success: true,
            message: dryRun
                ? `${summary.found} reservation(s) de test trouvee(s). Utilisez dryRun: false pour supprimer.`
                : `${summary.deleted} reservation(s) de test supprimee(s)`,
            summary,
        });
    } catch (error) {
        console.error('Erreur cleanup:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors du nettoyage',
        });
    }
});

/**
 * POST /api/admin/finance/fix-payouts
 * Calcule et remplit les champs payout manquants pour les réservations payées.
 */
router.post('/finance/fix-payouts', protect, adminOnly, async (req, res) => {
    try {
        const { dryRun = true } = req.body;

        // Trouver les réservations payées avec payout.platformFee manquant ou à 0
        const reservationsToFix = await Reservation.find({
            status: 'completed',
            paymentStatus: 'paid',
            $or: [
                { 'payout.platformFee': { $exists: false } },
                { 'payout.platformFee': null },
                { 'payout.platformFee': 0 }
            ]
        }).select('_id totalPrice tipAmount payout paymentIntentId pricing');

        const summary = {
            found: reservationsToFix.length,
            fixed: 0,
            totalRevenue: 0,
            totalPlatformFees: 0,
            totalStripeFees: 0,
            totalWorkerPayouts: 0,
            details: []
        };

        const STRIPE_FEE_PERCENT = 0.029; // 2.9%
        const STRIPE_FEE_FIXED = 0.30; // $0.30

        for (const reservation of reservationsToFix) {
            const totalPrice = reservation.totalPrice || 0;
            const tipAmount = reservation.tipAmount || 0;

            // Calcul des frais
            // Commission + frais, et part du deneigeur (sans pourboire, hors taxes)
            const platformFee = platformFeeOf(reservation);
            const workerAmount = workerShareOf(reservation);
            const stripeFee = (totalPrice + tipAmount) * STRIPE_FEE_PERCENT + STRIPE_FEE_FIXED;

            summary.totalRevenue += totalPrice;
            summary.totalPlatformFees += platformFee;
            summary.totalStripeFees += stripeFee;
            summary.totalWorkerPayouts += workerAmount;

            summary.details.push({
                id: reservation._id,
                totalPrice,
                platformFee: Math.round(platformFee * 100) / 100,
                stripeFee: Math.round(stripeFee * 100) / 100,
                workerAmount: Math.round(workerAmount * 100) / 100
            });

            if (!dryRun) {
                await Reservation.findByIdAndUpdate(reservation._id, {
                    'payout.platformFee': Math.round(platformFee * 100) / 100,
                    'payout.workerAmount': Math.round(workerAmount * 100) / 100,
                    'payout.stripeFee': Math.round(stripeFee * 100) / 100,
                    'payout.currency': 'cad'
                });
                summary.fixed++;
            }
        }

        // Arrondir les totaux
        summary.totalRevenue = Math.round(summary.totalRevenue * 100) / 100;
        summary.totalPlatformFees = Math.round(summary.totalPlatformFees * 100) / 100;
        summary.totalStripeFees = Math.round(summary.totalStripeFees * 100) / 100;
        summary.totalWorkerPayouts = Math.round(summary.totalWorkerPayouts * 100) / 100;

        res.json({
            success: true,
            message: dryRun
                ? `${summary.found} reservation(s) a corriger. Utilisez dryRun: false pour appliquer.`
                : `${summary.fixed} reservation(s) corrigee(s)`,
            summary: dryRun ? summary : { found: summary.found, fixed: summary.fixed }
        });
    } catch (error) {
        console.error('Erreur fix-payouts:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la correction des payouts',
        });
    }
});

/**
 * POST /api/admin/finance/process-pending-payouts
 * Traite les versements en attente pour les réservations complétées et payées.
 * Crée les transferts Stripe Connect et met à jour les statistiques.
 */
router.post('/finance/process-pending-payouts', protect, adminOnly, async (req, res) => {
    try {
        const { dryRun = true } = req.body;

        // Parts, pourboires et compensations d'annulation restant a verser
        // (meme service et memes cles anti-doublon : jamais deux versements)
        const pendingPayouts = await Reservation.find(pendingPayoutsFilter())
            .populate('workerId', 'firstName lastName workerProfile.stripeConnectId');

        const summary = {
            found: pendingPayouts.length,
            processed: 0,
            succeeded: 0,
            failed: 0,
            noAccount: 0,
            details: [],
        };

        for (const reservation of pendingPayouts) {
            const worker = reservation.workerId;
            const jobDue = DUE_PAYOUT_STATUSES.includes(reservation.payout?.status);
            const tipDue = reservation.tipAmount > 0 && ['pending', 'failed'].includes(reservation.tipPayout?.status);
            // Annulation par le client : seule la compensation est due
            const jobAmount = reservation.status === 'cancelled'
                ? (reservation.payout?.workerAmount || 0)
                : workerShareOf(reservation);
            const detail = {
                reservationId: reservation._id,
                workerName: worker ? `${worker.firstName} ${worker.lastName}` : 'N/A',
                amount: Math.round(((jobDue ? jobAmount : 0) + (tipDue ? reservation.tipAmount : 0)) * 100) / 100,
                currentStatus: reservation.payout?.status,
                hasStripeConnect: !!worker?.workerProfile?.stripeConnectId,
            };

            if (!worker?.workerProfile?.stripeConnectId) {
                detail.result = 'no_account';
                summary.noAccount++;
            } else if (!dryRun) {
                const job = jobDue ? await payoutReservation(reservation, worker) : { status: 'already_done' };
                const tip = tipDue ? await payoutTip(reservation, worker) : { status: 'already_done' };
                const failed = [job, tip].find((r) => r.status === 'failed');
                if (failed) {
                    detail.result = 'failed';
                    detail.error = failed.error;
                    summary.failed++;
                } else {
                    detail.result = 'success';
                    detail.transferId = job.transferId || tip.transferId;
                    summary.succeeded++;
                }
                summary.processed++;
            } else {
                detail.result = 'would_process';
            }

            summary.details.push(detail);
        }

        res.json({
            success: true,
            message: dryRun
                ? `${summary.found} payout(s) en attente trouve(s). ${summary.noAccount} sans compte Stripe. Utilisez dryRun: false pour traiter.`
                : `${summary.processed} payout(s) traite(s): ${summary.succeeded} reussi(s), ${summary.failed} echoue(s)`,
            summary,
        });
    } catch (error) {
        console.error('Erreur traitement versements:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

// --- Gestion de la vérification d'identité ---

/**
 * GET /api/admin/verifications
 * Liste les vérifications d'identité des déneigeurs avec filtres et pagination.
 * @param {string} [req.query.status] - Filtrer par statut (pending, approved, rejected)
 * @param {string} [req.query.search] - Recherche par nom
 */
router.get('/verifications', protect, adminOnly, async (req, res) => {
    try {
        const { status, search, page = 1, limit = 20 } = req.query;
        const skip = (parseInt(page) - 1) * parseInt(limit);

        // Build query
        const query = { role: 'snowWorker' };

        if (status && status !== 'all') {
            query['workerProfile.identityVerification.status'] = status;
        }

        if (search) {
            const searchRegex = new RegExp(escapeRegex(search), 'i');
            query.$or = [
                { firstName: searchRegex },
                { lastName: searchRegex },
                { email: searchRegex },
            ];
        }

        // Get verifications
        const workers = await User.find(query)
            .select('firstName lastName email phoneNumber photoUrl workerProfile.identityVerification createdAt')
            .sort({ 'workerProfile.identityVerification.submittedAt': -1 })
            .skip(skip)
            .limit(parseInt(limit));

        const total = await User.countDocuments(query);

        // Format response
        const verifications = workers.map(worker => ({
            userId: worker._id,
            name: `${worker.firstName} ${worker.lastName}`,
            email: worker.email,
            phone: worker.phoneNumber,
            photoUrl: worker.photoUrl,
            verification: {
                status: worker.workerProfile?.identityVerification?.status || 'not_submitted',
                submittedAt: worker.workerProfile?.identityVerification?.submittedAt,
                documents: worker.workerProfile?.identityVerification?.documents ? {
                    idFront: worker.workerProfile.identityVerification.documents.idFront?.url ? {
                        url: documentUrl(worker.workerProfile.identityVerification.documents.idFront),
                    } : null,
                    idBack: worker.workerProfile.identityVerification.documents.idBack?.url ? {
                        url: documentUrl(worker.workerProfile.identityVerification.documents.idBack),
                    } : null,
                    selfie: worker.workerProfile.identityVerification.documents.selfie?.url ? {
                        url: documentUrl(worker.workerProfile.identityVerification.documents.selfie),
                    } : null,
                } : null,
                aiAnalysis: worker.workerProfile?.identityVerification?.aiAnalysis ? {
                    overallScore: worker.workerProfile.identityVerification.aiAnalysis.overallScore,
                    faceMatchScore: worker.workerProfile.identityVerification.aiAnalysis.faceMatchScore,
                    documentAuthenticityScore: worker.workerProfile.identityVerification.aiAnalysis.documentAuthenticityScore,
                    livenessScore: worker.workerProfile.identityVerification.aiAnalysis.livenessScore,
                    issues: worker.workerProfile.identityVerification.aiAnalysis.issues,
                    extractedData: worker.workerProfile.identityVerification.aiAnalysis.extractedData,
                } : null,
                decision: worker.workerProfile?.identityVerification?.decision,
                attemptsCount: worker.workerProfile?.identityVerification?.attemptsCount || 0,
            },
            createdAt: worker.createdAt,
        }));

        res.json({
            success: true,
            data: {
                verifications,
                pagination: {
                    page: parseInt(page),
                    limit: parseInt(limit),
                    total,
                    totalPages: Math.ceil(total / parseInt(limit)),
                },
            },
        });
    } catch (error) {
        console.error('Error getting verifications:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * GET /api/admin/verifications/stats
 * Retourne les statistiques de vérification d'identité (compteurs par statut).
 */
router.get('/verifications/stats', protect, adminOnly, async (req, res) => {
    try {
        const stats = await identityVerificationService.getVerificationStats();

        res.json({
            success: true,
            data: stats,
        });
    } catch (error) {
        console.error('Error getting verification stats:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * GET /api/admin/verifications/:userId
 * Retourne les détails de vérification d'identité d'un déneigeur (photos, résultats IA).
 */
router.get('/verifications/:userId', protect, adminOnly, async (req, res) => {
    try {
        const { userId } = req.params;

        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(400).json({
                success: false,
                message: 'ID utilisateur invalide',
            });
        }

        const worker = await User.findOne({ _id: userId, role: 'snowWorker' })
            .select('firstName lastName email phoneNumber photoUrl workerProfile.identityVerification workerProfile.totalJobsCompleted workerProfile.averageRating createdAt');

        if (!worker) {
            return res.status(404).json({
                success: false,
                message: 'Déneigeur non trouvé',
            });
        }

        const verification = worker.workerProfile?.identityVerification || {};

        res.json({
            success: true,
            data: {
                user: {
                    id: worker._id,
                    name: `${worker.firstName} ${worker.lastName}`,
                    email: worker.email,
                    phone: worker.phoneNumber,
                    photoUrl: worker.photoUrl,
                    totalJobsCompleted: worker.workerProfile?.totalJobsCompleted || 0,
                    averageRating: worker.workerProfile?.averageRating || 0,
                    createdAt: worker.createdAt,
                },
                verification: {
                    status: verification.status || 'not_submitted',
                    // Liens signes : les documents sont prives
                    documents: Object.fromEntries(['idFront', 'idBack', 'selfie']
                        .filter((k) => verification.documents?.[k]?.url)
                        .map((k) => [k, { ...verification.documents[k].toObject?.() ?? verification.documents[k], url: documentUrl(verification.documents[k]) }])),
                    aiAnalysis: verification.aiAnalysis || null,
                    decision: verification.decision || null,
                    submittedAt: verification.submittedAt,
                    verifiedAt: verification.verifiedAt,
                    expiresAt: verification.expiresAt,
                    attemptsCount: verification.attemptsCount || 0,
                },
            },
        });
    } catch (error) {
        console.error('Error getting verification details:', error);
        res.status(500).json({
            success: false,
            message: getErrorMessage(error),
        });
    }
});

/**
 * POST /api/admin/verifications/:userId/decision
 * Rend une décision sur une vérification d'identité (approuver ou rejeter).
 * @param {string} req.body.decision - Décision ('approved' ou 'rejected')
 * @param {string} [req.body.rejectionReason] - Raison du rejet
 */
router.post('/verifications/:userId/decision', protect, adminOnly, async (req, res) => {
    try {
        const { userId } = req.params;
        const { decision, reason, notes } = req.body;

        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(400).json({
                success: false,
                message: 'ID utilisateur invalide',
            });
        }

        if (!decision || !['approved', 'rejected'].includes(decision)) {
            return res.status(400).json({
                success: false,
                message: 'Décision invalide. Utilisez "approved" ou "rejected"',
            });
        }

        if (decision === 'rejected' && !reason) {
            return res.status(400).json({
                success: false,
                message: 'Une raison est requise pour un rejet',
            });
        }

        const result = await identityVerificationService.processAdminDecision(
            userId,
            req.user.id,
            decision,
            reason,
            notes
        );

        res.json({
            success: true,
            message: decision === 'approved'
                ? 'Vérification approuvée avec succès'
                : 'Vérification refusée',
            data: result,
        });
    } catch (error) {
        console.error('Error processing verification decision:', error);
        res.status(500).json({
            success: false,
            message: error.message || getErrorMessage(error),
        });
    }
});

/**
 * POST /api/admin/verifications/:userId/reanalyze
 * Relance l'analyse IA pour une vérification en attente.
 */
router.post('/verifications/:userId/reanalyze', protect, adminOnly, async (req, res) => {
    try {
        const { userId } = req.params;

        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(400).json({
                success: false,
                message: 'ID utilisateur invalide',
            });
        }

        // Check user exists and has pending verification with documents
        const worker = await User.findOne({ _id: userId, role: 'snowWorker' });
        if (!worker) {
            return res.status(404).json({
                success: false,
                message: 'Déneigeur non trouvé',
            });
        }

        const verification = worker.workerProfile?.identityVerification;
        if (!verification?.documents?.idFront?.url || !verification?.documents?.selfie?.url) {
            return res.status(400).json({
                success: false,
                message: 'Documents manquants. Le déneigeur doit d\'abord soumettre ses documents.',
            });
        }

        if (verification.status === 'approved') {
            return res.status(400).json({
                success: false,
                message: 'Cette vérification est déjà approuvée',
            });
        }

        // Trigger AI analysis
        console.log(`🔄 Admin ${req.user.id} triggered re-analysis for user ${userId}`);
        const result = await identityVerificationService.analyzeIdentityDocuments(userId);

        res.json({
            success: true,
            message: 'Analyse IA relancée avec succès',
            data: {
                status: result.status,
                recommendation: result.recommendation,
                overallScore: result.aiAnalysis?.overallScore,
            },
        });
    } catch (error) {
        console.error('Error re-analyzing verification:', error);
        res.status(500).json({
            success: false,
            message: error.message || getErrorMessage(error),
        });
    }
});

module.exports = router;
