/**
 * Routes pour les déneigeurs : disponibilité, localisation, jobs, statistiques, profil et vérification d'identité.
 * @module routes/workers
 */

const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { protect, authorize } = require('../middleware/auth');
const Reservation = require('../models/Reservation');
const User = require('../models/User');
const Notification = require('../models/Notification');
const { uploadFromBuffer, uploadPrivateFromBuffer } = require('../config/cloudinary');
const { FILE_UPLOAD, GEOLOCATION } = require('../config/constants');
const { logError, safeNotify } = require('../utils/errorHandler');
const { locationLimiter, uploadLimiter } = require('../middleware/rateLimiter');
const verificationRequired = require('../middleware/verificationRequired');
const {
    ACTIVE_JOB_STATUSES,
    isWorkerSuspended,
    openJobQuery,
    workerHasRequiredEquipment,
} = require('../services/dispatchService');
const { payoutReservation } = require('../services/payoutService');
const { workerShareOf, workerShareExpr } = require('../services/pricingService');
const identityVerificationService = require('../services/identityVerificationService');

// Configure multer with memory storage for Cloudinary uploads
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: FILE_UPLOAD.MAX_FILE_SIZE,
    },
    fileFilter: function (req, file, cb) {
        // Accept only images
        if (file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            cb(new Error('Seules les images sont acceptées'), false);
        }
    }
});

// Configure multer for profile photo uploads (also using Cloudinary)
const profileUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024, // 5MB max for profile photos
    },
    fileFilter: function (req, file, cb) {
        if (file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            cb(new Error('Seules les images sont acceptées'), false);
        }
    }
});

// --- Règles d'attribution ---

/** Travaux acceptes en meme temps : bornes du reglage du profil. */
const MIN_ACTIVE_JOBS = 1;
const MAX_ACTIVE_JOBS = 5;

const SUSPENDED_MESSAGE = 'Votre compte déneigeur est suspendu. Contactez le support pour le rétablir.';

// --- Disponibilité et localisation ---

/**
 * PATCH /api/workers/availability
 * Active ou désactive la disponibilité du déneigeur.
 * @param {boolean} req.body.isAvailable - Statut de disponibilité
 */
router.patch('/availability', protect, authorize('snowWorker'), verificationRequired, async (req, res) => {
    try {
        const { isAvailable } = req.body;

        if (isAvailable && isWorkerSuspended(req.user)) {
            return res.status(403).json({
                success: false,
                code: 'WORKER_SUSPENDED',
                message: SUSPENDED_MESSAGE,
            });
        }

        const user = await User.findByIdAndUpdate(
            req.user.id,
            { 'workerProfile.isAvailable': isAvailable },
            { new: true }
        );

        console.log(`👷 Worker ${user.firstName} is now ${isAvailable ? 'AVAILABLE' : 'UNAVAILABLE'}`);

        res.json({
            success: true,
            message: isAvailable ? 'Vous êtes maintenant disponible' : 'Vous êtes maintenant indisponible',
            isAvailable: user.workerProfile.isAvailable,
        });
    } catch (error) {
        console.error('Error toggling availability:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la mise à jour de la disponibilité',
        });
    }
});

/**
 * PUT /api/workers/location
 * Met à jour la position GPS du déneigeur (format GeoJSON).
 * @param {number} req.body.latitude - Latitude
 * @param {number} req.body.longitude - Longitude
 */
router.put('/location', protect, authorize('snowWorker'), locationLimiter, async (req, res) => {
    try {
        const latitude = Number(req.body.latitude);
        const longitude = Number(req.body.longitude);

        // 0 est une coordonnee valide ; du texte ou des valeurs hors limites non
        if (req.body.latitude == null || req.body.longitude == null
            || !Number.isFinite(latitude) || !Number.isFinite(longitude)
            || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
            return res.status(400).json({
                success: false,
                message: 'Latitude et longitude valides sont requises',
            });
        }

        const user = await User.findByIdAndUpdate(
            req.user.id,
            {
                'workerProfile.currentLocation': {
                    type: 'Point',
                    coordinates: [longitude, latitude], // GeoJSON format: [lng, lat]
                },
            },
            { new: true }
        );

        res.json({
            success: true,
            message: 'Position mise à jour',
            location: user.workerProfile.currentLocation,
        });
    } catch (error) {
        console.error('Error updating location:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la mise à jour de la position',
        });
    }
});

// --- Découverte et gestion des jobs ---

// Meme regle que le modele : une seule source pour l'equipement requis.
const computeRequiredEquipment = (reservation) => Reservation.computeRequiredEquipment(reservation);

/**
 * GET /api/workers/available-jobs
 * Retourne les jobs disponibles proches du déneigeur, filtrés par équipement.
 * Utilise la recherche géospatiale ($geoNear) avec repli sur recherche globale.
 * @param {number} req.query.lat - Latitude du déneigeur
 * @param {number} req.query.lng - Longitude du déneigeur
 * @param {number} [req.query.radiusKm=50] - Rayon de recherche en km
 * @param {string} [req.query.filterByEquipment='true'] - Filtrer par équipement
 */
router.get('/available-jobs', protect, authorize('snowWorker'), verificationRequired, async (req, res) => {
    try {
        const { lat, lng, radiusKm = GEOLOCATION.DEFAULT_SEARCH_RADIUS_KM, filterByEquipment = 'true' } = req.query;

        console.log(`🔍 Available jobs request from worker ${req.user.firstName}: lat=${lat}, lng=${lng}, radius=${radiusKm}km`);

        // Get worker's equipment list
        const workerEquipment = req.user.workerProfile?.equipmentList || [];

        // Hors ligne ou suspendu : aucun travail propose, meme si l'equipement correspond
        const suspended = isWorkerSuspended(req.user);
        if (!req.user.workerProfile?.isAvailable || suspended) {
            return res.json({
                success: true,
                count: 0,
                data: [],
                offline: true,
                suspended,
                hiddenByEquipment: { count: 0, missingEquipment: [] },
            });
        }

        if (!lat || !lng) {
            return res.status(400).json({
                success: false,
                message: 'Latitude et longitude sont requises',
            });
        }

        const latitude = parseFloat(lat);
        const longitude = parseFloat(lng);
        // Le rayon vient de l'app : borne pour ne jamais proposer toute la province
        const requested = parseFloat(radiusKm);
        const radius = Number.isFinite(requested) && requested > 0
            ? Math.min(requested, GEOLOCATION.MAX_SEARCH_RADIUS_KM)
            : GEOLOCATION.DEFAULT_SEARCH_RADIUS_KM;

        console.log(`📍 Searching jobs around [${longitude}, ${latitude}] within ${radius}km`);

        // Reservations ouvertes dans le rayon, departs des prochaines 24 h
        const now = new Date();
        const next24Hours = new Date(now.getTime() + 24 * 60 * 60 * 1000);

        let allReservations = [];
        try {
            allReservations = await Reservation.aggregate([
                {
                    $geoNear: {
                        near: {
                            type: 'Point',
                            coordinates: [longitude, latitude],
                        },
                        distanceField: 'distance',
                        maxDistance: radius * 1000, // Convert km to meters
                        query: {
                            ...openJobQuery(now),
                            departureTime: { $lte: next24Hours },
                        },
                        spherical: true,
                    },
                },
                {
                    $lookup: {
                        from: 'users',
                        localField: 'userId',
                        foreignField: '_id',
                        as: 'client',
                    },
                },
                {
                    $lookup: {
                        from: 'vehicles',
                        localField: 'vehicle',
                        foreignField: '_id',
                        as: 'vehicleInfo',
                    },
                },
                {
                    $unwind: { path: '$client', preserveNullAndEmptyArrays: true },
                },
                {
                    $unwind: { path: '$vehicleInfo', preserveNullAndEmptyArrays: true },
                },
                {
                    $addFields: {
                        distanceKm: { $divide: ['$distance', 1000] },
                        hoursUntilDeparture: {
                            $divide: [
                                { $subtract: ['$departureTime', now] },
                                1000 * 60 * 60,
                            ],
                        },
                    },
                },
            ]);
            console.log(`📊 GeoNear found ${allReservations.length} reservations`);
        } catch (geoErr) {
            // Pas de repli sur toutes les reservations : un deneigeur ne doit
            // jamais se voir proposer un travail hors de son rayon.
            console.error('⚠️ GeoNear query failed:', geoErr.message);
        }

        // Sort: soonest departure first, then by distance
        allReservations.sort((a, b) => {
            if (a.hoursUntilDeparture !== b.hoursUntilDeparture) {
                return a.hoursUntilDeparture - b.hoursUntilDeparture;
            }
            // Then by distance
            return (a.distanceKm || 0) - (b.distanceKm || 0);
        });

        // Compute required equipment for each reservation
        const reservationsWithEquipment = allReservations.map(r => ({
            ...r,
            // Recalcule : les reservations anciennes gardaient une regle perimee
            requiredEquipment: computeRequiredEquipment(r),
        }));

        // Filter by equipment if enabled
        const shouldFilter = filterByEquipment === 'true';
        const filteredReservations = shouldFilter
            ? reservationsWithEquipment.filter(r =>
                workerHasRequiredEquipment(workerEquipment, r.requiredEquipment))
            : reservationsWithEquipment;

        console.log(`🔧 Worker equipment: [${workerEquipment.join(', ')}]`);
        console.log(`📋 ${reservationsWithEquipment.length} total jobs, ${filteredReservations.length} compatible with worker equipment`);

        // Jobs masques faute d'equipement : l'app explique au deneigeur ce qui lui manque
        const hiddenReservations = shouldFilter
            ? reservationsWithEquipment.filter(r =>
                !workerHasRequiredEquipment(workerEquipment, r.requiredEquipment))
            : [];
        const missingEquipment = [...new Set(hiddenReservations.flatMap(r =>
            (r.requiredEquipment || []).filter(e => !workerEquipment.includes(e))))];

        // Format output
        const formattedReservations = filteredReservations.map(r => ({
            _id: r._id,
            departureTime: r.departureTime,
            deadlineTime: r.deadlineTime,
            status: r.status,
            serviceOptions: r.serviceOptions,
            snowDepthCm: r.snowDepthCm,
            totalPrice: r.totalPrice,
            // Prix du service : base de la part du deneigeur affichee par l'app
            pricing: r.pricing?.subtotal != null ? { subtotal: r.pricing.subtotal } : undefined,
            isPriority: r.isPriority,
            notes: r.notes,
            location: r.location,
            parkingSpotNumber: r.parkingSpotNumber,
            customLocation: r.customLocation,
            distanceKm: r.distanceKm,
            hoursUntilDeparture: r.hoursUntilDeparture,
            createdAt: r.createdAt,
            requiredEquipment: r.requiredEquipment,
            workerHasEquipment: workerHasRequiredEquipment(workerEquipment, r.requiredEquipment),
            // Avant acceptation : prenom seulement, ni telephone ni plaque
            // (ils sont fournis par /my-jobs une fois le travail accepte)
            client: r.client ? {
                _id: r.client._id,
                firstName: r.client.firstName,
                lastName: '',
            } : null,
            vehicle: r.vehicleInfo ? {
                _id: r.vehicleInfo._id,
                make: r.vehicleInfo.make,
                model: r.vehicleInfo.model,
                color: r.vehicleInfo.color,
                photoUrl: r.vehicleInfo.photoUrl,
            } : null,
        }));

        console.log(`📍 Found ${formattedReservations.length} available jobs within ${radius}km`);

        res.json({
            success: true,
            count: formattedReservations.length,
            data: formattedReservations,
            hiddenByEquipment: {
                count: hiddenReservations.length,
                missingEquipment,
            },
        });
    } catch (error) {
        console.error('Error fetching available jobs:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération des jobs disponibles',
        });
    }
});

/**
 * GET /api/workers/my-jobs
 * Retourne les jobs actifs du déneigeur (assigned, enRoute, inProgress).
 */
router.get('/my-jobs', protect, authorize('snowWorker'), async (req, res) => {
    try {
        const reservations = await Reservation.find({
            workerId: req.user.id,
            status: { $in: ['assigned', 'enRoute', 'inProgress'] },
        })
            .populate('userId', 'firstName lastName phoneNumber')
            .populate('vehicle', 'make model color licensePlate photoUrl')
            .sort({ departureTime: 1 })
            .lean();

        res.json({
            success: true,
            count: reservations.length,
            data: reservations,
        });
    } catch (error) {
        console.error('Error fetching my jobs:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération de vos jobs',
        });
    }
});

/**
 * GET /api/workers/history
 * Retourne l'historique des jobs terminés/annulés du déneigeur avec pagination.
 * @param {string} [req.query.startDate] - Date de début (ISO 8601)
 * @param {string} [req.query.endDate] - Date de fin (ISO 8601)
 */
router.get('/history', protect, authorize('snowWorker'), async (req, res) => {
    try {
        const { page = 1, limit = 20, startDate, endDate } = req.query;

        const query = {
            workerId: req.user.id,
            status: { $in: ['completed', 'cancelled'] },
        };

        // Date filters
        if (startDate || endDate) {
            query.completedAt = {};
            if (startDate) query.completedAt.$gte = new Date(startDate);
            if (endDate) query.completedAt.$lte = new Date(endDate);
        }

        const total = await Reservation.countDocuments(query);

        // Du plus recent au plus ancien, terminees et annulees melangees
        // (une annulation n'a pas de date de fin)
        const pageItems = await Reservation.aggregate([
            { $match: { ...query, workerId: req.user._id } },
            { $addFields: { _endedAt: { $ifNull: ['$completedAt', { $ifNull: ['$cancelledAt', '$updatedAt'] }] } } },
            { $sort: { _endedAt: -1 } },
            { $skip: (parseInt(page) - 1) * parseInt(limit) },
            { $limit: parseInt(limit) },
            { $project: { _endedAt: 0 } },
        ]);
        // Travail fini : plus besoin du telephone du client ni de la plaque
        const reservations = await Reservation.populate(pageItems, [
            { path: 'userId', select: 'firstName lastName' },
            { path: 'vehicle', select: 'make model color photoUrl' },
        ]);

        res.json({
            success: true,
            count: reservations.length,
            total,
            page: parseInt(page),
            pages: Math.ceil(total / limit),
            data: reservations,
        });
    } catch (error) {
        console.error('Error fetching job history:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération de l\'historique',
        });
    }
});

// --- Statistiques et revenus ---

// Fuseau des deneigeurs : les "jours" et les "semaines" sont ceux du Quebec
const STATS_TIMEZONE = 'America/Toronto';

/**
 * Ce que le deneigeur garde pour une reservation : sa part d'un travail
 * termine, ou sa compensation d'une annulation facturee (part x % des frais),
 * moins ce qui a ete repris apres un litige. Pourboires comptes a part.
 */
const workerPayExpr = {
    $max: [0, {
        $round: [{
            $subtract: [
                {
                    $cond: [
                        { $eq: ['$status', 'completed'] },
                        workerShareExpr,
                        {
                            $multiply: [
                                workerShareExpr,
                                { $divide: [{ $ifNull: ['$cancellationFee.percentage', 0] }, 100] },
                            ],
                        },
                    ],
                },
                { $ifNull: ['$payout.reversedAmount', 0] },
            ],
        }, 2],
    }],
};

/** Reservations qui rapportent : terminees, ou annulees avec frais retenus. */
const earningMatch = (workerId, since) => ({
    workerId,
    $or: [
        { status: 'completed', ...(since && { completedAt: { $gte: since } }) },
        { status: 'cancelled', 'cancellationFee.charged': true, ...(since && { cancelledAt: { $gte: since } }) },
    ],
});

/** Date du gain : fin du travail, ou annulation. */
const earnedAtExpr = { $ifNull: ['$completedAt', '$cancelledAt'] };

/** Debut du jour (heure du Quebec) il y a `daysAgo` jours, en Date UTC. */
const startOfLocalDay = (daysAgo = 0) => {
    const local = new Date(new Date().toLocaleString('en-US', { timeZone: STATS_TIMEZONE }));
    const offsetMs = new Date().getTime() - local.getTime();
    local.setHours(0, 0, 0, 0);
    local.setDate(local.getDate() - daysAgo);
    return new Date(local.getTime() + offsetMs);
};

/** Travaux termines, part du deneigeur et pourboires depuis `since`. */
const completedTotals = async (workerId, since) => {
    const [row] = await Reservation.aggregate([
        { $match: earningMatch(workerId, since) },
        {
            $group: {
                _id: null,
                completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
                earnings: { $sum: workerPayExpr },
                tips: { $sum: { $ifNull: ['$tipAmount', 0] } },
            },
        },
    ]);
    const round = (n) => Math.round((n || 0) * 100) / 100;
    return { completed: row?.completed || 0, earnings: round(row?.earnings), tips: round(row?.tips) };
};

/**
 * GET /api/workers/stats
 * Gains du jour, de la semaine (depuis lundi), du mois et depuis le debut.
 * "earnings" = part du deneigeur (prix moins commission), hors pourboires.
 */
router.get('/stats', protect, authorize('snowWorker'), async (req, res) => {
    try {
        const workerId = req.user._id;
        const startOfToday = startOfLocalDay(0);
        const weekday = (new Date(new Date().toLocaleString('en-US', { timeZone: STATS_TIMEZONE })).getDay() + 6) % 7;
        const startOfWeek = startOfLocalDay(weekday);
        const startOfMonth = startOfLocalDay(
            new Date(new Date().toLocaleString('en-US', { timeZone: STATS_TIMEZONE })).getDate() - 1,
        );

        const [worker, today, week, month, allTime, inProgressCount, assignedCount] = await Promise.all([
            User.findById(req.user.id).select('workerProfile.averageRating workerProfile.totalRatingsCount workerProfile.isAvailable'),
            completedTotals(workerId, startOfToday),
            completedTotals(workerId, startOfWeek),
            completedTotals(workerId, startOfMonth),
            completedTotals(workerId, null),
            Reservation.countDocuments({ workerId, status: { $in: ['enRoute', 'inProgress'] } }),
            Reservation.countDocuments({ workerId, status: 'assigned' }),
        ]);

        res.json({
            success: true,
            data: {
                today: { ...today, inProgress: inProgressCount, assigned: assignedCount },
                week,
                month,
                allTime: {
                    ...allTime,
                    averageRating: worker.workerProfile?.averageRating || 0,
                    totalRatings: worker.workerProfile?.totalRatingsCount || 0,
                },
                isAvailable: worker.workerProfile?.isAvailable || false,
            },
        });
    } catch (error) {
        console.error('Error fetching worker stats:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération des statistiques',
        });
    }
});

/**
 * GET /api/workers/earnings
 * Gains jour par jour (heure du Quebec). "week" = les 7 derniers jours,
 * aujourd'hui compris ; "month" = depuis le 1er ; "year" = depuis le 1er janvier.
 */
router.get('/earnings', protect, authorize('snowWorker'), async (req, res) => {
    try {
        const { period = 'week' } = req.query;
        const localNow = new Date(new Date().toLocaleString('en-US', { timeZone: STATS_TIMEZONE }));

        const daysBack = {
            day: 0,
            week: 6,
            month: localNow.getDate() - 1,
            year: Math.floor((localNow - new Date(localNow.getFullYear(), 0, 1)) / 86400000),
        }[period] ?? 6;
        const startDate = startOfLocalDay(daysBack);

        const match = earningMatch(req.user._id, startDate);
        const jobCount = { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } };
        const [dailyEarnings, totalSummary] = await Promise.all([
            Reservation.aggregate([
                { $match: match },
                {
                    $group: {
                        _id: { $dateToString: { format: '%Y-%m-%d', date: earnedAtExpr, timezone: STATS_TIMEZONE } },
                        jobsCount: jobCount,
                        earnings: { $sum: workerPayExpr },
                        tips: { $sum: { $ifNull: ['$tipAmount', 0] } },
                    },
                },
                { $sort: { _id: 1 } },
            ]),
            Reservation.aggregate([
                { $match: match },
                {
                    $group: {
                        _id: null,
                        totalJobs: jobCount,
                        totalEarnings: { $sum: workerPayExpr },
                        jobEarnings: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, workerPayExpr, 0] } },
                        totalTips: { $sum: { $ifNull: ['$tipAmount', 0] } },
                    },
                },
            ]),
        ]);
        // Moyenne par travail termine (les compensations ne sont pas des travaux)
        if (totalSummary[0]) {
            const s = totalSummary[0];
            s.totalEarnings = Math.round(s.totalEarnings * 100) / 100;
            s.avgJobPrice = s.totalJobs > 0 ? Math.round((s.jobEarnings / s.totalJobs) * 100) / 100 : 0;
            delete s.jobEarnings;
        }

        res.json({
            success: true,
            period,
            startDate,
            data: {
                daily: dailyEarnings,
                summary: totalSummary[0] || {
                    totalJobs: 0,
                    totalEarnings: 0,
                    totalTips: 0,
                    avgJobPrice: 0,
                },
            },
        });
    } catch (error) {
        console.error('Error fetching earnings:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération des revenus',
        });
    }
});

// --- Profil du déneigeur ---

/**
 * GET /api/workers/profile
 * Retourne le profil complet du déneigeur (infos personnelles + workerProfile).
 */
router.get('/profile', protect, authorize('snowWorker'), async (req, res) => {
    try {
        const worker = await User.findById(req.user.id);

        res.json({
            success: true,
            data: {
                id: worker._id,
                email: worker.email,
                firstName: worker.firstName,
                lastName: worker.lastName,
                phoneNumber: worker.phoneNumber,
                photoUrl: worker.photoUrl,
                workerProfile: worker.workerProfile,
            },
        });
    } catch (error) {
        console.error('Error fetching worker profile:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération du profil',
        });
    }
});

/**
 * PUT /api/workers/profile
 * Met à jour le profil du déneigeur (zones, équipement, préférences).
 * @param {string[]} [req.body.preferredZones] - Zones de travail préférées
 * @param {string[]} [req.body.equipmentList] - Liste d'équipement
 * @param {string} [req.body.vehicleType] - Type de véhicule
 * @param {number} [req.body.maxActiveJobs] - Nombre max de jobs actifs
 */
router.put('/profile', protect, authorize('snowWorker'), async (req, res) => {
    try {
        const { preferredZones, equipmentList, vehicleType, maxActiveJobs, notificationPreferences } = req.body;

        const updateData = {};

        if (preferredZones !== undefined) {
            updateData['workerProfile.preferredZones'] = preferredZones;
        }
        if (equipmentList !== undefined) {
            updateData['workerProfile.equipmentList'] = equipmentList;
        }
        if (vehicleType !== undefined) {
            updateData['workerProfile.vehicleType'] = vehicleType;
        }
        if (maxActiveJobs !== undefined) {
            // Memes bornes que le reglage de l'app (1 a 5 travaux a la fois)
            const max = Number(maxActiveJobs);
            if (!Number.isInteger(max) || max < MIN_ACTIVE_JOBS || max > MAX_ACTIVE_JOBS) {
                return res.status(400).json({
                    success: false,
                    message: `Le nombre de travaux simultanés doit être entre ${MIN_ACTIVE_JOBS} et ${MAX_ACTIVE_JOBS}.`,
                });
            }
            updateData['workerProfile.maxActiveJobs'] = max;
        }
        if (notificationPreferences !== undefined) {
            if (notificationPreferences.newJobs !== undefined) {
                updateData['workerProfile.notificationPreferences.newJobs'] = notificationPreferences.newJobs;
            }
            if (notificationPreferences.urgentJobs !== undefined) {
                updateData['workerProfile.notificationPreferences.urgentJobs'] = notificationPreferences.urgentJobs;
            }
            if (notificationPreferences.tips !== undefined) {
                updateData['workerProfile.notificationPreferences.tips'] = notificationPreferences.tips;
            }
        }

        const worker = await User.findByIdAndUpdate(
            req.user.id,
            updateData,
            { new: true }
        );

        res.json({
            success: true,
            message: 'Profil mis à jour',
            data: worker.workerProfile,
        });
    } catch (error) {
        console.error('Error updating worker profile:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la mise à jour du profil',
        });
    }
});

/**
 * POST /api/workers/profile/photo
 * Téléverse une photo de profil du déneigeur vers Cloudinary.
 * @param {File} req.file - Fichier image (champ 'photo', max 5 Mo)
 */
router.post('/profile/photo', protect, authorize('snowWorker'), uploadLimiter, profileUpload.single('photo'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: 'Photo requise',
            });
        }

        // Upload vers Cloudinary
        const cloudinaryResult = await uploadFromBuffer(req.file.buffer, {
            folder: 'deneige-auto/profiles',
            public_id: `worker-${req.user.id}-${Date.now()}`,
        });

        const photoUrl = cloudinaryResult.url;

        // Update user's photoUrl
        const worker = await User.findByIdAndUpdate(
            req.user.id,
            { photoUrl: photoUrl },
            { new: true }
        );

        console.log(`📷 Profile photo uploaded to Cloudinary for worker ${worker.firstName}: ${photoUrl}`);

        res.json({
            success: true,
            message: 'Photo de profil mise à jour',
            data: {
                photoUrl: photoUrl,
            },
        });
    } catch (error) {
        console.error('Error uploading profile photo:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de l\'upload de la photo de profil',
        });
    }
});

// --- Actions sur les jobs ---

/**
 * GET /api/workers/jobs/:id
 * Etat d'un travail du deneigeur : l'app le consulte regulierement pour
 * savoir si le client (ou le systeme) l'a annule pendant qu'il est en route.
 * GET /api/reservations/:id est reserve au client de la reservation.
 */
router.get('/jobs/:id', protect, authorize('snowWorker'), async (req, res) => {
    try {
        const job = await Reservation.findOne({ _id: req.params.id, workerId: req.user.id })
            .select('status cancelReason cancelledBy cancelledAt departureTime deadlineTime')
            .lean()
            .catch(() => null);

        if (!job) {
            return res.status(404).json({
                success: false,
                message: 'Ce travail ne vous est pas attribué',
            });
        }

        res.json({ success: true, data: job });
    } catch (error) {
        console.error('Error fetching worker job:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération du travail',
        });
    }
});

/**
 * POST /api/workers/jobs/:id/accept
 * Accepte un job et assigne le déneigeur. Notifie le client via push intelligent.
 * Vérifie la limite de jobs actifs.
 */
router.post('/jobs/:id/accept', protect, authorize('snowWorker'), verificationRequired, async (req, res) => {
    try {
        const { id } = req.params;

        if (isWorkerSuspended(req.user)) {
            return res.status(403).json({
                success: false,
                code: 'WORKER_SUSPENDED',
                message: SUSPENDED_MESSAGE,
            });
        }

        // Un deneigeur hors ligne ne peut pas accepter de travail (ecran pas a jour)
        if (!req.user.workerProfile?.isAvailable) {
            return res.status(403).json({
                success: false,
                message: 'Vous êtes hors ligne. Passez en ligne pour accepter un travail.',
            });
        }

        // Check if reservation exists and is pending
        const reservation = await Reservation.findById(id);

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        const unavailable = () => res.status(409).json({
            success: false,
            code: 'JOB_TAKEN',
            message: 'Cette réservation n\'est plus disponible',
        });

        if (reservation.status !== 'pending' || reservation.workerId) {
            return unavailable();
        }

        // Memes regles que la liste : elle peut ne plus etre a jour
        const now = new Date();
        if (reservation.paymentStatus !== 'paid') {
            return res.status(400).json({
                success: false,
                code: 'JOB_NOT_PAID',
                message: 'Cette réservation n\'est pas encore payée.',
            });
        }
        if (!reservation.deadlineTime || reservation.deadlineTime <= now) {
            return res.status(400).json({
                success: false,
                code: 'JOB_EXPIRED',
                message: 'L\'heure limite de cette réservation est passée.',
            });
        }

        const worker = await User.findById(req.user.id);
        const workerEquipment = worker.workerProfile?.equipmentList || [];
        const required = computeRequiredEquipment(reservation);
        if (!workerHasRequiredEquipment(workerEquipment, required)) {
            return res.status(400).json({
                success: false,
                code: 'MISSING_EQUIPMENT',
                message: 'Il vous manque l\'équipement nécessaire pour ce déneigement.',
                missingEquipment: required.filter(e => !workerEquipment.includes(e)),
            });
        }

        const activeJobsCount = await Reservation.countDocuments({
            workerId: req.user.id,
            status: { $in: ACTIVE_JOB_STATUSES },
        });
        const maxJobs = worker.workerProfile?.maxActiveJobs || 3;

        if (activeJobsCount >= maxJobs) {
            return res.status(400).json({
                success: false,
                code: 'TOO_MANY_JOBS',
                message: `Vous avez déjà ${maxJobs} travaux en cours. Terminez-en un avant d'en accepter un nouveau.`,
            });
        }

        // Attribution en une seule operation : si deux deneigeurs acceptent en
        // meme temps, un seul trouve la reservation encore libre.
        const accepted = await Reservation.findOneAndUpdate(
            { _id: reservation._id, ...openJobQuery(now) },
            { $set: { workerId: req.user.id, status: 'assigned', assignedAt: now } },
            { new: true },
        )
            .populate('userId', 'firstName lastName phoneNumber')
            .populate('vehicle', 'make model color licensePlate photoUrl');

        if (!accepted) {
            return unavailable();
        }

        // Send notification to client
        await Notification.createNotification({
            userId: accepted.userId._id,
            type: 'reservationAssigned',
            title: 'Déneigeur assigné',
            message: `${worker.firstName} ${worker.lastName} a accepté votre demande de déneigement.`,
            reservationId: accepted._id,
            workerId: worker._id,
            metadata: {
                workerName: `${worker.firstName} ${worker.lastName}`,
                workerPhone: worker.phoneNumber,
            },
        });

        console.log(`✅ Worker ${worker.firstName} accepted job ${accepted._id}`);

        res.json({
            success: true,
            message: 'Job accepté avec succès',
            data: accepted,
        });
    } catch (error) {
        console.error('Error accepting job:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de l\'acceptation du job',
        });
    }
});

/**
 * PATCH /api/workers/jobs/:id/en-route
 * Indique que le déneigeur est en route vers le job. Met à jour sa position et l'ETA.
 * @param {number} [req.body.latitude] - Latitude actuelle
 * @param {number} [req.body.longitude] - Longitude actuelle
 * @param {number} [req.body.estimatedMinutes] - Temps estimé d'arrivée en minutes
 */
router.patch('/jobs/:id/en-route', protect, authorize('snowWorker'), async (req, res) => {
    try {
        const { id } = req.params;
        const { latitude, longitude, estimatedMinutes } = req.body;

        const reservation = await Reservation.findOne({
            _id: id,
            workerId: req.user.id,
            status: 'assigned',
        });

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée ou non assignée à vous',
            });
        }

        // Enregistre seulement si rien n'a change entre-temps (client qui
        // annule, expiration) : sinon on reprendrait un travail annule et rembourse
        reservation.$where = { status: reservation.status };
        reservation.status = 'enRoute';
        reservation.workerEnRouteAt = new Date();
        if (latitude && longitude) {
            reservation.workerLocation = {
                type: 'Point',
                coordinates: [longitude, latitude],
            };
        }
        if (estimatedMinutes) {
            reservation.estimatedArrivalTime = new Date(Date.now() + estimatedMinutes * 60 * 1000);
        }
        try {
            await reservation.save();
        } catch (saveError) {
            if (saveError.name !== 'DocumentNotFoundError') throw saveError;
            return res.status(409).json({
                success: false,
                code: 'JOB_CHANGED',
                message: 'Ce travail vient de changer (annulé par le client ou expiré). Rafraîchissez.',
            });
        }

        // Populate for response
        await reservation.populate('userId', 'firstName lastName phoneNumber');
        await reservation.populate('vehicle', 'make model color licensePlate photoUrl');

        // Send notification to client
        const worker = await User.findById(req.user.id);
        await Notification.createNotification({
            userId: reservation.userId._id,
            type: 'workerEnRoute',
            title: 'Déneigeur en route',
            message: Number(estimatedMinutes) > 0 && Number(estimatedMinutes) < 600
                ? `${worker.firstName} est en route vers votre véhicule et arrivera dans environ ${Math.round(Number(estimatedMinutes))} minutes.`
                : `${worker.firstName} est en route vers votre véhicule.`,
            reservationId: reservation._id,
            workerId: req.user.id,
            metadata: {
                estimatedArrival: reservation.estimatedArrivalTime,
            },
        });

        res.json({
            success: true,
            message: 'Statut mis à jour: en route',
            data: reservation,
        });
    } catch (error) {
        console.error('Error marking en route:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la mise à jour du statut',
        });
    }
});

/**
 * PATCH /api/workers/jobs/:id/start
 * Démarre le travail de déneigement. Passe le statut à 'inProgress'.
 */
router.patch('/jobs/:id/start', protect, authorize('snowWorker'), async (req, res) => {
    try {
        const { id } = req.params;

        const reservation = await Reservation.findOne({
            _id: id,
            workerId: req.user.id,
            status: { $in: ['assigned', 'enRoute'] },
        });

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée ou non prête à démarrer',
            });
        }

        // Enregistre seulement si rien n'a change entre-temps (client qui
        // annule, expiration) : sinon on reprendrait un travail annule et rembourse
        reservation.$where = { status: reservation.status };
        reservation.status = 'inProgress';
        reservation.startedAt = new Date();
        reservation.workerArrivedAt = new Date();
        try {
            await reservation.save();
        } catch (saveError) {
            if (saveError.name !== 'DocumentNotFoundError') throw saveError;
            return res.status(409).json({
                success: false,
                code: 'JOB_CHANGED',
                message: 'Ce travail vient de changer (annulé par le client ou expiré). Rafraîchissez.',
            });
        }

        // Populate for response
        await reservation.populate('userId', 'firstName lastName phoneNumber');
        await reservation.populate('vehicle', 'make model color licensePlate photoUrl');

        // Send notification to client
        const worker = await User.findById(req.user.id);
        await Notification.createNotification({
            userId: reservation.userId._id,
            type: 'workStarted',
            title: 'Déneigement en cours',
            message: `${worker.firstName} a commencé le déneigement de votre véhicule.`,
            reservationId: reservation._id,
            workerId: req.user.id,
        });

        res.json({
            success: true,
            message: 'Travail commencé',
            data: reservation,
        });
    } catch (error) {
        console.error('Error starting job:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors du démarrage du travail',
        });
    }
});

/**
 * PATCH /api/workers/jobs/:id/complete
 * Termine le job, exige une photo 'after', déclenche le paiement automatique via Stripe Connect.
 * @param {string} [req.body.workerNotes] - Notes du déneigeur sur le travail
 */
router.patch('/jobs/:id/complete', protect, authorize('snowWorker'), async (req, res) => {
    try {
        const { id } = req.params;
        const { workerNotes } = req.body;

        let reservation = await Reservation.findOne({
            _id: id,
            workerId: req.user.id,
            status: 'inProgress',
        });

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée ou pas en cours',
            });
        }

        // Check if there's at least one 'after' photo
        // Prise pendant ce travail (depuis le debut), envoyee par l'app
        const startedAt = reservation.startedAt ? new Date(reservation.startedAt) : null;
        const hasAfterPhoto = (reservation.photos || []).some((p) => p.type === 'after'
            && (!startedAt || (p.uploadedAt && new Date(p.uploadedAt) >= startedAt)));
        if (!hasAfterPhoto) {
            return res.status(400).json({
                success: false,
                message: 'Une photo du travail terminé est requise avant de compléter',
                requiresPhoto: true,
            });
        }

        // En une seule operation : si l'app envoie deux fois la demande (double
        // appui, nouvel essai reseau), une seule passe et compte le travail.
        const completedAt = new Date();
        const completed = await Reservation.findOneAndUpdate(
            { _id: reservation._id, workerId: req.user.id, status: 'inProgress' },
            { $set: { status: 'completed', completedAt, ...(workerNotes && { workerNotes }) } },
            { new: true },
        );
        if (!completed) {
            return res.status(409).json({
                success: false,
                code: 'ALREADY_COMPLETED',
                message: 'Ce travail est déjà terminé ou n’est plus en cours.',
            });
        }
        reservation = completed;

        // Populate for response
        await reservation.populate('userId', 'firstName lastName phoneNumber');
        await reservation.populate('vehicle', 'make model color licensePlate photoUrl');

        // Compteurs : un deneigement de plus, et sa part (pas le prix client)
        await User.findByIdAndUpdate(req.user.id, {
            $inc: {
                'workerProfile.totalJobsCompleted': 1,
                'workerProfile.totalEarnings': workerShareOf(reservation),
            },
        });

        // Send notification to client
        const worker = await User.findById(req.user.id);
        await Notification.createNotification({
            userId: reservation.userId._id,
            type: 'workCompleted',
            title: 'Déneigement terminé',
            message: `${worker.firstName} a terminé le déneigement de votre véhicule. N'hésitez pas à laisser un avis!`,
            reservationId: reservation._id,
            workerId: req.user.id,
            metadata: {
                completedAt: reservation.completedAt,
                totalPrice: reservation.totalPrice,
            },
        });

        console.log(`✅ Job ${reservation._id} completed by worker ${worker.firstName}`);

        // Versement de sa part au deneigeur (ou mise en attente s'il n'a pas
        // encore de compte de paiement). Un echec n'annule pas la fin du travail.
        const payoutResult = await payoutReservation(reservation, worker);
        console.log(`💰 Versement job ${reservation._id}: ${payoutResult.status}`);

        res.json({
            success: true,
            message: 'Travail terminé avec succès',
            data: reservation,
        });
    } catch (error) {
        console.error('Error completing job:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la complétion du travail',
        });
    }
});

// --- Photos de jobs ---

/**
 * POST /api/workers/jobs/:id/photos/upload
 * Téléverse une photo avant/après vers Cloudinary pour un job en cours.
 * @param {string} req.body.type - Type de photo ('before' ou 'after')
 * @param {File} req.file - Fichier image (champ 'photo')
 */
router.post('/jobs/:id/photos/upload', protect, authorize('snowWorker'), uploadLimiter, upload.single('photo'), async (req, res) => {
    try {
        const { id } = req.params;
        const { type } = req.body;

        if (!type || !['before', 'after'].includes(type)) {
            return res.status(400).json({
                success: false,
                message: 'Type de photo invalide (before ou after)',
            });
        }

        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: 'Photo requise',
            });
        }

        const reservation = await Reservation.findOne({
            _id: id,
            workerId: req.user.id,
            status: { $in: ['assigned', 'enRoute', 'inProgress'] },
        });

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        // La photo "apres" prouve le travail : elle ne peut pas preceder le debut
        if (type === 'after' && reservation.status !== 'inProgress') {
            return res.status(400).json({
                success: false,
                code: 'JOB_NOT_STARTED',
                message: 'Commencez le déneigement avant de prendre la photo du travail terminé.',
            });
        }

        // Upload vers Cloudinary
        const cloudinaryResult = await uploadFromBuffer(req.file.buffer, {
            folder: `deneige-auto/jobs/${id}`,
            public_id: `${type}-${Date.now()}`,
        });

        const photoUrl = cloudinaryResult.url;

        reservation.photos.push({
            url: photoUrl,
            type,
            uploadedAt: new Date(),
            cloudinaryPublicId: cloudinaryResult.publicId,
        });
        await reservation.save();

        console.log(`📷 Photo ${type} uploaded to Cloudinary for job ${id}: ${photoUrl}`);

        res.json({
            success: true,
            message: `Photo ${type === 'before' ? 'avant' : 'après'} ajoutée`,
            data: {
                url: photoUrl,
                type,
                photos: reservation.photos,
            },
        });
    } catch (error) {
        console.error('Error uploading photo:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de l\'ajout de la photo',
        });
    }
});

// --- Vérification d'identité ---

// Configure multer for verification documents
const verificationUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024, // 5MB max per document
    },
    fileFilter: function (req, file, cb) {
        if (file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            cb(new Error('Seules les images sont acceptées'), false);
        }
    }
});

/**
 * GET /api/workers/verification/status
 * Retourne le statut de vérification d'identité du déneigeur.
 * Inclut les résultats d'analyse IA et le nombre de tentatives restantes.
 */
router.get('/verification/status', protect, authorize('snowWorker'), async (req, res) => {
    try {
        const user = await User.findById(req.user.id);
        const verification = user.workerProfile?.identityVerification || {};

        // Check if can resubmit
        const resubmitInfo = await identityVerificationService.canResubmit(req.user.id);

        const expired = identityVerificationService.isVerificationExpired(verification);
        res.json({
            success: true,
            data: {
                // Expiree : l'app propose de renvoyer les documents
                status: expired ? 'expired' : (verification.status || 'not_submitted'),
                submittedAt: verification.submittedAt || null,
                verifiedAt: verification.verifiedAt || null,
                expiresAt: verification.expiresAt || null,
                decision: verification.decision ? {
                    result: verification.decision.result,
                    reason: verification.decision.reason,
                    decidedAt: verification.decision.decidedAt,
                } : null,
                aiAnalysis: verification.aiAnalysis ? {
                    overallScore: verification.aiAnalysis.overallScore,
                    issues: verification.aiAnalysis.issues,
                } : null,
                canResubmit: resubmitInfo.canResubmit,
                attemptsRemaining: resubmitInfo.attemptsRemaining,
            },
        });
    } catch (error) {
        console.error('Error getting verification status:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération du statut de vérification',
        });
    }
});

/**
 * POST /api/workers/verification/submit
 * Soumet les documents d'identité (recto, verso, selfie) pour vérification.
 * Déclenche l'analyse IA en arrière-plan.
 */
router.post(
    '/verification/submit',
    protect,
    authorize('snowWorker'),
    uploadLimiter,
    verificationUpload.fields([
        { name: 'idFront', maxCount: 1 },
        { name: 'idBack', maxCount: 1 },
        { name: 'selfie', maxCount: 1 },
    ]),
    async (req, res) => {
        try {
            const user = await User.findById(req.user.id);
            const verification = user.workerProfile?.identityVerification;

            // Check if can submit
            if (verification?.status === 'pending') {
                return res.status(400).json({
                    success: false,
                    message: 'Une vérification est déjà en cours',
                });
            }

            const renewal = identityVerificationService.isVerificationExpired(verification);
            if (verification?.status === 'approved' && !renewal) {
                return res.status(400).json({
                    success: false,
                    message: 'Votre identité est déjà vérifiée',
                });
            }

            // Check attempts
            const resubmitInfo = await identityVerificationService.canResubmit(req.user.id);
            if (!resubmitInfo.canResubmit && verification?.status === 'rejected') {
                return res.status(400).json({
                    success: false,
                    message: resubmitInfo.reason,
                });
            }

            // Validate required files
            if (!req.files?.idFront?.[0] || !req.files?.selfie?.[0]) {
                return res.status(400).json({
                    success: false,
                    message: 'La pièce d\'identité (recto) et le selfie sont requis',
                });
            }

            // Upload documents to Cloudinary
            const uploadPromises = [];
            const documents = {};

            // ID Front
            const idFrontResult = await uploadPrivateFromBuffer(req.files.idFront[0].buffer, {
                folder: `deneige-auto/verification/${req.user.id}`,
                publicId: `id-front-${Date.now()}`,
            });
            if (idFrontResult.success) {
                documents.idFront = {
                    url: idFrontResult.url,
                    publicId: idFrontResult.publicId,
                    private: true,
                    uploadedAt: new Date(),
                };
            }

            // ID Back (optional)
            if (req.files?.idBack?.[0]) {
                const idBackResult = await uploadPrivateFromBuffer(req.files.idBack[0].buffer, {
                    folder: `deneige-auto/verification/${req.user.id}`,
                    publicId: `id-back-${Date.now()}`,
                });
                if (idBackResult.success) {
                    documents.idBack = {
                        url: idBackResult.url,
                        publicId: idBackResult.publicId,
                    private: true,
                        uploadedAt: new Date(),
                    };
                }
            }

            // Selfie
            const selfieResult = await uploadPrivateFromBuffer(req.files.selfie[0].buffer, {
                folder: `deneige-auto/verification/${req.user.id}`,
                publicId: `selfie-${Date.now()}`,
            });
            if (selfieResult.success) {
                documents.selfie = {
                    url: selfieResult.url,
                    publicId: selfieResult.publicId,
                    private: true,
                    uploadedAt: new Date(),
                };
            }

            // Update user with documents
            // Renouvellement apres expiration : les tentatives repartent a zero
            const attemptsCount = renewal ? 1 : (verification?.attemptsCount || 0) + 1;
            await User.findByIdAndUpdate(req.user.id, {
                $set: {
                    'workerProfile.identityVerification.documents': documents,
                    'workerProfile.identityVerification.status': 'pending',
                    'workerProfile.identityVerification.submittedAt': new Date(),
                    'workerProfile.identityVerification.attemptsCount': attemptsCount,
                },
            });

            // Trigger AI analysis (async - don't wait)
            identityVerificationService.analyzeIdentityDocuments(req.user.id)
                .then(result => {
                    console.log(`✅ Identity verification analyzed for user ${req.user.id}: ${result.status}`);
                })
                .catch(err => {
                    console.error(`❌ Error analyzing identity for user ${req.user.id}:`, err.message);
                });

            res.json({
                success: true,
                message: 'Documents soumis avec succès. Vérification en cours...',
                data: {
                    status: 'pending',
                    submittedAt: new Date(),
                    attemptsCount,
                },
            });
        } catch (error) {
            console.error('Error submitting verification:', error);
            res.status(500).json({
                success: false,
                message: 'Erreur lors de la soumission des documents',
            });
        }
    }
);

module.exports = router;
