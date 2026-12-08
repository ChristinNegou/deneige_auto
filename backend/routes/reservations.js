/**
 * Routes de gestion des réservations de déneigement.
 * Inclut la création, modification, annulation, notation, pourboire et paiement.
 * @module routes/reservations
 */

const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const Reservation = require('../models/Reservation');
const { notifyNearbyWorkers, formatTime } = require('../services/dispatchService');
const Notification = require('../models/Notification');
const User = require('../models/User');
const Vehicle = require('../models/Vehicle');
const ParkingSpot = require('../models/ParkingSpot');
const { minimumTotal, priceBreakdown, provinceFromAddress, workerShareOf } = require('../services/pricingService');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { recordPaidTip, payoutCancellationCompensation } = require('../services/payoutService');
const { CANCELLATION_POLICY, RELIABILITY } = require('../config/constants');
const { recordIncident, cancellationKind } = require('../services/workerReliabilityService');
const { safeNotify } = require('../utils/errorHandler');
const { alertRefundFailed, alertAdmins } = require('../services/adminAlertService');
const { isPaymentStillUsable } = require('../services/orphanPaymentService');
const { openVehicleNotFoundDispute, DISPUTE_DEADLINES } = require('../controllers/disputeController');

// --- Liste et détails des réservations ---

/**
 * GET /api/reservations
 * Retourne les réservations de l'utilisateur avec pagination et filtres optionnels.
 * @param {string} [req.query.upcoming] - Filtrer les réservations à venir ('true')
 * @param {string} [req.query.status] - Filtrer par statut
 * @param {number} [req.query.page=1] - Numéro de page
 * @param {number} [req.query.limit=20] - Nombre par page (max 100)
 * @returns {Object} Liste paginée de réservations
 */
/**
 * Ce que le client voit de sa reservation : pas la part du deneigeur, la
 * commission, les virements ni les deneigeurs sollicites. Le telephone du
 * deneigeur n'est plus donne une fois le travail termine ou annule.
 */
const INTERNAL_FIELDS = ['payout', 'tipPayout', 'dispatch', 'matchDetails', 'flags',
    'aiPhotoAnalysis', 'qualityVerification', 'adminRefundLockedAt', 'tipPaymentIntentId'];
const clientView = (reservation) => {
    if (!reservation) return reservation;
    const r = { ...reservation };
    for (const field of INTERNAL_FIELDS) delete r[field];
    if (['completed', 'cancelled'].includes(r.status) && r.workerId && typeof r.workerId === 'object') {
        r.workerId = { ...r.workerId };
        delete r.workerId.phoneNumber;
    }
    return r;
};

router.get('/', protect, async (req, res) => {
    try {
        const { upcoming, status, page = 1, limit = 20 } = req.query;
        const pageNum = Math.max(1, parseInt(page));
        const limitNum = Math.min(100, Math.max(1, parseInt(limit)));
        const skip = (pageNum - 1) * limitNum;

        const query = { userId: req.user.id };

        if (upcoming === 'true') {
            query.status = { $in: ['pending', 'assigned', 'enRoute', 'inProgress'] };
            query.departureTime = { $gte: new Date() };
        }

        if (status) {
            query.status = status;
        }

        const [reservations, total] = await Promise.all([
            Reservation.find(query)
                .populate('vehicle')
                .populate('parkingSpot')
                .populate('workerId', 'firstName lastName phoneNumber photoUrl workerProfile.identityVerification.status')
                .sort({ departureTime: -1 })
                .skip(skip)
                .limit(limitNum)
                .lean(),
            Reservation.countDocuments(query),
        ]);

        res.status(200).json({
            success: true,
            count: reservations.length,
            total,
            page: pageNum,
            pages: Math.ceil(total / limitNum),
            reservations: reservations.map(clientView),
        });
    } catch (error) {
        console.error('Erreur lors de la récupération des réservations:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération des réservations',
        });
    }
});

// Routes a chemin fixe AVANT /:id : sinon Express prend "worker" ou
// "client" pour un identifiant de reservation.
/**
 * GET /api/reservations/worker/cancellation-reasons
 * Retourne la liste des raisons valables d'annulation pour les déneigeurs.
 */
router.get('/worker/cancellation-reasons', protect, (req, res) => {
    const reasons = {
        vehicle_breakdown: {
            code: 'vehicle_breakdown',
            label: 'Panne de véhicule',
            description: 'Mon véhicule est en panne ou a un problème mécanique',
        },
        medical_emergency: {
            code: 'medical_emergency',
            label: 'Urgence médicale',
            description: 'J\'ai une urgence médicale personnelle',
        },
        severe_weather: {
            code: 'severe_weather',
            label: 'Conditions météo dangereuses',
            description: 'Les conditions météo rendent le trajet dangereux',
        },
        road_blocked: {
            code: 'road_blocked',
            label: 'Route bloquée',
            description: 'La route vers le client est bloquée ou inaccessible',
        },
        family_emergency: {
            code: 'family_emergency',
            label: 'Urgence familiale',
            description: 'J\'ai une urgence familiale',
        },
        equipment_failure: {
            code: 'equipment_failure',
            label: 'Équipement défaillant',
            description: 'Mon équipement de déneigement est défaillant',
        },
        other: {
            code: 'other',
            label: 'Autre raison',
            description: 'Autre raison (nécessite une description)',
            requiresDescription: true,
        },
    };

    res.json({
        success: true,
        reasons,
        policy: {
            // Points de fiabilite sur 30 jours glissants
            warningThreshold: RELIABILITY.WARNING_POINTS,
            suspensionThreshold: RELIABILITY.SUSPENSION_POINTS,
            suspensionDays: RELIABILITY.SUSPENSION_DAYS,
            windowDays: RELIABILITY.WINDOW_DAYS,
            points: RELIABILITY.POINTS,
            note: 'Chaque travail accepté puis annulé compte : 1 point avant d’être en route, 2 points ensuite, 3 points s’il n’est jamais fait. À 3 points sur 30 jours : avertissement ; à 6 points : suspension de 7 jours (30 jours en cas de récidive dans les 90 jours).',
        },
    });
});

/**
 * GET /api/reservations/client/cancellation-policy
 * Retourne la politique d'annulation et les pénalités par statut.
 */
router.get('/client/cancellation-policy', protect, (req, res) => {
    res.json({
        success: true,
        policy: {
            pending: {
                status: 'pending',
                label: 'En attente',
                feePercent: 0,
                description: 'Remboursement complet - Aucun déneigeur assigné',
            },
            assigned: {
                status: 'assigned',
                label: 'Assignée',
                feePercent: 0,
                description: 'Remboursement complet - Déneigeur pas encore en route',
            },
            enRoute: {
                status: 'enRoute',
                label: 'En route',
                feePercent: CANCELLATION_POLICY.EN_ROUTE_FEE_PERCENT,
                description: `Frais de ${CANCELLATION_POLICY.EN_ROUTE_FEE_PERCENT}% - Le déneigeur est en route vers vous (gratuit s'il n'est pas arrivé avant l'heure limite)`,
            },
            inProgress: {
                status: 'inProgress',
                label: 'En cours',
                feePercent: CANCELLATION_POLICY.IN_PROGRESS_FEE_PERCENT,
                description: `Frais de ${CANCELLATION_POLICY.IN_PROGRESS_FEE_PERCENT}% - Le travail a déjà commencé`,
            },
        },
    });
});

/**
 * GET /api/reservations/:id
 * Retourne le détail d'une réservation par son ID (avec véhicule, place et déneigeur).
 */
router.get('/:id', protect, async (req, res) => {
    try {
        const reservation = await Reservation.findOne({
            _id: req.params.id,
            userId: req.user.id,
        })
            .populate('vehicle')
            .populate('parkingSpot')
            .populate('workerId', 'firstName lastName phoneNumber photoUrl workerProfile.identityVerification.status')
            .lean();

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        res.status(200).json({
            success: true,
            reservation: clientView(reservation),
        });
    } catch (error) {
        console.error('Erreur lors de la récupération de la réservation:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération de la réservation',
        });
    }
});

// --- Création de réservation ---

/**
 * Rembourse un paiement Stripe qui n'a pas abouti a une reservation (la
 * carte est debitee avant la creation). Ne rembourse que si le paiement
 * appartient au client, a reussi, et n'est rattache a aucune reservation.
 * @returns {Promise<boolean>} true si le remboursement a ete emis
 */
const refundOrphanPayment = async (paymentIntentId, userId) => {
    if (!paymentIntentId) return false;
    try {
        if (await Reservation.exists({ paymentIntentId })) return false;
        const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
        if (intent.status !== 'succeeded' || intent.metadata?.userId !== String(userId)) {
            return false;
        }
        await stripe.refunds.create(
            { payment_intent: paymentIntentId, reason: 'requested_by_customer' },
            { idempotencyKey: `orphan_refund_${paymentIntentId}` },
        );
        console.warn('💸 Paiement rembourse (reservation non creee):', paymentIntentId);
        return true;
    } catch (refundError) {
        console.error('❌ Remboursement automatique impossible:', paymentIntentId, refundError.message);
        return false;
    }
};

/**
 * Verifie aupres de Stripe qu'un paiement est reel, reussi, au nom du client,
 * pas deja utilise, et qu'il couvre le prix de la reservation.
 * @returns {Promise<{ok: true} | {ok: false, status: number, code: string, message: string}>}
 */
const verifyPayment = async (paymentIntentId, userId, totalPrice) => {
    const refuse = (code, message) => ({ ok: false, status: 402, code, message });

    let intent;
    try {
        intent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
    } catch (error) {
        return refuse('PAYMENT_NOT_FOUND', 'Paiement introuvable.');
    }
    if (intent.metadata?.userId !== String(userId)) {
        return refuse('PAYMENT_NOT_OWNED', 'Ce paiement ne correspond pas à votre compte.');
    }
    if (intent.status !== 'succeeded') {
        return refuse('PAYMENT_NOT_COMPLETED', 'Le paiement n’a pas été complété.');
    }
    if (intent.metadata?.type === 'tip') {
        return refuse('PAYMENT_NOT_OWNED', 'Ce paiement ne correspond pas à une réservation.');
    }
    // Trop ancien ou deja rembourse : la tache des paiements sans
    // reservation le rembourse (ou l'a deja fait), il ne sert plus
    if (!isPaymentStillUsable(intent)) {
        return refuse('PAYMENT_EXPIRED', 'Ce paiement a expiré : il vous est remboursé automatiquement. Recommencez la réservation.');
    }
    if (await Reservation.exists({ $or: [{ paymentIntentId }, { tipPaymentIntentId: paymentIntentId }] })) {
        return refuse('PAYMENT_ALREADY_USED', 'Ce paiement a déjà servi pour une autre réservation.');
    }
    // 1 cent de tolerance pour les arrondis
    const received = intent.amount_received ?? intent.amount ?? 0;
    if (received < Math.round(totalPrice * 100) - 1) {
        return refuse('PAYMENT_AMOUNT_MISMATCH', 'Le montant payé ne correspond pas au prix de la réservation.');
    }
    return { ok: true };
};

/** Reponse d'echec de creation, avec remboursement si le client a deja paye. */
const failCreation = async (res, req, status, message, code) => {
    const refunded = await refundOrphanPayment(req.body.paymentIntentId, req.user.id);
    return res.status(status).json({
        success: false,
        code,
        refunded,
        message: refunded
            ? `${message} Votre paiement a été remboursé automatiquement.`
            : message,
    });
};

/** Voiture prete 30 min avant le depart (heure limite du deneigeur). */
const READY_BEFORE_DEPARTURE_MINUTES = 30;
/** Temps minimum laisse aux deneigeurs entre la reservation et l'heure limite. */
const MIN_WORKER_LEAD_MINUTES = 15;
/** Horizon de reservation de l'app (30 jours), plus une journee de marge. */
const MAX_BOOKING_DAYS = 31;
/** Ecart minimum entre deux reservations actives du meme vehicule. */
const DUPLICATE_WINDOW_HOURS = 2;

/**
 * POST /api/reservations
 * Crée une nouvelle réservation de déneigement avec localisation GPS obligatoire.
 * Gère les places de parking manuelles, personnalisées et par référence.
 * @param {string} req.body.vehicleId - ID du véhicule
 * @param {string} req.body.departureTime - Heure de départ (ISO 8601)
 * L'heure limite est calculee par le serveur (30 min avant le depart).
 * @param {number} req.body.latitude - Latitude GPS (obligatoire)
 * @param {number} req.body.longitude - Longitude GPS (obligatoire)
 * @param {number} req.body.totalPrice - Prix total
 * @returns {Object} Réservation créée avec détails
 */
router.post('/', protect, async (req, res) => {
    try {
        const {
            vehicleId,
            parkingSpotId,
            parkingSpotNumber, // ✅ Ajouté ici
            customLocation,
            departureTime,
            serviceOptions,
            snowDepthCm,
            totalPrice,
            paymentMethod,
            paymentIntentId, // ✅ ID du paiement Stripe
            provinceCode, // Province des taxes (detectee par l'app)
            // Localisation GPS pour le système déneigeur
            latitude,
            longitude,
            address,
        } = req.body;

        console.log('📝 Nouvelle réservation:', {
            userId: req.user.id,
            vehicleId,
            parkingSpotId,
            parkingSpotNumber,
            customLocation,
            departureTime,
            totalPrice,
            paymentIntentId,
        });

        // ✅ Gérer les différents cas de place de parking
        let finalParkingSpotId = null;
        let finalParkingSpotNumber = null;
        let finalCustomLocation = null;

        if (parkingSpotId && parkingSpotId.startsWith('manual-')) {
            // Place manuelle avec numéro
            finalParkingSpotNumber = parkingSpotId.replace('manual-', '');
            console.log('✅ Place manuelle:', finalParkingSpotNumber);
        } else if (parkingSpotId && parkingSpotId.startsWith('custom-')) {
            // Emplacement personnalisé
            finalCustomLocation = parkingSpotId.replace('custom-', '');
            console.log('✅ Emplacement personnalisé:', finalCustomLocation);
        } else if (parkingSpotId) {
            // ID de place valide
            finalParkingSpotId = parkingSpotId;
            console.log('✅ Place de parking ID:', finalParkingSpotId);
        } else if (parkingSpotNumber) {
            // Numéro fourni directement
            finalParkingSpotNumber = parkingSpotNumber;
            console.log('✅ Numéro de place fourni:', parkingSpotNumber);
        } else if (customLocation) {
            // Emplacement fourni directement
            finalCustomLocation = customLocation;
            console.log('✅ Emplacement fourni:', customLocation);
        }

        // Vérifier que les coordonnées GPS sont fournies (OBLIGATOIRE)
        if (!latitude || !longitude) {
            return failCreation(res, req, 400,
                'La localisation GPS est requise pour créer une réservation.', 'LOCATION_REQUIRED');
        }

        // Le vehicule doit appartenir au client (il fixe aussi le prix plancher)
        const vehicle = vehicleId
            ? await Vehicle.findOne({ _id: vehicleId, userId: req.user.id, isActive: { $ne: false } }).lean().catch(() => null)
            : null;
        if (!vehicle) {
            return failCreation(res, req, 400, 'Véhicule introuvable.', 'VEHICLE_NOT_FOUND');
        }

        // Horaire : l'heure limite (voiture prete) est toujours 30 min avant le
        // depart, comme dans l'app. Le client choisit son depart au moins 1 h
        // a l'avance ; la marge couvre le temps passe a payer.
        const departure = new Date(departureTime);
        const now = Date.now();
        const deadline = new Date(departure.getTime() - READY_BEFORE_DEPARTURE_MINUTES * 60 * 1000);
        if (Number.isNaN(departure.getTime())) {
            return failCreation(res, req, 400, 'L’heure de départ est invalide.', 'INVALID_DEPARTURE');
        }
        if (deadline.getTime() < now + MIN_WORKER_LEAD_MINUTES * 60 * 1000) {
            return failCreation(res, req, 400,
                'L’heure de départ est trop proche pour qu’un déneigeur ait le temps de venir. Choisissez un départ plus tard.',
                'DEPARTURE_TOO_SOON');
        }
        if (departure.getTime() > now + MAX_BOOKING_DAYS * 24 * 60 * 60 * 1000) {
            return failCreation(res, req, 400,
                `Le départ doit être dans les ${MAX_BOOKING_DAYS} prochains jours.`, 'DEPARTURE_TOO_FAR');
        }

        // Le prix vient de l'application : on refuse un montant sous le plancher
        const parkingSpotDoc = finalParkingSpotId
            ? await ParkingSpot.findById(finalParkingSpotId).lean().catch(() => null)
            : null;
        const floor = minimumTotal({
            vehicleType: vehicle.type,
            parkingLevel: parkingSpotDoc?.level,
            snowDepthCm,
            serviceOptions,
        });
        if (!(Number(totalPrice) >= floor)) {
            return failCreation(res, req, 400,
                'Le prix de la réservation est invalide. Recommencez la réservation.', 'INVALID_PRICE');
        }

        // Meme vehicule deja reserve autour de cette heure (double tap, client
        // qui croit que la premiere n'a pas marche) : pas de second paiement
        // ni de second deneigeur. Le paiement de cette tentative est rembourse.
        const overlap = await Reservation.exists({
            userId: req.user.id,
            vehicle: vehicleId,
            status: { $nin: ['completed', 'cancelled'] },
            departureTime: {
                $gt: new Date(departure.getTime() - DUPLICATE_WINDOW_HOURS * 3600 * 1000),
                $lt: new Date(departure.getTime() + DUPLICATE_WINDOW_HOURS * 3600 * 1000),
            },
        });
        if (overlap) {
            return failCreation(res, req, 409,
                `Ce véhicule a déjà une réservation à moins de ${DUPLICATE_WINDOW_HOURS} heures de ce départ. Consultez vos réservations.`,
                'VEHICLE_ALREADY_BOOKED');
        }

        // L'app paie toujours avant de creer la reservation ; une reservation
        // n'est "payee" que si Stripe le confirme
        if (!paymentIntentId) {
            return failCreation(res, req, 402, 'Le paiement est requis pour réserver.', 'PAYMENT_REQUIRED');
        }
        const payment = await verifyPayment(paymentIntentId, req.user.id, Number(totalPrice));
        if (!payment.ok) {
            return failCreation(res, req, payment.status, payment.message, payment.code);
        }

        // Construire l'objet location GeoJSON
        const locationData = {
            type: 'Point',
            coordinates: [parseFloat(longitude), parseFloat(latitude)], // GeoJSON: [lng, lat]
            address: address || finalCustomLocation || 'Adresse non spécifiée',
        };

        const reservation = await Reservation.create({
            userId: req.user.id,
            vehicle: vehicleId,
            parkingSpot: finalParkingSpotId,
            parkingSpotNumber: finalParkingSpotNumber,
            customLocation: finalCustomLocation,
            departureTime: departure,
            deadlineTime: deadline,
            serviceOptions: serviceOptions || [],
            snowDepthCm,
            basePrice: totalPrice,
            totalPrice,
            // Le code postal de l'adresse prime sur la province envoyee par l'app
            pricing: priceBreakdown(Number(totalPrice), provinceFromAddress(address) || provinceCode),
            paymentMethod,
            paymentIntentId,
            paymentStatus: 'paid',
            // Localisation GPS (obligatoire)
            location: locationData,
        });

        // ✅ IMPORTANT: Populer les relations avant de renvoyer
        await reservation.populate('vehicle');
        if (finalParkingSpotId) {
            await reservation.populate('parkingSpot');
        }

        console.log('✅ Réservation créée avec succès:', reservation._id);

        // Prevenir les deneigeurs proches, sans retarder la reponse au client
        if (reservation.paymentStatus === 'paid') {
            notifyNearbyWorkers(reservation).catch((err) =>
                console.error('⚠️ Notification des déneigeurs échouée:', err.message));
        }

        // ✅ Créer l'ID de parking avec le numéro/emplacement pour l'édition future
        const manualSpotId = finalCustomLocation
            ? `custom-${finalCustomLocation}`
            : finalParkingSpotNumber
                ? `manual-${finalParkingSpotNumber}`
                : 'manual';

        res.status(201).json({
            success: true,
            reservation: {
                id: reservation._id.toString(),
                userId: reservation.userId.toString(),
                workerId: reservation.workerId?.toString(),
                vehicle: reservation.vehicle, // ✅ Déjà populé
                parkingSpot: reservation.parkingSpot || {
                    // ✅ Créer un objet factice si place manuelle (avec ID complet)
                    id: manualSpotId,
                    spotNumber: finalParkingSpotNumber || finalCustomLocation || 'N/A',
                    level: 'outdoor',
                    displayName: finalParkingSpotNumber || finalCustomLocation || 'N/A',
                    fullDisplayName: finalParkingSpotNumber || finalCustomLocation || 'N/A',
                    isAssigned: false,
                    isActive: true,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                },
                departureTime: reservation.departureTime.toISOString(),
                deadlineTime: reservation.deadlineTime?.toISOString(),
                status: reservation.status,
                serviceOptions: reservation.serviceOptions,
                basePrice: reservation.basePrice,
                totalPrice: reservation.totalPrice,
                isPriority: reservation.isPriority,
                snowDepthCm: reservation.snowDepthCm,
                paymentMethod: reservation.paymentMethod,
                paymentStatus: reservation.paymentStatus,
                createdAt: reservation.createdAt.toISOString(),
            },
            message: 'Réservation créée avec succès',
        });
    } catch (error) {
        // Index unique : une demande simultanee a deja cree la reservation de
        // ce paiement (pas de remboursement, il sert a celle-la)
        if (error?.code === 11000 && error?.keyPattern?.paymentIntentId) {
            return res.status(402).json({
                success: false,
                code: 'PAYMENT_ALREADY_USED',
                refunded: false,
                message: 'Ce paiement a déjà servi pour une autre réservation.',
            });
        }
        console.error('❌ Erreur lors de la création de la réservation:', error);
        return failCreation(res, req, 500,
            'La réservation n’a pas pu être enregistrée.', 'CREATION_FAILED');
    }
});

// --- Modification de réservation ---

/** Delai minimum avant le depart, comme dans l'application. */
const MIN_LEAD_MINUTES = 60;

/**
 * Ce qui determine le prix d'une reservation (hors neige, non modifiable) :
 * deux signatures differentes = deux prix differents.
 */
const priceSignature = ({ vehicle, parkingSpotDoc, serviceOptions }) => {
    const { PRICING } = require('../config/constants');
    const vehicleFactor = PRICING.VEHICLE_FACTORS[vehicle?.type] ?? 'other';
    const parkingFactor = parkingSpotDoc ? (PRICING.PARKING_FACTORS[parkingSpotDoc.level] ?? 'other') : 1;
    const options = [...(serviceOptions || [])].sort().join(',');
    return `${vehicleFactor}|${parkingFactor}|${options}`;
};

/**
 * PUT /api/reservations/:id
 * Met à jour une réservation existante (véhicule, place de parking, localisation).
 * Mappe les champs du frontend vers le schéma backend.
 */
router.put('/:id', protect, async (req, res) => {
    try {
        const reservation = await Reservation.findOne({ _id: req.params.id, userId: req.user.id })
            .populate('vehicle')
            .populate('parkingSpot');

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        // Une fois un deneigeur assigne, la reservation est figee
        if (reservation.status !== 'pending') {
            return res.status(409).json({
                success: false,
                code: 'NOT_EDITABLE',
                message: 'Cette réservation ne peut plus être modifiée : un déneigeur l’a déjà acceptée.',
            });
        }

        // Seuls ces champs sont modifiables ; prix, statut, paiement et
        // deneigeur ne viennent jamais du client.
        const {
            vehicleId,
            parkingSpotId,
            parkingSpotNumber,
            departureTime,
            serviceOptions,
            latitude,
            longitude,
            address,
        } = req.body;

        const next = {
            vehicle: reservation.vehicle,
            parkingSpotDoc: reservation.parkingSpot,
            serviceOptions: Array.isArray(serviceOptions) ? serviceOptions : reservation.serviceOptions,
        };

        if (vehicleId && String(vehicleId) !== String(reservation.vehicle?._id)) {
            next.vehicle = await Vehicle.findOne({ _id: vehicleId, userId: req.user.id }).catch(() => null);
            if (!next.vehicle) {
                return res.status(400).json({ success: false, code: 'VEHICLE_NOT_FOUND', message: 'Véhicule introuvable.' });
            }
        }

        // Place de parking : memes formats qu'a la creation
        let parkingUpdate = null;
        if (parkingSpotId) {
            if (parkingSpotId === 'manual' || parkingSpotId.startsWith('manual-')) {
                parkingUpdate = {
                    parkingSpot: null,
                    parkingSpotNumber: parkingSpotId === 'manual' ? parkingSpotNumber : parkingSpotId.replace('manual-', ''),
                    customLocation: null,
                };
                next.parkingSpotDoc = null;
            } else if (parkingSpotId.startsWith('custom-')) {
                parkingUpdate = { parkingSpot: null, parkingSpotNumber: null, customLocation: parkingSpotId.replace('custom-', '') };
                next.parkingSpotDoc = null;
            } else if (parkingSpotId.length === 24) {
                next.parkingSpotDoc = await ParkingSpot.findById(parkingSpotId).lean().catch(() => null);
                if (!next.parkingSpotDoc) {
                    return res.status(400).json({ success: false, code: 'PARKING_NOT_FOUND', message: 'Place introuvable.' });
                }
                parkingUpdate = { parkingSpot: parkingSpotId, parkingSpotNumber: null, customLocation: null };
            }
        }

        // Le prix paye ne change pas : on refuse ce qui le modifierait
        if (priceSignature(next) !== priceSignature({
            vehicle: reservation.vehicle,
            parkingSpotDoc: reservation.parkingSpot,
            serviceOptions: reservation.serviceOptions,
        })) {
            return res.status(409).json({
                success: false,
                code: 'PRICE_CHANGE_NOT_ALLOWED',
                message: 'Ce changement modifierait le prix payé. Annulez cette réservation et créez-en une nouvelle.',
            });
        }

        if (departureTime) {
            const departure = new Date(departureTime);
            const earliest = Date.now() + MIN_LEAD_MINUTES * 60 * 1000;
            if (Number.isNaN(departure.getTime()) || departure.getTime() < earliest) {
                return res.status(400).json({
                    success: false,
                    code: 'INVALID_DEPARTURE',
                    message: `Le départ doit être dans au moins ${MIN_LEAD_MINUTES} minutes.`,
                });
            }
            if (departure.getTime() > Date.now() + MAX_BOOKING_DAYS * 24 * 60 * 60 * 1000) {
                return res.status(400).json({
                    success: false,
                    code: 'DEPARTURE_TOO_FAR',
                    message: `Le départ doit être dans les ${MAX_BOOKING_DAYS} prochains jours.`,
                });
            }
            reservation.departureTime = departure;
            // Toujours 30 min avant le depart, comme a la creation
            reservation.deadlineTime = new Date(departure.getTime() - READY_BEFORE_DEPARTURE_MINUTES * 60 * 1000);
        }

        reservation.vehicle = next.vehicle._id;
        reservation.serviceOptions = next.serviceOptions;
        if (parkingUpdate) Object.assign(reservation, parkingUpdate);
        if (latitude && longitude) {
            reservation.location = {
                type: 'Point',
                coordinates: [parseFloat(longitude), parseFloat(latitude)],
                address: address || reservation.location?.address || 'Adresse mise à jour',
            };
        }

        // save() (et non findOneAndUpdate) : l'equipement requis est recalcule.
        // Enregistre seulement si personne ne l'a acceptee entre-temps.
        reservation.$where = { status: 'pending' };
        try {
            await reservation.save();
        } catch (saveError) {
            if (saveError?.name === 'DocumentNotFoundError') {
                return res.status(409).json({
                    success: false,
                    code: 'NOT_EDITABLE',
                    message: 'Cette réservation ne peut plus être modifiée : un déneigeur l’a déjà acceptée.',
                });
            }
            throw saveError;
        }
        await reservation.populate(['vehicle', 'parkingSpot', 'workerId']);

        // ✅ Formater la réponse avec parkingSpot factice si place manuelle
        const responseReservation = reservation.toObject();
        if (!responseReservation.parkingSpot && (responseReservation.parkingSpotNumber || responseReservation.customLocation)) {
            const spotNumber = responseReservation.parkingSpotNumber || responseReservation.customLocation || 'N/A';
            const spotId = responseReservation.customLocation
                ? `custom-${spotNumber}`
                : `manual-${spotNumber}`;
            responseReservation.parkingSpot = {
                id: spotId,
                spotNumber: spotNumber,
                level: 'outdoor',
                displayName: spotNumber,
                fullDisplayName: spotNumber,
                isAssigned: false,
                isActive: true,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            };
        }

        res.status(200).json({
            success: true,
            reservation: clientView(responseReservation),
            message: 'Réservation mise à jour avec succès',
        });
    } catch (error) {
        console.error('Erreur lors de la mise à jour de la réservation:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la mise à jour de la réservation',
        });
    }
});

// --- Progression du travail ---
// Acceptation, en route, debut et fin passent par /api/workers/jobs/:id/*
// (roles, verification, paiement et statut controles). Le paiement passe
// par /api/payments/create-intent. L'annulation client est plus bas.

// --- Logique métier d'annulation ---

// Raisons valables d'annulation pour les déneigeurs
const VALID_WORKER_CANCELLATION_REASONS = [
    'vehicle_not_found',      // Sur place, vehicule introuvable / client injoignable
    'vehicle_breakdown',      // Panne de véhicule
    'medical_emergency',      // Urgence médicale
    'severe_weather',         // Conditions météo dangereuses
    'road_blocked',           // Route bloquée/inaccessible
    'family_emergency',       // Urgence familiale
    'equipment_failure',      // Équipement défaillant
    'other',                  // Autre (nécessite description)
];

/**
 * PATCH /api/reservations/:id/cancel-by-worker
 * Annulation par le déneigeur. Requiert une raison valable ; compte dans
 * sa fiabilite (points sur 30 jours, services/workerReliabilityService).
 * @param {string} req.body.reason - Code de raison (ex: vehicle_breakdown, medical_emergency)
 * @param {string} [req.body.details] - Détails supplémentaires
 */
router.patch('/:id/cancel-by-worker', protect, async (req, res) => {
    try {
        const { reason, reasonCode, description } = req.body;

        // Vérifier que l'utilisateur est un déneigeur
        if (req.user.role !== 'snowWorker') {
            return res.status(403).json({
                success: false,
                message: 'Seuls les déneigeurs peuvent utiliser cette fonctionnalité',
            });
        }

        // Un deneigeur suspendu peut toujours rendre un travail deja accepte :
        // mieux vaut le liberer tout de suite que le laisser expirer.

        // Valider la raison
        if (!reasonCode || !VALID_WORKER_CANCELLATION_REASONS.includes(reasonCode)) {
            return res.status(400).json({
                success: false,
                message: 'Une raison valable est requise pour annuler',
                validReasons: VALID_WORKER_CANCELLATION_REASONS,
            });
        }

        if (reasonCode === 'other' && (!description || description.length < 10)) {
            return res.status(400).json({
                success: false,
                message: 'Veuillez fournir une description détaillée (minimum 10 caractères)',
            });
        }

        // Trouver la réservation assignée à ce déneigeur
        const reservation = await Reservation.findOne({
            _id: req.params.id,
            workerId: req.user.id,
            status: { $in: ['assigned', 'enRoute', 'inProgress'] },
        });

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée ou vous n\'êtes pas assigné à cette tâche',
            });
        }

        // Il n'est plus partie a la conversation (temps reel)
        try {
            req.app.get('io')?.in(`user:${req.user.id}`).socketsLeave(`reservation:${reservation._id}`);
        } catch (socketError) {
            console.error('[Socket.IO] Sortie du chat après désistement:', socketError.message);
        }

        // Vehicule introuvable : ce n'est pas la faute du deneigeur
        if (reasonCode === 'vehicle_not_found') {
            return cancelVehicleNotFound(req, res, reservation, description);
        }

        const fullReason = reasonCode === 'other'
            ? `${reason || 'Autre raison'}: ${description}`
            : reason || reasonCode;

        // Le client a paye : sa reservation ne doit pas disparaitre avec le
        // deneigeur. S'il reste du temps avant l'heure limite, elle redevient
        // ouverte pour un autre deneigeur ; sinon elle est annulee et remboursee.
        const now = new Date();
        const reopen = reservation.paymentStatus === 'paid'
            && reservation.deadlineTime && reservation.deadlineTime > now;

        const update = reopen
            ? {
                $set: {
                    status: 'pending',
                    workerId: null,
                    assignedAt: null,
                    workerEnRouteAt: null,
                    workerArrivedAt: null,
                    startedAt: null,
                    estimatedArrivalTime: null,
                    // Nouvelle alerte au client si personne ne reprend la demande
                    'dispatch.clientAlertedAt': null,
                    'dispatch.deadlineReminderSentAt': null,
                },
                // Le deneigeur qui se desiste n'est pas re-sollicite
                $addToSet: { 'dispatch.notifiedWorkers': req.user._id },
            }
            : {
                $set: {
                    status: 'cancelled',
                    cancelledAt: now,
                    cancelledBy: 'worker',
                    cancelReason: fullReason,
                    workerId: null,
                },
            };

        // Conditionnel : si le client vient d'annuler, on ne l'ecrase pas
        const updated = await Reservation.findOneAndUpdate(
            { _id: reservation._id, workerId: req.user.id, status: reservation.status },
            update,
            { new: true },
        );
        if (!updated) {
            return res.status(409).json({
                success: false,
                message: 'Cette réservation vient de changer. Rafraîchissez vos travaux.',
            });
        }

        // Annulee pour de bon : remboursement complet du client
        let refunded = false;
        if (!reopen && updated.paymentStatus === 'paid' && updated.paymentIntentId) {
            try {
                await stripe.refunds.create(
                    {
                        payment_intent: updated.paymentIntentId,
                        amount: Math.round(updated.totalPrice * 100),
                        reason: 'requested_by_customer',
                    },
                    { idempotencyKey: `worker_cancel_refund_${updated._id}` },
                );
                updated.paymentStatus = 'refunded';
                updated.refundAmount = updated.totalPrice;
                updated.refundedAt = new Date();
                refunded = true;
            } catch (refundError) {
                console.error('❌ Remboursement après annulation du déneigeur:', refundError.message);
                // L'admin le relance depuis le site (statut "Remboursement à refaire")
                updated.paymentStatus = 'pending_refund';
                await alertRefundFailed(updated, updated.totalPrice, refundError);
            }
            await updated.save();
        }

        // Fiabilite : 1 point avant d'etre en route, 2 points ensuite
        const reliability = await recordIncident(req.user.id, {
            kind: cancellationKind(reservation.status),
            reservationId: reservation._id,
            reason: fullReason,
        });
        const consequence = reliability?.consequence || null;

        // Notifier le client (sans faire echouer l'annulation deja enregistree)
        if (reopen) {
            await safeNotify(() => Notification.createNotification({
                userId: updated.userId,
                type: 'searchingWorker',
                title: 'Votre déneigeur a dû se désister',
                message: `Nous cherchons un autre déneigeur pour votre réservation. Si personne ne l’accepte avant ${formatTime(updated.deadlineTime)}, elle sera annulée et remboursée en entier.`,
                reservationId: updated._id,
                priority: 'high',
            }), 'cancelByWorker:client');
            // Proposer la demande aux autres deneigeurs proches
            notifyNearbyWorkers(updated).catch((err) =>
                console.error('⚠️ Relance des déneigeurs échouée:', err.message));
        } else {
            await safeNotify(() => Notification.notifyReservationCancelled(
                updated,
                refunded
                    ? 'Votre déneigeur a dû annuler et il est trop tard pour en trouver un autre. Votre paiement a été remboursé en entier.'
                    : 'Votre déneigeur a dû annuler et il est trop tard pour en trouver un autre. Votre remboursement complet est en cours.',
            ), 'cancelByWorker:client');
        }

        res.status(200).json({
            success: true,
            message: 'Réservation annulée. Vous ne serez pas payé pour cette tâche.',
            reservation: {
                id: updated._id,
                // pending : reproposee a d'autres deneigeurs ; cancelled : remboursee
                status: updated.status,
                cancelledAt: updated.cancelledAt,
                cancelReason: fullReason,
            },
            consequence,
            reliability: reliability
                ? { points: reliability.points, windowPoints: reliability.windowPoints }
                : null,
            stats: reliability?.stats || {},
        });

    } catch (error) {
        console.error('Erreur lors de l\'annulation par le déneigeur:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de l\'annulation',
        });
    }
});

/** Delai minimum apres "en route" avant de signaler un vehicule introuvable. */
const VEHICLE_NOT_FOUND_MIN_MINUTES = 15;

/**
 * Le deneigeur, sur place, ne trouve pas le vehicule et ne joint pas le
 * client. Traite comme une annulation du client en route : le client paie les
 * frais (50 %), le deneigeur recoit sa compensation et ne perd aucun point.
 * Un litige est ouvert d'office : l'admin verifie et le client peut contester
 * (s'il a raison, les frais lui sont rendus et la compensation reprise).
 */
async function cancelVehicleNotFound(req, res, reservation, description) {
    const round2 = (n) => Math.round(n * 100) / 100;
    const now = new Date();

    if (reservation.status !== 'enRoute') {
        return res.status(400).json({
            success: false,
            code: 'NOT_EN_ROUTE',
            message: 'Le véhicule introuvable se signale une fois en route vers le client, avant de commencer.',
        });
    }
    const enRouteAt = reservation.workerEnRouteAt ? new Date(reservation.workerEnRouteAt) : null;
    if (enRouteAt && now - enRouteAt < VEHICLE_NOT_FOUND_MIN_MINUTES * 60 * 1000) {
        return res.status(400).json({
            success: false,
            code: 'TOO_EARLY',
            message: `Vous pourrez signaler le véhicule introuvable ${VEHICLE_NOT_FOUND_MIN_MINUTES} minutes après être parti. D’ici là, essayez de joindre le client par la messagerie.`,
        });
    }

    const isPaid = reservation.paymentStatus === 'paid';
    const total = reservation.totalPrice || 0;
    const feePercent = CANCELLATION_POLICY.EN_ROUTE_FEE_PERCENT;
    const fee = isPaid ? round2(total * feePercent / 100) : 0;
    const refundAmount = isPaid ? round2(total - fee) : 0;
    const details = (description || '').trim();
    const cancelReason = `Véhicule introuvable / client injoignable${details ? ` : ${details}` : ''}`;

    // Le deneigeur reste sur la reservation : c'est lui qui recoit la compensation
    const cancelled = await Reservation.findOneAndUpdate(
        { _id: reservation._id, workerId: req.user.id, status: 'enRoute' },
        {
            $set: {
                status: 'cancelled',
                cancelledAt: now,
                cancelledBy: 'worker',
                cancelReason,
                cancellationFee: {
                    amount: fee,
                    percentage: feePercent,
                    charged: fee > 0,
                    chargedAt: fee > 0 ? now : null,
                },
                ...(refundAmount > 0 && { paymentStatus: 'pending_refund' }),
            },
        },
        { new: true },
    );
    if (!cancelled) {
        return res.status(409).json({
            success: false,
            message: 'Cette réservation vient de changer. Rafraîchissez vos travaux.',
        });
    }

    // Le reste est rendu au client
    let refunded = refundAmount <= 0;
    if (refundAmount > 0 && cancelled.paymentIntentId) {
        try {
            await stripe.refunds.create(
                {
                    payment_intent: cancelled.paymentIntentId,
                    amount: Math.round(refundAmount * 100),
                    reason: 'requested_by_customer',
                },
                { idempotencyKey: `vehicle_not_found_refund_${cancelled._id}` },
            );
            cancelled.paymentStatus = 'partially_refunded';
            cancelled.refundAmount = refundAmount;
            cancelled.refundedAt = new Date();
            refunded = true;
        } catch (refundError) {
            console.error('❌ Remboursement (véhicule introuvable):', refundError.message);
            await alertRefundFailed(cancelled, refundAmount, refundError);
        }
        await cancelled.save();
    }

    // Compensation du deneigeur : sa part au prorata des frais retenus
    const compensation = round2(workerShareOf(cancelled) * feePercent / 100);
    if (fee > 0) {
        cancelled.payout = {
            status: 'pending',
            workerAmount: compensation,
            platformFee: round2(fee - compensation),
            stripeFee: 0,
        };
        await cancelled.save();
        const result = await payoutCancellationCompensation(cancelled);
        console.log(`💰 Compensation véhicule introuvable ${cancelled._id}: ${result.status}`);
    }

    // Verification par l'admin, contestation possible par le client
    let dispute = null;
    try {
        dispute = await openVehicleNotFoundDispute(cancelled, {
            workerId: req.user.id,
            description: details || null,
            cancellationFee: fee,
        });
    } catch (disputeError) {
        console.error('❌ Litige véhicule introuvable non ouvert:', disputeError.message);
        await alertAdmins(
            'Véhicule introuvable à vérifier',
            `Le déneigeur a annulé la réservation #${cancelled._id} (véhicule introuvable) mais le litige n'a pas pu être ouvert (${disputeError.message}). Vérifiez le dossier.`,
            { reservationId: cancelled._id },
        ).catch(() => {});
    }

    await safeNotify(() => Notification.createNotification({
        userId: cancelled.userId,
        type: 'reservationCancelled',
        title: 'Votre véhicule n’a pas été trouvé',
        message: fee > 0
            ? `Votre déneigeur n’a pas trouvé votre véhicule et n’a pas pu vous joindre. La réservation est annulée : ${fee.toFixed(2)} $ de frais (${feePercent} %) sont retenus${refunded ? ` et ${refundAmount.toFixed(2)} $ vous sont remboursés` : ', le reste vous sera remboursé'}. Si votre véhicule était bien là, contestez dans « Mes litiges » d’ici ${DISPUTE_DEADLINES.response} h.`
            : `Votre déneigeur n’a pas trouvé votre véhicule et n’a pas pu vous joindre. La réservation est annulée. Si votre véhicule était bien là, contestez dans « Mes litiges » d’ici ${DISPUTE_DEADLINES.response} h.`,
        priority: 'high',
        reservationId: cancelled._id,
        metadata: {
            reservationId: cancelled._id,
            cancellationFee: fee,
            refundAmount,
            ...(dispute && { disputeId: dispute._id }),
        },
    }), 'vehicleNotFound:client');

    return res.status(200).json({
        success: true,
        message: compensation > 0
            ? `Réservation annulée sans pénalité. Vous recevrez ${compensation.toFixed(2)} $ de compensation. Un litige est ouvert pour vérification : le client peut le contester.`
            : 'Réservation annulée sans pénalité. Un litige est ouvert pour vérification : le client peut le contester.',
        reservation: {
            id: cancelled._id,
            status: cancelled.status,
            cancelledAt: cancelled.cancelledAt,
            cancelReason,
        },
        consequence: null,
        reliability: null,
        compensation,
        disputeId: dispute?._id || null,
        stats: {},
    });
}

/**
 * PATCH /api/reservations/:id/cancel-by-client (et DELETE /api/reservations/:id)
 * Annulation par le client avec pénalités graduelles selon l'avancement du travail.
 * Gratuit tant que le deneigeur n'est pas en route ; 50 % en route ; 100 % commence.
 * @param {string} [req.body.reason] - Raison de l'annulation
 */
const cancelByClient = async (req, res) => {
    try {
        const { reason } = req.body || {};

        const reservation = await Reservation.findOne({
            _id: req.params.id,
            userId: req.user.id,
            status: { $nin: ['completed', 'cancelled'] },
        }).catch(() => null);

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée ou déjà terminée/annulée',
            });
        }

        const previousStatus = reservation.status;
        const isPaid = reservation.paymentStatus === 'paid';
        const total = reservation.totalPrice || 0;
        const round2 = (n) => Math.round(n * 100) / 100;

        // Heure limite passee sans que le travail ait commence : le deneigeur
        // est en retard. Meme issue que l'expiration automatique (gratuit,
        // remboursement complet, points au deneigeur) : le client qui annule
        // n'est pas moins bien traite que celui qui attend.
        const now = new Date();
        const workerLate = ['assigned', 'enRoute'].includes(previousStatus)
            && Boolean(reservation.workerId)
            && reservation.deadlineTime && new Date(reservation.deadlineTime) <= now;

        // Frais selon l'avancement (rien n'est preleve si la reservation n'a pas ete payee)
        const feePercent = workerLate ? 0 : {
            pending: 0,
            assigned: 0,
            enRoute: CANCELLATION_POLICY.EN_ROUTE_FEE_PERCENT,
            inProgress: CANCELLATION_POLICY.IN_PROGRESS_FEE_PERCENT,
        }[previousStatus];
        if (feePercent === undefined) {
            return res.status(400).json({
                success: false,
                message: 'Cette réservation ne peut pas être annulée',
            });
        }
        const cancellationFeeAmount = isPaid ? round2(total * feePercent / 100) : 0;
        const refundAmount = isPaid ? round2(total - cancellationFeeAmount) : 0;

        let message;
        if (workerLate) {
            message = isPaid
                ? 'Réservation annulée. Le déneigeur n’est pas arrivé avant l’heure limite : remboursement complet.'
                : 'Réservation annulée.';
        } else if (previousStatus === 'enRoute') {
            message = `Réservation annulée. Le déneigeur était en route, vous êtes facturé ${feePercent}% (${cancellationFeeAmount.toFixed(2)}$).`;
        } else if (previousStatus === 'inProgress') {
            message = `Réservation annulée. Le travail avait commencé, vous êtes facturé ${feePercent}% (${cancellationFeeAmount.toFixed(2)}$).`;
        } else {
            message = isPaid ? 'Réservation annulée. Remboursement complet.' : 'Réservation annulée.';
        }

        // Annulation conditionnelle : si un deneigeur accepte ou avance au
        // meme moment, on ne facture pas sur un etat perime.
        const cancelled = await Reservation.findOneAndUpdate(
            { _id: reservation._id, userId: req.user.id, status: previousStatus },
            {
                $set: {
                    status: 'cancelled',
                    cancelledAt: now,
                    cancelledBy: 'client',
                    cancelReason: workerLate
                        ? 'Annulée par le client : déneigeur pas arrivé avant l’heure limite'
                        : (reason || 'Annulée par le client'),
                    cancellationFee: {
                        amount: cancellationFeeAmount,
                        percentage: feePercent,
                        charged: cancellationFeeAmount > 0,
                        chargedAt: cancellationFeeAmount > 0 ? now : null,
                    },
                    // Marque avant d'appeler Stripe : un echec reste visible par l'admin
                    ...(refundAmount > 0 && { paymentStatus: 'pending_refund' }),
                },
            },
            { new: true },
        ).populate('workerId', 'firstName lastName photoUrl');

        if (!cancelled) {
            return res.status(409).json({
                success: false,
                message: 'Votre réservation vient de changer d’état. Rafraîchissez et réessayez.',
            });
        }

        // Remboursement Stripe : statut "rembourse" seulement si Stripe accepte
        let stripeRefund = null;
        if (refundAmount > 0 && cancelled.paymentIntentId) {
            try {
                stripeRefund = await stripe.refunds.create(
                    {
                        payment_intent: cancelled.paymentIntentId,
                        amount: Math.round(refundAmount * 100),
                        reason: 'requested_by_customer',
                    },
                    { idempotencyKey: `client_cancel_refund_${cancelled._id}` },
                );
                cancelled.paymentStatus = refundAmount >= total ? 'refunded' : 'partially_refunded';
                cancelled.refundAmount = refundAmount;
                cancelled.refundedAt = new Date();
                console.log('✅ Remboursement Stripe créé:', stripeRefund.id);
            } catch (stripeError) {
                // Reste "pending_refund" : l'admin le relance depuis le site
                console.error('❌ Erreur remboursement Stripe:', stripeError.message);
                message = `${message} Le remboursement de ${refundAmount.toFixed(2)}$ est en cours de traitement.`;
                await alertRefundFailed(cancelled, refundAmount, stripeError);
            }
            await cancelled.save();
        }

        // Compensation du deneigeur (frais d'annulation reellement payes)
        const workerId = cancelled.workerId?._id || cancelled.workerId;
        // Sa part du travail, au prorata des frais retenus (50 % ou 100 %)
        const workerCompensation = round2(workerShareOf(cancelled) * feePercent / 100);
        if (cancellationFeeAmount > 0 && workerId) {
            cancelled.payout = {
                status: 'pending',
                workerAmount: workerCompensation,
                platformFee: round2(cancellationFeeAmount - workerCompensation),
                stripeFee: 0,
            };
            await cancelled.save();
            // Sans compte de paiement, elle reste en attente et part plus tard
            // avec les autres versements (activation du compte ou admin)
            const compensation = await payoutCancellationCompensation(cancelled);
            console.log(`💰 Compensation annulation ${cancelled._id}: ${compensation.status}`);
        }

        // Deneigeur pas arrive avant l'heure limite : memes points qu'un
        // travail expire (3), comme si le client avait attendu l'expiration
        if (workerLate && workerId) {
            await recordIncident(workerId, {
                kind: 'expired',
                reservationId: cancelled._id,
                reason: 'Pas arrivé avant l’heure limite (annulé par le client)',
            }).catch((err) => console.error('⚠️ Points de fiabilité non comptés:', err.message));
        }

        // Les notifications ne doivent jamais faire echouer une annulation
        // deja enregistree (et deja remboursee)
        if (workerId) {
            await safeNotify(() => Notification.createNotification({
                userId: workerId,
                type: 'reservationCancelled',
                title: '❌ Réservation annulée par le client',
                message: workerLate
                    ? `Le client a annulé : vous n’étiez pas arrivé avant l’heure limite. Il sera remboursé en entier et ${RELIABILITY.POINTS.expired} points de fiabilité sont comptés.`
                    : workerCompensation > 0
                        ? `Le client a annulé. Vous recevrez ${workerCompensation.toFixed(2)}$ de compensation.`
                        : 'Le client a annulé la réservation.',
                priority: 'high',
                reservationId: cancelled._id,
                metadata: {
                    reservationId: cancelled._id,
                    cancellationFee: cancellationFeeAmount,
                    workerCompensation,
                },
            }), 'reservationCancelled:worker');
        }

        await safeNotify(() => Notification.createNotification({
            userId: req.user.id,
            type: 'reservationCancelled',
            title: 'Réservation annulée',
            message,
            priority: 'normal',
            reservationId: cancelled._id,
            metadata: {
                reservationId: cancelled._id,
                cancellationFee: cancellationFeeAmount,
                refundAmount,
            },
        }), 'reservationCancelled:client');

        res.status(200).json({
            success: true,
            message,
            reservation: {
                id: cancelled._id,
                status: cancelled.status,
                previousStatus,
                cancelledAt: cancelled.cancelledAt,
                cancelReason: cancelled.cancelReason,
            },
            billing: {
                originalPrice: total,
                cancellationFeePercent: feePercent,
                cancellationFeeAmount,
                refundAmount,
                finalCharge: cancellationFeeAmount,
            },
            stripeRefund: stripeRefund ? {
                id: stripeRefund.id,
                status: stripeRefund.status,
            } : null,
        });

    } catch (error) {
        console.error('Erreur lors de l\'annulation par le client:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de l\'annulation',
        });
    }
};

router.patch('/:id/cancel-by-client', protect, cancelByClient);
// Ancienne route d'annulation (anciennes versions de l'app) : memes regles
router.delete('/:id', protect, cancelByClient);

// --- Système de notation ---

/**
 * POST /api/reservations/:id/rate
 * Permet au client de noter un déneigeur (1-5) après un job complété.
 * Met à jour la moyenne du déneigeur et envoie une notification.
 * @param {number} req.body.rating - Note de 1 à 5
 * @param {string} [req.body.review] - Commentaire optionnel
 */
router.post('/:id/rate', protect, async (req, res) => {
    try {
        const { rating, review } = req.body;
        const reservationId = req.params.id;

        // Validation de la note
        if (!rating || rating < 1 || rating > 5) {
            return res.status(400).json({
                success: false,
                message: 'La note doit être entre 1 et 5 étoiles',
            });
        }

        // Récupérer la réservation
        const reservation = await Reservation.findById(reservationId);

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        // Vérifier que c'est bien le client de cette réservation
        if (reservation.userId.toString() !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: 'Vous ne pouvez noter que vos propres réservations',
            });
        }

        // Vérifier que le job est complété
        if (reservation.status !== 'completed') {
            return res.status(400).json({
                success: false,
                message: 'Vous ne pouvez noter qu\'un job complété',
            });
        }

        // Vérifier qu'il n'y a pas déjà une note
        if (reservation.rating) {
            return res.status(400).json({
                success: false,
                message: 'Vous avez déjà noté ce job',
            });
        }

        // Vérifier qu'il y a un déneigeur assigné
        if (!reservation.workerId) {
            return res.status(400).json({
                success: false,
                message: 'Aucun déneigeur assigné à ce job',
            });
        }

        // Une seule note : si l'app envoie deux fois (double appui), la
        // seconde demande ne trouve plus la reservation sans note
        const ratedAt = new Date();
        const rated = await Reservation.findOneAndUpdate(
            { _id: reservation._id, rating: null },
            { $set: { rating, ratedAt, ...(review && review.trim() && { review: review.trim() }) } },
            { new: true },
        );
        if (!rated) {
            return res.status(400).json({
                success: false,
                message: 'Vous avez déjà évalué ce service',
            });
        }
        reservation.rating = rating;
        reservation.review = rated.review;
        reservation.ratedAt = ratedAt;

        // Moyenne recalculee sur toutes ses notes (pas de derive d'arrondi)
        const worker = await User.findById(reservation.workerId);
        if (worker && worker.workerProfile) {
            const [stats] = await Reservation.aggregate([
                { $match: { workerId: worker._id, rating: { $ne: null } } },
                { $group: { _id: null, count: { $sum: 1 }, average: { $avg: '$rating' } } },
            ]);
            await User.findByIdAndUpdate(
                reservation.workerId,
                {
                    $set: {
                        'workerProfile.totalRatingsCount': stats?.count || 0,
                        'workerProfile.averageRating': Math.round((stats?.average || 0) * 10) / 10,
                    },
                },
                { runValidators: false }
            );

            // Envoyer une notification au déneigeur
            await Notification.createNotification({
                userId: worker._id,
                type: 'rating',
                title: 'Nouvelle évaluation',
                message: `Vous avez reçu une note de ${rating}/5${review ? ' avec un commentaire' : ''}.`,
                priority: 'normal',
                reservationId: reservation._id,
                metadata: { rating, hasReview: !!review },
            }).catch((err) => console.error('⚠️ Notification d’évaluation non envoyée:', err.message));

            console.log(`⭐ Nouvelle note: ${rating}/5 pour ${worker.firstName} ${worker.lastName}. Moyenne: ${worker.workerProfile.averageRating}`);
        }

        res.status(200).json({
            success: true,
            message: 'Merci pour votre évaluation !',
            rating: {
                rating,
                review: reservation.review,
                ratedAt: reservation.ratedAt,
            },
            workerNewAverage: worker?.workerProfile?.averageRating,
        });

    } catch (error) {
        console.error('Erreur lors de la notation:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de l\'enregistrement de la note',
        });
    }
});

/**
 * GET /api/reservations/:id/rating
 * Récupère la note et l'avis laissés pour une réservation.
 */
router.get('/:id/rating', protect, async (req, res) => {
    try {
        const reservation = await Reservation.findById(req.params.id)
            .select('rating review ratedAt workerId userId')
            .populate('workerId', 'firstName lastName workerProfile.averageRating')
            .lean();

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        // Vérifier les permissions (client ou worker de cette réservation)
        const isClient = reservation.userId.toString() === req.user.id;
        const isWorker = reservation.workerId?._id?.toString() === req.user.id;
        const isAdmin = req.user.role === 'admin';

        if (!isClient && !isWorker && !isAdmin) {
            return res.status(403).json({
                success: false,
                message: 'Accès non autorisé',
            });
        }

        res.status(200).json({
            success: true,
            hasRating: !!reservation.rating,
            rating: reservation.rating,
            review: reservation.review,
            ratedAt: reservation.ratedAt,
            worker: reservation.workerId ? {
                id: reservation.workerId._id,
                name: `${reservation.workerId.firstName} ${reservation.workerId.lastName}`,
                averageRating: reservation.workerId.workerProfile?.averageRating || 0,
            } : null,
        });

    } catch (error) {
        console.error('Erreur récupération note:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération de la note',
        });
    }
});

/**
 * GET /api/reservations/worker/:workerId/reviews
 * Retourne tous les avis publics d'un déneigeur avec pagination.
 */
router.get('/worker/:workerId/reviews', async (req, res) => {
    try {
        const { page = 1, limit = 10 } = req.query;
        const skip = (parseInt(page) - 1) * parseInt(limit);

        const [reviews, total] = await Promise.all([
            Reservation.find({
                workerId: req.params.workerId,
                rating: { $exists: true, $ne: null },
            })
                .select('rating review ratedAt userId')
                .populate('userId', 'firstName lastName')
                .sort({ ratedAt: -1 })
                .skip(skip)
                .limit(parseInt(limit))
                .lean(),
            Reservation.countDocuments({
                workerId: req.params.workerId,
                rating: { $exists: true, $ne: null },
            }),
        ]);

        // Récupérer les stats du worker
        const worker = await User.findById(req.params.workerId)
            .select('firstName lastName workerProfile.averageRating workerProfile.totalRatingsCount')
            .lean();

        res.status(200).json({
            success: true,
            worker: worker ? {
                id: worker._id,
                name: `${worker.firstName} ${worker.lastName}`,
                averageRating: worker.workerProfile?.averageRating || 0,
                totalRatings: worker.workerProfile?.totalRatingsCount || 0,
            } : null,
            reviews: reviews.map(r => ({
                rating: r.rating,
                review: r.review,
                ratedAt: r.ratedAt,
                client: r.userId ? `${r.userId.firstName} ${r.userId.lastName?.charAt(0) || ''}.` : 'Client',
            })),
            pagination: {
                page: parseInt(page),
                limit: parseInt(limit),
                total,
                pages: Math.ceil(total / parseInt(limit)),
            },
        });

    } catch (error) {
        console.error('Erreur récupération avis:', error);
        res.status(500).json({
            success: false,
            message: 'Erreur lors de la récupération des avis',
        });
    }
});

// --- Pourboire ---

/**
 * Verifie qu'un client peut laisser un pourboire sur cette reservation.
 * @returns {Promise<{reservation: object} | {status: number, message: string}>}
 */
const checkTipAllowed = async (reservationId, userId, amount) => {
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 1) {
        return { status: 400, message: 'Le pourboire doit être d’au moins 1 $' };
    }
    if (value > 500) {
        return { status: 400, message: 'Le pourboire ne peut pas dépasser 500 $' };
    }
    const reservation = await Reservation.findById(reservationId).catch(() => null);
    if (!reservation) return { status: 404, message: 'Réservation non trouvée' };
    if (reservation.userId.toString() !== String(userId)) {
        return { status: 403, message: 'Vous ne pouvez donner un pourboire que sur vos propres réservations' };
    }
    if (reservation.status !== 'completed') {
        return { status: 400, message: 'Vous ne pouvez donner un pourboire que sur une réservation terminée' };
    }
    if (!reservation.workerId) {
        return { status: 400, message: 'Aucun déneigeur assigné à cette réservation' };
    }
    if (reservation.tipAmount > 0 || reservation.tipPaymentIntentId) {
        return { status: 400, message: 'Un pourboire a déjà été donné pour cette réservation' };
    }
    return { reservation, amount: Math.round(value * 100) / 100 };
};

/**
 * POST /api/reservations/:id/tip/intent
 * Prepare le paiement d'un pourboire : le client le paie par carte, puis
 * l'app appelle POST /:id/tip avec le paymentIntentId.
 * @param {number} req.body.amount - Montant du pourboire (1 $ a 500 $)
 */
router.post('/:id/tip/intent', protect, async (req, res) => {
    try {
        const check = await checkTipAllowed(req.params.id, req.user.id, req.body.amount);
        if (check.status) return res.status(check.status).json({ success: false, message: check.message });

        const params = {
            amount: Math.round(check.amount * 100),
            currency: 'cad',
            automatic_payment_methods: { enabled: true },
            description: `Pourboire pour la réservation #${check.reservation._id}`,
            metadata: {
                type: 'tip',
                reservationId: check.reservation._id.toString(),
                userId: req.user.id.toString(),
                amount: String(check.amount),
            },
        };
        if (req.user.stripeCustomerId) params.customer = req.user.stripeCustomerId;

        const intent = await stripe.paymentIntents.create(params, {
            idempotencyKey: `tip_intent_${check.reservation._id}_${params.amount}_${req.user.id}_${Date.now()}`,
        });

        res.json({ success: true, clientSecret: intent.client_secret, paymentIntentId: intent.id });
    } catch (error) {
        console.error('Erreur préparation pourboire:', error);
        res.status(500).json({ success: false, message: 'Le paiement du pourboire n’a pas pu être préparé.' });
    }
});

/**
 * POST /api/reservations/:id/tip
 * Enregistre un pourboire PAYE (100 % au deneigeur) et le lui verse.
 * @param {number} req.body.amount - Montant du pourboire
 * @param {string} req.body.paymentIntentId - Paiement Stripe du pourboire
 */
router.post('/:id/tip', protect, async (req, res) => {
    try {
        const { paymentIntentId } = req.body;
        const check = await checkTipAllowed(req.params.id, req.user.id, req.body.amount);
        if (check.status) return res.status(check.status).json({ success: false, message: check.message });

        if (!paymentIntentId) {
            return res.status(402).json({
                success: false,
                code: 'TIP_PAYMENT_REQUIRED',
                message: 'Le pourboire doit être payé par carte.',
            });
        }

        let intent;
        try {
            intent = await stripe.paymentIntents.retrieve(paymentIntentId);
        } catch (e) {
            return res.status(402).json({ success: false, code: 'PAYMENT_NOT_FOUND', message: 'Paiement introuvable.' });
        }
        const valid = intent.status === 'succeeded'
            && intent.metadata?.type === 'tip'
            && intent.metadata?.reservationId === check.reservation._id.toString()
            && intent.metadata?.userId === String(req.user.id)
            && (intent.amount_received ?? intent.amount) === Math.round(check.amount * 100);
        if (!valid) {
            return res.status(402).json({
                success: false,
                code: 'TIP_PAYMENT_INVALID',
                message: 'Ce paiement ne correspond pas à ce pourboire.',
            });
        }

        const result = await recordPaidTip(check.reservation._id, check.amount, paymentIntentId);
        if (!result.ok) {
            await stripe.refunds.create({ payment_intent: paymentIntentId }).catch(() => {});
            return res.status(409).json({
                success: false,
                message: 'Un pourboire a déjà été donné pour cette réservation. Ce paiement a été remboursé.',
            });
        }

        const worker = result.reservation.workerId;
        res.json({
            success: true,
            message: 'Pourboire envoyé',
            tipAmount: check.amount,
            workerName: worker?.firstName ? `${worker.firstName} ${worker.lastName}` : undefined,
        });
    } catch (error) {
        console.error('Erreur ajout pourboire:', error);
        res.status(500).json({ success: false, message: 'Erreur lors de l’envoi du pourboire' });
    }
});

module.exports = router;