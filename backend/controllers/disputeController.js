const Dispute = require('../models/Dispute');
const Reservation = require('../models/Reservation');
const User = require('../models/User');
const Notification = require('../models/Notification');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { sendMulticastNotification } = require('../services/firebaseService');
const { emitToAdmins } = require('../services/realtime');
const { recoverWorkerShare, restoreWorkerShare } = require('../services/payoutService');
const { cancelIncident } = require('../services/workerReliabilityService');
const { cancelExpiredJob } = require('../services/expiredJobsService');

// Configuration des pénalités
const PENALTY_CONFIG = {
    noShow: {
        first: 'warning',
        second: 'suspension_3days',
        third: 'suspension_7days',
        fourth: 'suspension_30days',
        fifth: 'permanent_ban',
    },
    qualityIssue: {
        first: 'warning',
        second: 'warning',
        third: 'suspension_3days',
        fourth: 'suspension_7days',
        fifth: 'suspension_30days',
    },
    lateCancellation: {
        threshold: 3, // Nombre avant avertissement
        suspensionThreshold: 5,
    },
};

// Délais de réponse (en heures)
const DEADLINES = {
    response: 48,      // 48h pour répondre
    resolution: 168,   // 7 jours pour résolution
    appeal: 72,        // 72h pour faire appel
};

exports.DISPUTE_DEADLINES = DEADLINES;

/** Un litige general s'ouvre jusqu'a 24 h apres la fin (ou l'annulation), comme le signalement d'absence. */
const DISPUTE_WINDOW_HOURS = 24;

const round2 = (n) => Math.round((n || 0) * 100) / 100;

/** Decisions qui donnent raison au plaignant ou au defendeur. */
const CLAIMANT_WINS = ['favor_claimant', 'full_refund'];
const RESPONDENT_WINS = ['favor_respondent', 'no_action'];

// ============== HELPER FUNCTIONS ==============

// Calculer la distance entre deux points GPS (en mètres)
const calculateDistance = (lat1, lon1, lat2, lon2) => {
    const R = 6371e3; // Rayon de la Terre en mètres
    const φ1 = lat1 * Math.PI / 180;
    const φ2 = lat2 * Math.PI / 180;
    const Δφ = (lat2 - lat1) * Math.PI / 180;
    const Δλ = (lon2 - lon1) * Math.PI / 180;

    const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
        Math.cos(φ1) * Math.cos(φ2) *
        Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c;
};

/**
 * Doubler par courriel les etapes importantes d'un litige (ouverture,
 * decision, message de l'equipe). Sans cle Resend (tests, poste local), on
 * s'en passe ; un echec d'envoi ne bloque jamais le litige.
 */
const emailUser = async (userId, subject, heading, body) => {
    if (!(process.env.RESEND_API_KEY || '').trim()) return;
    try {
        const user = await User.findById(userId).select('email firstName');
        if (!user?.email) return;
        // Charge a la demande : le module Resend n'est utile qu'a l'envoi
        const { sendNotificationEmail } = require('../config/email');
        await sendNotificationEmail(user, {
            subject,
            heading,
            body,
            footnote: 'Vous recevez ce courriel parce que vous êtes concerné par un litige sur Déneige Auto.',
        });
    } catch (error) {
        console.error('[Dispute] Courriel non envoyé:', error.message);
    }
};

/**
 * Notification d'un litige : enregistree dans l'app, poussee sur le
 * telephone (FCM), envoyee en direct a l'app connectee (Socket.IO) et, avec
 * { email: true }, doublee par courriel.
 */
const sendNotification = async (userId, title, body, type, data = {}, { email = false } = {}) => {
    try {
        // Le modele limite le titre a 100 et le message a 500 caracteres
        await Notification.createNotification({
            userId,
            title: title.length > 100 ? `${title.slice(0, 99)}…` : title,
            message: body.length > 500 ? `${body.slice(0, 499)}…` : body,
            type,
            priority: type === 'dispute' ? 'high' : 'normal',
            ...(data.reservationId && /^[a-f0-9]{24}$/i.test(String(data.reservationId))
                && { reservationId: data.reservationId }),
            metadata: data,
        });
    } catch (error) {
        console.error('Error sending notification:', error);
    }
    if (email) {
        await emailUser(userId, `${title.replace(/^[^\p{L}\d]+/u, '')} - Déneige Auto`, title.replace(/^[^\p{L}\d]+/u, ''), body);
    }
};

// Notifier tous les admins
const notifyAllAdmins = async (title, body, type, data = {}) => {
    try {
        // Récupérer tous les admins avec leurs tokens FCM
        const admins = await User.find({ role: 'admin' }).select('_id fcmToken notificationSettings');

        // Créer des notifications en base pour chaque admin
        const notifications = admins.map(admin => ({
            userId: admin._id,
            title,
            message: body,
            type,
            priority: 'high',
            metadata: data,
        }));

        if (notifications.length > 0) {
            await Notification.insertMany(notifications);
        }

        // Envoyer les push notifications aux admins qui ont des tokens FCM valides
        const fcmTokens = admins
            .filter(admin => admin.fcmToken && admin.notificationSettings?.pushEnabled !== false)
            .map(admin => admin.fcmToken);

        if (fcmTokens.length > 0) {
            const result = await sendMulticastNotification(fcmTokens, title, body, { ...data, type });

            // Nettoyer les tokens invalides
            if (result?.invalidTokens?.length > 0) {
                await User.updateMany(
                    { fcmToken: { $in: result.invalidTokens } },
                    { fcmToken: null }
                );
                console.log(`[Dispute] Removed ${result.invalidTokens.length} invalid admin FCM tokens`);
            }
        }

        console.log(`[Dispute] Notified ${admins.length} admins: ${title}`);
    } catch (error) {
        console.error('Error notifying admins:', error);
    }
};

// Appliquer une pénalité à un utilisateur
const applyPenalty = async (userId, penaltyType, reason, adminId = null) => {
    const user = await User.findById(userId);
    if (!user) return null;

    const isWorker = user.role === 'snowWorker';
    const profile = isWorker ? 'workerProfile' : 'clientProfile';

    let suspensionDays = 0;
    let isPermanent = false;

    switch (penaltyType) {
        case 'warning':
            if (isWorker) {
                user.workerProfile.warningCount += 1;
            } else {
                user.clientProfile.warningCount += 1;
                user.clientProfile.warnings.push({
                    reason,
                    issuedAt: new Date(),
                    issuedBy: adminId,
                });
            }
            break;
        case 'suspension_3days':
            suspensionDays = 3;
            break;
        case 'suspension_7days':
            suspensionDays = 7;
            break;
        case 'suspension_30days':
            suspensionDays = 30;
            break;
        case 'permanent_ban':
            isPermanent = true;
            break;
    }

    if (suspensionDays > 0 || isPermanent) {
        if (isWorker) {
            user.workerProfile.isSuspended = true;
            user.workerProfile.suspensionReason = reason;
            user.workerProfile.suspendedUntil = isPermanent
                ? new Date('2099-12-31')
                : new Date(Date.now() + suspensionDays * 24 * 60 * 60 * 1000);
        } else {
            user.isSuspended = true;
            user.suspensionReason = reason;
            user.suspendedUntil = isPermanent
                ? new Date('2099-12-31')
                : new Date(Date.now() + suspensionDays * 24 * 60 * 60 * 1000);
        }
    }

    // Mettre à jour le score de fiabilité
    if (isWorker) {
        user.workerProfile.reliabilityScore = Math.max(0, user.workerProfile.reliabilityScore - 10);
    } else {
        user.clientProfile.reliabilityScore = Math.max(0, user.clientProfile.reliabilityScore - 10);
    }

    await user.save();

    // Générer la notification de pénalité personnalisée
    const penaltyNotification = generatePenaltyNotification(penaltyType, suspensionDays, isPermanent, reason, isWorker);

    // Notifier l'utilisateur
    await sendNotification(
        userId,
        penaltyNotification.title,
        penaltyNotification.message,
        'penalty',
        {},
        { email: true },
    );

    return { penaltyType, suspensionDays, isPermanent };
};

// Lever une sanction de litige annulee en appel. Une suspension n'est levee
// que si elle vient bien de ce litige (pas d'une autre decision depuis).
const liftPenalty = async (userId, penaltyType, disputeId) => {
    if (!penaltyType || penaltyType === 'none') return false;
    const user = await User.findById(userId);
    if (!user) return false;
    const isWorker = user.role === 'snowWorker';
    const profile = isWorker ? user.workerProfile : user.clientProfile;
    if (!profile) return false;
    const fromThisDispute = (reason) => (reason || '').startsWith(`Litige #${disputeId}`);

    if (penaltyType === 'warning') {
        profile.warningCount = Math.max(0, (profile.warningCount || 0) - 1);
        if (!isWorker && Array.isArray(profile.warnings)) {
            profile.warnings = profile.warnings.filter((w) => !fromThisDispute(w.reason));
        }
    } else if (isWorker) {
        if (profile.isSuspended && fromThisDispute(profile.suspensionReason)) {
            profile.isSuspended = false;
            profile.suspendedUntil = null;
            profile.suspensionReason = null;
        }
    } else if (user.isSuspended && fromThisDispute(user.suspensionReason)) {
        user.isSuspended = false;
        user.suspendedUntil = null;
        user.suspensionReason = null;
    }
    profile.reliabilityScore = Math.min(100, (profile.reliabilityScore || 0) + 10);
    await user.save();
    return true;
};

// No-show : compte seulement les absences confirmees (pas les signalements)
const setNoShowOutcome = async (workerId, disputeId, confirmed, wasConfirmed = false) => {
    const delta = (confirmed ? 1 : 0) - (wasConfirmed ? 1 : 0);
    await User.updateOne(
        { _id: workerId, 'workerProfile.noShowHistory.disputeId': disputeId },
        {
            $set: {
                'workerProfile.noShowHistory.$.resolved': true,
                'workerProfile.noShowHistory.$.resolution': confirmed ? 'confirmed' : 'dismissed',
            },
            ...(delta !== 0 && { $inc: { 'workerProfile.noShowCount': delta } }),
        },
    );
};

// Litiges gagnes / perdus de chaque partie (delta -1 pour annuler une decision)
const updateOutcomeStats = async (dispute, favoredClaimant, delta = 1) => {
    const field = (party, won) => `${party.role === 'client' ? 'clientProfile' : 'workerProfile'}.disputes${won ? 'Won' : 'Lost'}`;
    const id = (party) => party.user?._id || party.user;
    await User.updateOne({ _id: id(dispute.claimant) }, { $inc: { [field(dispute.claimant, favoredClaimant)]: delta } });
    await User.updateOne({ _id: id(dispute.respondent) }, { $inc: { [field(dispute.respondent, !favoredClaimant)]: delta } });
};

// Générer le message de notification pour les pénalités
const generatePenaltyNotification = (penaltyType, suspensionDays, isPermanent, reason, isWorker) => {
    const role = isWorker ? 'déneigeur' : 'client';

    if (isPermanent) {
        return {
            title: '🚫 Compte définitivement suspendu',
            message: `Votre compte ${role} a été définitivement suspendu suite à des infractions répétées. Motif: ${reason}. Si vous pensez qu'il s'agit d'une erreur, contactez notre support.`,
        };
    }

    if (suspensionDays > 0) {
        const endDate = new Date(Date.now() + suspensionDays * 24 * 60 * 60 * 1000);
        const formattedDate = endDate.toLocaleDateString('fr-CA', { day: 'numeric', month: 'long', year: 'numeric' });

        return {
            title: `⏸️ Compte suspendu pour ${suspensionDays} jours`,
            message: `Votre compte ${role} est temporairement suspendu jusqu'au ${formattedDate}. Motif: ${reason}. Après cette période, vous pourrez reprendre vos activités normalement.`,
        };
    }

    // Avertissement
    return {
        title: '⚠️ Avertissement sur votre compte',
        message: `Un avertissement a été ajouté à votre compte ${role}. Motif: ${reason}. Veuillez noter que des avertissements répétés peuvent mener à une suspension de votre compte.`,
    };
};

// Déterminer la pénalité en fonction de l'historique
const determinePenalty = (type, count) => {
    const config = PENALTY_CONFIG[type];
    if (!config) return 'warning';

    if (count <= 1) return config.first || 'warning';
    if (count === 2) return config.second || 'warning';
    if (count === 3) return config.third || 'suspension_3days';
    if (count === 4) return config.fourth || 'suspension_7days';
    return config.fifth || 'suspension_30days';
};

// Traiter un remboursement. Quand le litige vise le deneigeur
// (chargeWorker), sa part du montant rembourse lui est reprise.
const processRefund = async (reservation, amount, reason, { chargeWorker = false, idempotencyKey } = {}) => {
    try {
        if (!reservation.paymentIntentId) {
            return { success: false, error: 'Pas de paiement à rembourser' };
        }

        const refund = await stripe.refunds.create(
            {
                payment_intent: reservation.paymentIntentId,
                amount: Math.round(amount * 100), // Stripe utilise les centimes
                reason: 'requested_by_customer',
                metadata: {
                    reservationId: reservation._id.toString(),
                    disputeReason: reason,
                },
            },
            // Une decision ne rembourse qu'une fois, meme si elle est renvoyee
            idempotencyKey ? { idempotencyKey } : undefined,
        );

        // Mettre à jour la réservation (statut selon le total deja rembourse)
        const totalRefunded = round2((reservation.refundAmount || 0) + amount);
        reservation.paymentStatus = totalRefunded >= reservation.totalPrice - 0.005 ? 'refunded' : 'partially_refunded';
        reservation.refundAmount = totalRefunded;
        reservation.refundedAt = new Date();
        await reservation.save();

        let recovered = 0;
        if (chargeWorker) {
            const recovery = await recoverWorkerShare(reservation, amount, reason);
            recovered = recovery.recovered;
            if (recovery.error) console.error('[dispute] Part du déneigeur non reprise:', recovery.error);
        }

        return { success: true, refundId: refund.id, amount, workerShareRecovered: recovered };
    } catch (error) {
        console.error('Error processing refund:', error);
        return { success: false, error: error.message };
    }
};

// Générer le message de notification pour le plaignant
const generateClaimantNotification = (decision, refundAmount, disputeType, { refundFailed = false } = {}) => {
    const disputeTypeLabels = {
        no_show: 'absence du déneigeur',
        incomplete_work: 'travail incomplet',
        quality_issue: 'qualité du travail',
        late_arrival: 'retard',
        damage: 'dommages',
        wrong_location: 'mauvais emplacement',
        overcharge: 'surfacturation',
        unprofessional: 'comportement inapproprié',
        vehicle_not_found: 'véhicule introuvable',
        other: 'votre réclamation',
    };

    const typeLabel = disputeTypeLabels[disputeType] || 'votre réclamation';

    // Stripe a refuse le remboursement : ne pas annoncer un credit sur la carte
    if (refundFailed && refundAmount > 0) {
        return {
            title: '📋 Décision concernant votre litige',
            message: `Suite à l'examen de votre litige concernant ${typeLabel}, un remboursement de ${refundAmount.toFixed(2)}$ vous est accordé. Il est en cours de traitement : nous vous préviendrons dès qu'il sera envoyé sur votre carte.`,
        };
    }

    switch (decision) {
        case 'favor_claimant':
            return {
                title: '✅ Litige résolu en votre faveur',
                message: refundAmount > 0
                    ? `Bonne nouvelle! Suite à l'examen de votre litige concernant ${typeLabel}, nous avons décidé en votre faveur. Un remboursement de ${refundAmount.toFixed(2)}$ sera crédité sur votre carte sous 5-10 jours ouvrables.`
                    : `Bonne nouvelle! Suite à l'examen de votre litige concernant ${typeLabel}, nous avons décidé en votre faveur. Les mesures appropriées ont été prises.`,
            };

        case 'full_refund':
            return {
                title: '💰 Remboursement complet accordé',
                message: `Suite à votre réclamation concernant ${typeLabel}, nous vous accordons un remboursement complet de ${refundAmount.toFixed(2)}$. Le montant sera crédité sur votre carte sous 5-10 jours ouvrables.`,
            };

        case 'partial_refund':
            return {
                title: '💵 Remboursement partiel accordé',
                message: `Après examen de votre litige concernant ${typeLabel}, nous vous accordons un remboursement partiel de ${refundAmount.toFixed(2)}$. Le montant sera crédité sur votre carte sous 5-10 jours ouvrables.`,
            };

        case 'favor_respondent':
            return {
                title: '📋 Décision concernant votre litige',
                message: `Après examen approfondi de votre réclamation concernant ${typeLabel}, nous n'avons pas pu confirmer les faits rapportés. Aucun remboursement ne sera effectué. Vous pouvez faire appel dans les 72h si vous avez des éléments supplémentaires.`,
            };

        case 'no_action':
            return {
                title: '📋 Litige examiné - Aucune action',
                message: `Après examen de votre litige concernant ${typeLabel}, nous avons conclu qu'aucune action n'est nécessaire. Si vous avez des questions, n'hésitez pas à nous contacter.`,
            };

        case 'mutual_agreement':
            return {
                title: '🤝 Accord trouvé',
                message: refundAmount > 0
                    ? `Un accord a été trouvé concernant votre litige. Un remboursement de ${refundAmount.toFixed(2)}$ vous sera crédité sous 5-10 jours ouvrables.`
                    : `Un accord a été trouvé concernant votre litige. Merci de votre compréhension.`,
            };

        default:
            return {
                title: '📋 Litige résolu',
                message: refundAmount > 0
                    ? `Votre litige a été résolu. Un remboursement de ${refundAmount.toFixed(2)}$ sera effectué.`
                    : `Votre litige a été résolu. Merci de votre patience.`,
            };
    }
};

// Générer le message de notification pour le défenseur
const generateRespondentNotification = (decision, penalty, disputeType, claimantRole) => {
    const isWorkerDefendant = claimantRole === 'client';

    const disputeTypeLabels = {
        no_show: 'absence signalée',
        incomplete_work: 'travail incomplet signalé',
        quality_issue: 'qualité du travail',
        late_arrival: 'retard signalé',
        damage: 'dommages signalés',
        wrong_location: 'erreur d\'emplacement',
        overcharge: 'surfacturation signalée',
        unprofessional: 'comportement signalé',
        other: 'réclamation',
    };

    const penaltyLabels = {
        warning: 'Un avertissement a été ajouté à votre dossier.',
        suspension_3days: 'Votre compte est suspendu pour 3 jours.',
        suspension_7days: 'Votre compte est suspendu pour 7 jours.',
        suspension_30days: 'Votre compte est suspendu pour 30 jours.',
        permanent_ban: 'Votre compte a été définitivement suspendu.',
    };

    const typeLabel = disputeTypeLabels[disputeType] || 'réclamation';
    const penaltyMessage = penalty && penalty !== 'none' ? ` ${penaltyLabels[penalty] || ''}` : '';

    switch (decision) {
        case 'favor_claimant':
        case 'full_refund':
            return {
                title: '⚠️ Litige résolu - Décision défavorable',
                message: isWorkerDefendant
                    ? `Le litige concernant ${typeLabel} a été résolu en faveur du client.${penaltyMessage} Nous vous encourageons à maintenir un service de qualité.`
                    : `Le litige concernant ${typeLabel} a été résolu en faveur du plaignant.${penaltyMessage}`,
            };

        case 'partial_refund':
            return {
                title: '📋 Litige résolu - Remboursement partiel',
                message: isWorkerDefendant
                    ? `Le litige concernant ${typeLabel} a abouti à un remboursement partiel au client.${penaltyMessage} Aucune faute majeure n'a été retenue.`
                    : `Le litige concernant ${typeLabel} a abouti à un remboursement partiel.${penaltyMessage}`,
            };

        case 'favor_respondent':
            return {
                title: '✅ Litige résolu en votre faveur',
                message: isWorkerDefendant
                    ? `Bonne nouvelle! Le litige concernant ${typeLabel} a été résolu en votre faveur. Aucune mesure n'a été prise contre vous. Continuez votre excellent travail!`
                    : `Le litige concernant ${typeLabel} a été résolu en votre faveur. Aucune mesure n'a été prise.`,
            };

        case 'no_action':
            return {
                title: '📋 Litige classé sans suite',
                message: `Le litige concernant ${typeLabel} a été classé sans suite. Aucune action n'a été prise contre vous.`,
            };

        case 'mutual_agreement':
            return {
                title: '🤝 Accord trouvé',
                message: `Un accord a été trouvé concernant le litige.${penaltyMessage} Merci de votre coopération.`,
            };

        default:
            return {
                title: '📋 Litige résolu',
                message: `Le litige concernant ${typeLabel} a été résolu.${penaltyMessage}`,
            };
    }
};

// ============== MAIN CONTROLLER FUNCTIONS ==============

// @desc    Signaler un no-show (déneigeur pas venu)
// @route   POST /api/disputes/report-no-show/:reservationId
// @access  Private (client only)
exports.reportNoShow = async (req, res) => {
    try {
        const { reservationId } = req.params;
        const { description, photos, gpsLocation } = req.body;

        // Vérifier que la réservation existe
        const reservation = await Reservation.findById(reservationId)
            .populate('workerId', 'firstName lastName workerProfile');

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        // Vérifier que c'est bien le client de la réservation
        if (reservation.userId.toString() !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: 'Vous n\'êtes pas autorisé à signaler cette réservation',
            });
        }

        const now = new Date();

        if (reservation.status === 'completed') {
            // Travail marque termine sans que le deneigeur soit venu : le
            // client a 24 h apres la fin pour le signaler (comme dans l'app)
            const completedAt = reservation.completedAt ? new Date(reservation.completedAt) : null;
            if (!completedAt || now - completedAt > 24 * 60 * 60 * 1000) {
                return res.status(400).json({
                    success: false,
                    message: 'Le signalement d’absence est possible jusqu’à 24 h après la fin du travail.',
                });
            }
        } else if (['assigned', 'enRoute'].includes(reservation.status)) {
            // Deneigeur attendu : 30 min de grace apres l'heure prevue
            const graceMinutes = 30;
            const departureTime = new Date(reservation.departureTime);
            if (now < new Date(departureTime.getTime() + graceMinutes * 60 * 1000)) {
                return res.status(400).json({
                    success: false,
                    message: `Vous pourrez signaler l’absence ${graceMinutes} minutes après l’heure de départ prévue.`,
                });
            }
        } else {
            return res.status(400).json({
                success: false,
                message: 'Le signalement d’absence n’est possible que si un déneigeur a été assigné.',
            });
        }

        // Vérifier si un dispute existe déjà
        const existingDispute = await Dispute.findOne({
            reservation: reservationId,
            type: 'no_show',
            status: { $nin: ['closed', 'resolved'] },
        });

        if (existingDispute) {
            return res.status(400).json({
                success: false,
                message: 'Un signalement no-show existe déjà pour cette réservation',
            });
        }

        // Analyser automatiquement les données GPS du worker
        let autoResolutionEligible = false;
        let autoResolutionReason = '';

        // Travail marque termine : la photo "apres" fournie par le deneigeur
        // doit etre examinee par un admin, pas de remboursement automatique.
        if (reservation.status === 'completed') {
            autoResolutionEligible = false;
        } else if (!reservation.workerEnRouteAt) {
            // Si le worker n'a jamais marqué "en route", c'est un no-show confirmé
            autoResolutionEligible = true;
            autoResolutionReason = 'Le déneigeur n\'a jamais commencé le trajet';
        } else if (!reservation.workerArrivedAt) {
            // Worker a commencé mais n'est jamais arrivé
            autoResolutionEligible = true;
            autoResolutionReason = 'Le déneigeur n\'est jamais arrivé sur place';
        }

        // Créer le litige
        const dispute = await Dispute.create({
            type: 'no_show',
            reservation: reservationId,
            claimant: {
                user: req.user.id,
                role: 'client',
            },
            respondent: {
                user: reservation.workerId._id,
                role: 'worker',
            },
            description: description || 'Le déneigeur n\'est pas venu effectuer le travail',
            claimedAmount: reservation.totalPrice,
            priority: 'high',
            evidence: {
                photos: photos?.map(url => ({ url, uploadedAt: new Date() })) || [],
                gpsData: gpsLocation ? {
                    claimantLocation: {
                        type: 'Point',
                        coordinates: [gpsLocation.longitude, gpsLocation.latitude],
                    },
                    timestamp: new Date(),
                } : undefined,
                timestamps: {
                    reservationCreated: reservation.createdAt,
                    workerAssigned: reservation.assignedAt,
                    workerEnRoute: reservation.workerEnRouteAt,
                    workerArrived: reservation.workerArrivedAt,
                    disputeOpened: new Date(),
                },
            },
            deadlines: {
                responseDeadline: new Date(Date.now() + DEADLINES.response * 60 * 60 * 1000),
                resolutionDeadline: new Date(Date.now() + DEADLINES.resolution * 60 * 60 * 1000),
            },
            autoResolution: {
                eligible: autoResolutionEligible,
                reason: autoResolutionReason,
            },
        });

        // Ajouter l'historique
        dispute.addHistory('created', 'Signalement no-show créé par le client', req.user.id);

        // Marquer la réservation
        reservation.noShow.reported = true;
        reservation.noShow.reportedAt = new Date();
        reservation.noShow.reportedBy = req.user.id;
        reservation.dispute.hasDispute = true;
        reservation.dispute.disputeId = dispute._id;
        reservation.dispute.disputeType = 'no_show';
        reservation.dispute.disputeStatus = 'open';
        reservation.dispute.disputeOpenedAt = new Date();
        await reservation.save();

        // Mettre à jour les stats du worker
        const worker = await User.findById(reservation.workerId._id);
        if (worker) {
            // noShowCount n'augmente qu'une fois l'absence confirmee
            worker.workerProfile.noShowHistory.push({
                reservationId,
                reportedAt: new Date(),
                disputeId: dispute._id,
                resolved: false,
                resolution: 'pending',
            });
            worker.workerProfile.disputesAgainst = (worker.workerProfile.disputesAgainst || 0) + 1;
            await worker.save();
        }

        // Mettre à jour les stats du client
        const client = await User.findById(req.user.id);
        if (client) {
            client.clientProfile.noShowReports = (client.clientProfile.noShowReports || 0) + 1;
            client.clientProfile.totalDisputes = (client.clientProfile.totalDisputes || 0) + 1;
            await client.save();
        }

        await dispute.save();

        // Deneigeur jamais arrive : meme issue qu'un travail expire (annule,
        // client rembourse en entier, 3 points de fiabilite), tout de suite.
        // Le client n'a pas a attendre la reponse du deneigeur, comme sur les
        // plateformes de livraison quand le livreur ne se presente pas.
        let autoResolved = false;
        if (autoResolutionEligible) {
            const fresh = await Reservation.findById(reservationId)
                .populate('userId', 'firstName lastName email fcmToken')
                .populate('workerId', 'firstName lastName fcmToken')
                .populate('vehicle', 'make model');
            const result = await cancelExpiredJob(fresh, {
                now: true,
                cancelReason: 'Déneigeur absent (signalé par le client)',
                notifyClient: false,
            });

            if (result.action === 'cancelled') {
                autoResolved = true;
                dispute.status = 'resolved';
                dispute.resolution = {
                    decision: 'favor_claimant',
                    refundAmount: reservation.totalPrice,
                    refundProcessed: Boolean(result.refunded),
                    refundProcessedAt: result.refunded ? new Date() : undefined,
                    notes: `Résolution automatique : ${autoResolutionReason}`,
                    resolvedAt: new Date(),
                };
                dispute.autoResolution.processedAt = new Date();
                dispute.deadlines.appealDeadline = new Date(Date.now() + DEADLINES.appeal * 60 * 60 * 1000);
                dispute.addHistory('resolved', 'Absence confirmée : réservation annulée et remboursée', null);
                await dispute.save();
                // Absence confirmee : comptee, et le litige compte comme perdu
                await setNoShowOutcome(reservation.workerId._id, dispute._id, true);
                await updateOutcomeStats(dispute, true, 1);
                await Reservation.updateOne({ _id: reservationId }, { 'dispute.disputeStatus': 'resolved' });

                await sendNotification(
                    req.user.id,
                    'Absence du déneigeur confirmée',
                    result.refunded
                        ? `Votre réservation est annulée et ${reservation.totalPrice.toFixed(2)} $ vous sont remboursés en entier (5 à 10 jours ouvrables selon votre banque).`
                        : `Votre réservation est annulée. Le remboursement complet de ${reservation.totalPrice.toFixed(2)} $ est en cours.`,
                    'dispute',
                    { disputeId: dispute._id, reservationId }
                );
            }
        }

        // Travail marque termine ou deneigeur arrive : un admin tranche
        if (!autoResolved) {
            const clientName = client ? `${client.firstName} ${client.lastName}` : 'Un client';
            const departureTimeStr = reservation.departureTime.toLocaleString('fr-CA', {
                day: 'numeric',
                month: 'long',
                hour: '2-digit',
                minute: '2-digit',
                timeZone: 'America/Toronto',
            });

            await sendNotification(
                reservation.workerId._id,
                'Signalement d\'absence',
                `${clientName} signale que vous n'êtes pas venu pour le déneigement prévu le ${departureTimeStr}. Donnez votre version dans les ${DEADLINES.response} h depuis vos litiges : un administrateur examinera le dossier avant toute décision.`,
                'dispute',
                { disputeId: dispute._id, reservationId, urgent: true },
                { email: true },
            );
        }

        res.status(201).json({
            success: true,
            message: 'Signalement no-show créé avec succès',
            dispute: {
                id: dispute._id,
                status: dispute.status,
                autoResolutionEligible,
                autoResolutionReason,
                autoResolved,
            },
        });
    } catch (error) {
        console.error('Error reporting no-show:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// @desc    Créer un litige général
// @route   POST /api/disputes
// @access  Private
exports.createDispute = async (req, res) => {
    try {
        const {
            reservationId,
            type,
            description,
            photos,
            gpsLocation,
        } = req.body;

        // Validation
        if (!reservationId || !type || !description) {
            return res.status(400).json({
                success: false,
                message: 'Réservation, type et description sont requis',
            });
        }

        // Vérifier la réservation
        const reservation = await Reservation.findById(reservationId)
            .populate('userId', 'firstName lastName')
            .populate('workerId', 'firstName lastName');

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        // Déterminer qui est le plaignant et le défendeur
        const isClient = reservation.userId._id.toString() === req.user.id;
        const isWorker = reservation.workerId?._id.toString() === req.user.id;

        if (!isClient && !isWorker) {
            return res.status(403).json({
                success: false,
                message: 'Vous n\'êtes pas partie prenante de cette réservation',
            });
        }

        // Un litige oppose le client et le deneigeur : il en faut un
        if (!reservation.workerId) {
            return res.status(400).json({
                success: false,
                code: 'NO_WORKER',
                message: 'Un litige est possible une fois qu’un déneigeur a accepté la réservation.',
            });
        }

        // L'absence a son propre parcours (delais et resolution automatique)
        if (type === 'no_show') {
            return res.status(400).json({
                success: false,
                code: 'USE_NO_SHOW_REPORT',
                message: 'Pour une absence du déneigeur, utilisez « Le déneigeur n’est pas venu ».',
            });
        }

        // Jusqu'a 24 h apres la fin du travail (ou l'annulation)
        const reference = reservation.completedAt || reservation.cancelledAt;
        if (reference && Date.now() - new Date(reference).getTime() > DISPUTE_WINDOW_HOURS * 60 * 60 * 1000) {
            return res.status(400).json({
                success: false,
                code: 'DISPUTE_WINDOW_CLOSED',
                message: `Un litige peut être ouvert jusqu’à ${DISPUTE_WINDOW_HOURS} h après la fin du service.`,
            });
        }

        // Vérifier si un dispute similaire existe déjà
        const existingDispute = await Dispute.findOne({
            reservation: reservationId,
            type,
            status: { $nin: ['closed', 'resolved'] },
        });

        if (existingDispute) {
            return res.status(400).json({
                success: false,
                message: 'Un litige de ce type existe déjà pour cette réservation',
            });
        }

        // Déterminer la priorité
        let priority = 'medium';
        if (['no_show', 'damage'].includes(type)) priority = 'high';
        if (type === 'other') priority = 'low';

        // Créer le litige
        const dispute = await Dispute.create({
            type,
            reservation: reservationId,
            claimant: {
                user: req.user.id,
                role: isClient ? 'client' : 'worker',
            },
            respondent: {
                user: isClient ? reservation.workerId._id : reservation.userId._id,
                role: isClient ? 'worker' : 'client',
            },
            description,
            priority,
            evidence: {
                photos: photos?.map(url => ({ url, uploadedAt: new Date() })) || [],
                gpsData: gpsLocation ? {
                    claimantLocation: {
                        type: 'Point',
                        coordinates: [gpsLocation.longitude, gpsLocation.latitude],
                    },
                    timestamp: new Date(),
                } : undefined,
                timestamps: {
                    reservationCreated: reservation.createdAt,
                    workerAssigned: reservation.assignedAt,
                    workerEnRoute: reservation.workerEnRouteAt,
                    workerArrived: reservation.workerArrivedAt,
                    workStarted: reservation.startedAt,
                    workCompleted: reservation.completedAt,
                    disputeOpened: new Date(),
                },
            },
            deadlines: {
                responseDeadline: new Date(Date.now() + DEADLINES.response * 60 * 60 * 1000),
                resolutionDeadline: new Date(Date.now() + DEADLINES.resolution * 60 * 60 * 1000),
            },
        });

        dispute.addHistory('created', `Litige créé par ${isClient ? 'client' : 'déneigeur'}`, req.user.id);
        await dispute.save();

        // Mettre à jour la réservation
        reservation.dispute.hasDispute = true;
        reservation.dispute.disputeId = dispute._id;
        reservation.dispute.disputeType = type;
        reservation.dispute.disputeStatus = 'open';
        reservation.dispute.disputeOpenedAt = new Date();
        await reservation.save();

        // Mettre à jour les stats
        if (isClient) {
            await User.findByIdAndUpdate(req.user.id, {
                $inc: { 'clientProfile.totalDisputes': 1 },
            });
            if (reservation.workerId) {
                await User.findByIdAndUpdate(reservation.workerId._id, {
                    $inc: { 'workerProfile.disputesAgainst': 1, 'workerProfile.totalDisputes': 1 },
                });
            }
        } else {
            await User.findByIdAndUpdate(req.user.id, {
                $inc: { 'workerProfile.totalDisputes': 1 },
            });
            await User.findByIdAndUpdate(reservation.userId._id, {
                $inc: { 'clientProfile.totalDisputes': 1 },
            });
        }

        // Générer la notification pour le défendeur
        const disputeTypeLabels = {
            no_show: 'absence',
            incomplete_work: 'travail incomplet',
            quality_issue: 'qualité du travail',
            late_arrival: 'retard',
            damage: 'dommages',
            wrong_location: 'erreur d\'emplacement',
            overcharge: 'surfacturation',
            unprofessional: 'comportement inapproprié',
            other: 'autre motif',
        };

        const typeLabel = disputeTypeLabels[type] || type;
        const claimantName = isClient
            ? `${reservation.userId.firstName} ${reservation.userId.lastName}`
            : `${reservation.workerId?.firstName || ''} ${reservation.workerId?.lastName || ''}`;
        const claimantRole = isClient ? 'Le client' : 'Le déneigeur';

        // Notifier le défendeur
        await sendNotification(
            isClient ? reservation.workerId._id : reservation.userId._id,
            '📋 Nouveau litige ouvert contre vous',
            `${claimantRole} ${claimantName} a ouvert un litige pour: ${typeLabel}. Vous avez ${DEADLINES.response}h pour présenter votre version des faits. Consultez l'application pour plus de détails et répondre au litige.`,
            'dispute',
            { disputeId: dispute._id, reservationId, type },
            { email: true },
        );

        res.status(201).json({
            success: true,
            message: 'Litige créé avec succès',
            dispute,
        });
    } catch (error) {
        console.error('Error creating dispute:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// @desc    Obtenir mes litiges
// @route   GET /api/disputes/my-disputes
// @access  Private
exports.getMyDisputes = async (req, res) => {
    try {
        const { status, type, page = 1, limit = 20 } = req.query;

        const query = {
            $or: [
                { 'claimant.user': req.user.id },
                { 'respondent.user': req.user.id },
            ],
        };

        if (status) query.status = status;
        if (type) query.type = type;

        const disputes = await Dispute.find(query)
            .populate('reservation', 'departureTime totalPrice status location')
            .populate('claimant.user', 'firstName lastName')
            .populate('respondent.user', 'firstName lastName')
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(parseInt(limit));

        const total = await Dispute.countDocuments(query);

        res.json({
            success: true,
            disputes,
            pagination: {
                page: parseInt(page),
                limit: parseInt(limit),
                total,
                pages: Math.ceil(total / limit),
            },
        });
    } catch (error) {
        console.error('Error getting disputes:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

/**
 * Ce qu'une partie voit d'un litige : ni les coordonnees de l'autre partie,
 * ni la part du deneigeur, la commission ou les details du paiement, ni les
 * notes internes de l'admin. Le prix paye n'est montre qu'au client.
 */
const partyView = (dispute, userId) => {
    const d = dispute.toObject();
    const person = (u) => (u && u._id ? { _id: u._id, firstName: u.firstName, lastName: u.lastName } : u);
    d.claimant = { ...d.claimant, user: person(d.claimant?.user) };
    d.respondent = { ...d.respondent, user: person(d.respondent?.user) };

    const r = d.reservation;
    if (r && r._id) {
        const isClient = String(r.userId) === String(userId);
        d.reservation = {
            _id: r._id,
            status: r.status,
            departureTime: r.departureTime,
            deadlineTime: r.deadlineTime,
            completedAt: r.completedAt,
            cancelledAt: r.cancelledAt,
            customLocation: r.customLocation,
            location: r.location?.address ? { address: r.location.address } : undefined,
            serviceOptions: r.serviceOptions,
            photos: r.photos,
            ...(isClient && { totalPrice: r.totalPrice }),
        };
    }

    // Chaque partie ne voit que ses echanges avec l'equipe
    const side = String(d.claimant?.user?._id || d.claimant?.user) === String(userId) ? 'claimant' : 'respondent';
    d.messages = (d.messages || [])
        .filter((m) => m.audience === side)
        .map(({ _id, authorRole, text, createdAt }) => ({ _id, authorRole, text, createdAt }));

    delete d.adminNotes;
    delete d.aiAnalysis;
    for (const h of d.history || []) {
        if (h.performedBy && h.performedBy._id) h.performedBy = { _id: h.performedBy._id, firstName: h.performedBy.firstName };
    }
    if (d.resolution?.resolvedBy?._id) d.resolution.resolvedBy = undefined;
    return d;
};

/**
 * Le deneigeur en route ne trouve pas le vehicule (ou ne joint pas le client)
 * et annule : un litige est ouvert d'office pour que l'admin verifie, et le
 * client peut le contester (frais d'annulation rendus s'il a raison).
 */
exports.openVehicleNotFoundDispute = async (reservation, { workerId, description, cancellationFee }) => {
    const now = new Date();
    const dispute = await Dispute.create({
        type: 'vehicle_not_found',
        reservation: reservation._id,
        claimant: { user: workerId, role: 'worker' },
        respondent: { user: reservation.userId?._id || reservation.userId, role: 'client' },
        description: description || 'Véhicule introuvable sur place et client injoignable.',
        priority: 'medium',
        status: 'pending_response',
        claimedAmount: cancellationFee || 0,
        evidence: {
            timestamps: {
                reservationCreated: reservation.createdAt,
                workerAssigned: reservation.assignedAt,
                workerEnRoute: reservation.workerEnRouteAt,
                disputeOpened: now,
            },
        },
        deadlines: {
            responseDeadline: new Date(now.getTime() + DEADLINES.response * 60 * 60 * 1000),
            resolutionDeadline: new Date(now.getTime() + DEADLINES.resolution * 60 * 60 * 1000),
        },
    });
    dispute.addHistory('created', 'Ouvert automatiquement : véhicule introuvable (annulation du déneigeur)', workerId);
    await dispute.save();

    await Reservation.findByIdAndUpdate(reservation._id, {
        'dispute.hasDispute': true,
        'dispute.disputeId': dispute._id,
        'dispute.disputeType': 'vehicle_not_found',
        'dispute.disputeStatus': 'open',
        'dispute.disputeOpenedAt': now,
    });
    return dispute;
};

/**
 * Litiges dont le delai de reponse est passe sans reponse : les admins sont
 * prevenus une fois, pour trancher avec les elements du dossier.
 */
exports.alertOverdueResponses = async () => {
    const overdue = await Dispute.find({
        status: { $in: ['open', 'pending_response'] },
        'deadlines.responseDeadline': { $lt: new Date() },
        'response.submittedAt': { $exists: false },
        responseOverdueAlertedAt: null,
    }).limit(50);

    for (const dispute of overdue) {
        // Une seule alerte, meme si deux taches tournent en meme temps
        const claimed = await Dispute.updateOne(
            { _id: dispute._id, responseOverdueAlertedAt: null },
            { $set: { responseOverdueAlertedAt: new Date(), status: 'under_review' } },
        );
        if (!claimed.modifiedCount) continue;
        await notifyAllAdmins(
            'Litige à trancher : pas de réponse',
            `Le litige #${dispute._id} n'a pas reçu de réponse dans les ${DEADLINES.response} h. Tranchez avec les éléments du dossier.`,
            'systemNotification',
            { disputeId: dispute._id.toString() }
        );
    }
    return overdue.length;
};

// @desc    Obtenir les détails d'un litige
// @route   GET /api/disputes/:id
// @access  Private
exports.getDisputeDetails = async (req, res) => {
    try {
        const dispute = await Dispute.findById(req.params.id)
            .populate('reservation')
            .populate('claimant.user', 'firstName lastName email phoneNumber')
            .populate('respondent.user', 'firstName lastName email phoneNumber')
            .populate('resolution.resolvedBy', 'firstName lastName')
            .populate('adminNotes.addedBy', 'firstName lastName')
            .populate('history.performedBy', 'firstName lastName');

        if (!dispute) {
            return res.status(404).json({
                success: false,
                message: 'Litige non trouvé',
            });
        }

        // Vérifier l'accès (partie prenante ou admin)
        const isParty =
            dispute.claimant.user._id.toString() === req.user.id ||
            dispute.respondent.user._id.toString() === req.user.id;
        const isAdmin = req.user.role === 'admin';

        if (!isParty && !isAdmin) {
            return res.status(403).json({
                success: false,
                message: 'Accès non autorisé',
            });
        }

        res.json({
            success: true,
            dispute: isAdmin ? dispute : partyView(dispute, req.user.id),
        });
    } catch (error) {
        console.error('Error getting dispute details:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// @desc    Répondre à un litige (défendeur)
// @route   POST /api/disputes/:id/respond
// @access  Private
exports.respondToDispute = async (req, res) => {
    try {
        const { text, photos } = req.body;

        if (!text || text.length < 20) {
            return res.status(400).json({
                success: false,
                message: 'La réponse doit contenir au moins 20 caractères',
            });
        }

        const dispute = await Dispute.findById(req.params.id);

        if (!dispute) {
            return res.status(404).json({
                success: false,
                message: 'Litige non trouvé',
            });
        }

        // Vérifier que c'est le défendeur
        if (dispute.respondent.user.toString() !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: 'Seul le défendeur peut répondre au litige',
            });
        }

        // Vérifier que le litige est encore ouvert
        if (!['open', 'under_review', 'pending_response'].includes(dispute.status)) {
            return res.status(400).json({
                success: false,
                message: 'Ce litige ne peut plus recevoir de réponse',
            });
        }

        // Le delai annonce (48 h) est tenu : apres, l'admin tranche sans reponse
        if (dispute.deadlines?.responseDeadline && new Date() > dispute.deadlines.responseDeadline) {
            return res.status(400).json({
                success: false,
                code: 'RESPONSE_DEADLINE_PASSED',
                message: `Le délai de ${DEADLINES.response} h pour répondre est passé. Notre équipe va trancher avec les éléments du dossier.`,
            });
        }

        // Vérifier si pas déjà répondu
        if (dispute.response?.submittedAt) {
            return res.status(400).json({
                success: false,
                message: 'Vous avez déjà répondu à ce litige',
            });
        }

        // Enregistrer la réponse
        // Garde les preuves deja ajoutees par le defendeur avant sa reponse
        dispute.response = {
            text,
            submittedAt: new Date(),
            photos: [
                ...(dispute.response?.photos || []),
                ...(photos || []).map(url => ({ url, uploadedAt: new Date() })),
            ],
        };

        dispute.status = 'under_review';
        dispute.addHistory('response_submitted', 'Réponse soumise par le défendeur', req.user.id);
        await dispute.save();

        // Notifier le plaignant avec un message personnalisé
        const respondentRole = dispute.respondent.role === 'worker' ? 'Le déneigeur' : 'Le client';
        const disputeTypeLabelsResponse = {
            no_show: 'absence',
            incomplete_work: 'travail incomplet',
            quality_issue: 'qualité du travail',
            late_arrival: 'retard',
            damage: 'dommages',
            wrong_location: 'erreur d\'emplacement',
            overcharge: 'surfacturation',
            unprofessional: 'comportement inapproprié',
            vehicle_not_found: 'véhicule introuvable',
        other: 'votre réclamation',
        };
        const typeLabelResponse = disputeTypeLabelsResponse[dispute.type] || dispute.type;

        await sendNotification(
            dispute.claimant.user,
            '💬 Réponse reçue à votre litige',
            `${respondentRole} a répondu à votre litige concernant ${typeLabelResponse}. Notre équipe va maintenant examiner les deux versions et prendra une décision dans les plus brefs délais. Vous serez notifié dès qu'une décision sera prise.`,
            'dispute',
            { disputeId: dispute._id, type: dispute.type }
        );

        res.json({
            success: true,
            message: 'Réponse enregistrée avec succès',
            dispute,
        });
    } catch (error) {
        console.error('Error responding to dispute:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// @desc    Ajouter des preuves à un litige
// @route   POST /api/disputes/:id/evidence
// @access  Private
exports.addEvidence = async (req, res) => {
    try {
        const { photos, documents, description } = req.body;

        const dispute = await Dispute.findById(req.params.id);

        if (!dispute) {
            return res.status(404).json({
                success: false,
                message: 'Litige non trouvé',
            });
        }

        // Vérifier que l'utilisateur est partie prenante
        const isClaimant = dispute.claimant.user.toString() === req.user.id;
        const isRespondent = dispute.respondent.user.toString() === req.user.id;

        if (!isClaimant && !isRespondent) {
            return res.status(403).json({
                success: false,
                message: 'Accès non autorisé',
            });
        }

        // Vérifier que le litige est encore ouvert
        if (['resolved', 'closed'].includes(dispute.status)) {
            return res.status(400).json({
                success: false,
                message: 'Ce litige est fermé',
            });
        }

        // Ajouter les preuves : celles du defendeur vont avec sa reponse,
        // sinon l'admin les voyait comme des preuves du plaignant
        if (photos?.length) {
            const added = photos.map(url => ({ url, uploadedAt: new Date(), description }));
            if (isRespondent) {
                if (!dispute.response) dispute.response = {};
                dispute.response.photos = [...(dispute.response.photos || []), ...added];
            } else {
                dispute.evidence.photos.push(...added);
            }
        }

        if (documents?.length) {
            dispute.evidence.documents.push(
                ...documents.map(doc => ({ ...doc, uploadedAt: new Date() }))
            );
        }

        dispute.addHistory('evidence_added', `Preuves ajoutées par ${isClaimant ? 'plaignant' : 'défendeur'}`, req.user.id);
        await dispute.save();

        res.json({
            success: true,
            message: 'Preuves ajoutées avec succès',
        });
    } catch (error) {
        console.error('Error adding evidence:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// @desc    Faire appel d'une décision
// @route   POST /api/disputes/:id/appeal
// @access  Private
exports.appealDispute = async (req, res) => {
    try {
        const { reason } = req.body;

        if (!reason || reason.length < 50) {
            return res.status(400).json({
                success: false,
                message: 'La raison de l\'appel doit contenir au moins 50 caractères',
            });
        }

        const dispute = await Dispute.findById(req.params.id);

        if (!dispute) {
            return res.status(404).json({
                success: false,
                message: 'Litige non trouvé',
            });
        }

        // Vérifier que l'utilisateur peut faire appel (partie perdante)
        const isClaimant = dispute.claimant.user.toString() === req.user.id;
        const isRespondent = dispute.respondent.user.toString() === req.user.id;

        if (!isClaimant && !isRespondent) {
            return res.status(403).json({
                success: false,
                message: 'Accès non autorisé',
            });
        }

        // Vérifier que le litige est résolu
        if (dispute.status !== 'resolved') {
            return res.status(400).json({
                success: false,
                message: 'Seuls les litiges résolus peuvent faire l\'objet d\'un appel',
            });
        }

        // Vérifier que la partie peut faire appel (pas déjà gagné). Un
        // remboursement partiel donne tort en partie aux deux : chacun peut.
        const decision = dispute.resolution?.decision;
        if ((isClaimant && CLAIMANT_WINS.includes(decision)) || (isRespondent && RESPONDENT_WINS.includes(decision))) {
            return res.status(400).json({
                success: false,
                message: 'Vous ne pouvez pas faire appel d\'une décision en votre faveur',
            });
        }

        // Vérifier le délai d'appel
        // Sans date enregistree (resolution automatique, anciens litiges) :
        // 72 h apres la decision
        const resolvedAt = dispute.resolution?.resolvedAt ? new Date(dispute.resolution.resolvedAt) : null;
        const appealDeadline = dispute.deadlines?.appealDeadline
            || (resolvedAt && new Date(resolvedAt.getTime() + DEADLINES.appeal * 60 * 60 * 1000));
        if (appealDeadline && new Date() > appealDeadline) {
            return res.status(400).json({
                success: false,
                message: 'Le délai d\'appel est dépassé',
            });
        }

        // Vérifier si pas déjà en appel
        if (dispute.appeal?.isAppealed) {
            return res.status(400).json({
                success: false,
                message: 'Un appel a déjà été soumis pour ce litige',
            });
        }

        // Enregistrer l'appel
        dispute.appeal = {
            isAppealed: true,
            appealedBy: req.user.id,
            appealReason: reason,
            appealedAt: new Date(),
        };

        dispute.status = 'appealed';
        dispute.addHistory('appealed', 'Appel soumis', req.user.id);
        await dispute.save();

        // Notifier tous les admins
        await notifyAllAdmins(
            'Appel de litige',
            `Un appel a été soumis pour le litige #${dispute._id}`,
            'systemNotification',
            { disputeId: dispute._id.toString() }
        );

        res.json({
            success: true,
            message: 'Appel enregistré avec succès',
        });
    } catch (error) {
        console.error('Error appealing dispute:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// ============== ADMIN FUNCTIONS ==============

// @desc    Obtenir tous les litiges (admin)
// @route   GET /api/disputes/admin/all
// @access  Private (admin only)
exports.getAllDisputes = async (req, res) => {
    try {
        const { status, type, priority, page = 1, limit = 20, sort = '-createdAt' } = req.query;

        const query = {};
        if (status) query.status = status;
        if (type) query.type = type;
        if (priority) query.priority = priority;

        const disputes = await Dispute.find(query)
            .populate('reservation', 'departureTime totalPrice status')
            .populate('claimant.user', 'firstName lastName email')
            .populate('respondent.user', 'firstName lastName email')
            .sort(sort)
            .skip((page - 1) * limit)
            .limit(parseInt(limit));

        const total = await Dispute.countDocuments(query);
        const stats = await Dispute.getStats();

        res.json({
            success: true,
            disputes,
            stats,
            pagination: {
                page: parseInt(page),
                limit: parseInt(limit),
                total,
                pages: Math.ceil(total / limit),
            },
        });
    } catch (error) {
        console.error('Error getting all disputes:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// @desc    Résoudre un litige (admin)
// @route   POST /api/disputes/:id/resolve
// @access  Private (admin only)
exports.resolveDispute = async (req, res) => {
    try {
        const {
            decision,
            refundAmount: rawRefund,
            workerPenalty = 'none',
            clientPenalty = 'none',
            notes,
        } = req.body;
        const refundAmount = round2(Number(rawRefund) || 0);

        if (!decision) {
            return res.status(400).json({
                success: false,
                message: 'La décision est requise',
            });
        }

        const dispute = await Dispute.findById(req.params.id)
            .populate('reservation')
            .populate('claimant.user')
            .populate('respondent.user');

        if (!dispute) {
            return res.status(404).json({
                success: false,
                message: 'Litige non trouvé',
            });
        }

        if (['resolved', 'closed'].includes(dispute.status)) {
            return res.status(400).json({
                success: false,
                message: 'Ce litige est déjà fermé',
            });
        }

        // Tout ce qui peut refuser la decision est verifie AVANT de rembourser
        // ou de sanctionner : rien ne doit etre applique a moitie.
        const reservation = dispute.reservation;
        if (refundAmount > 0) {
            if (!reservation?.paymentIntentId) {
                return res.status(400).json({
                    success: false,
                    message: 'Cette réservation n’a pas de paiement à rembourser.',
                });
            }
            const refundable = round2((reservation.totalPrice || 0) - (reservation.refundAmount || 0));
            if (refundAmount > refundable + 0.005) {
                return res.status(400).json({
                    success: false,
                    code: 'REFUND_TOO_HIGH',
                    message: `Le remboursement dépasse ce qui reste remboursable (${refundable.toFixed(2)} $).`,
                });
            }
        }

        const previousStatus = dispute.status;
        const isAppeal = previousStatus === 'appealed';
        const previous = isAppeal ? (dispute.resolution?.toObject?.() || dispute.resolution || {}) : null;
        const favoredClaimant = CLAIMANT_WINS.includes(decision);

        // Une seule decision : si l'admin valide deux fois (double clic, deux
        // onglets), la seconde demande ne trouve plus le litige ouvert.
        const claimed = await Dispute.updateOne(
            { _id: dispute._id, status: previousStatus },
            { $set: { status: 'resolved' } },
        );
        if (!claimed.modifiedCount) {
            return res.status(409).json({
                success: false,
                message: 'Ce litige vient d’être tranché. Rafraîchissez la page.',
            });
        }

        const workerParty = [dispute.respondent, dispute.claimant].find((p) => p.role === 'worker');
        const clientParty = [dispute.claimant, dispute.respondent].find((p) => p.role === 'client');
        const partyId = (p) => p?.user?._id || p?.user;

        dispute.status = 'resolved';
        dispute.resolution = {
            decision,
            refundAmount,
            workerPenalty,
            clientPenalty,
            notes,
            resolvedBy: req.user.id,
            resolvedAt: new Date(),
        };
        dispute.deadlines.appealDeadline = isAppeal
            ? undefined // un appel tranche est definitif
            : new Date(Date.now() + DEADLINES.appeal * 60 * 60 * 1000);

        // --- Appel : defaire ce que la premiere decision a fait a l'appelant ---
        let appealUpheld = false;
        if (isAppeal) {
            const appellantId = String(dispute.appeal?.appealedBy || '');
            const appellantIsClaimant = appellantId === String(partyId(dispute.claimant));
            appealUpheld = appellantIsClaimant ? favoredClaimant : RESPONDENT_WINS.includes(decision);

            dispute.appeal.appealResolution = {
                decision: appealUpheld ? 'upheld' : 'rejected',
                notes,
                resolvedBy: req.user.id,
                resolvedAt: new Date(),
            };

            // L'ancienne decision compte en moins dans les statistiques
            await updateOutcomeStats(dispute, CLAIMANT_WINS.includes(previous.decision), -1);

            if (appealUpheld) {
                const appellant = appellantIsClaimant ? dispute.claimant : dispute.respondent;
                // Sa sanction de la premiere decision est levee
                const previousPenalty = appellant.role === 'worker' ? previous.workerPenalty : previous.clientPenalty;
                await liftPenalty(partyId(appellant), previousPenalty, dispute._id);

                if (appellant.role === 'worker' && reservation) {
                    // Sa part reprise lui est rendue (le client garde son remboursement)
                    if (previous.workerShareRecovered > 0) {
                        const restored = await restoreWorkerShare(reservation, previous.workerShareRecovered, `dispute_${dispute._id}`);
                        if (restored.error) {
                            await notifyAllAdmins(
                                'Part du déneigeur à rendre',
                                `Appel gagné par le déneigeur (litige #${dispute._id}) : sa part de ${previous.workerShareRecovered.toFixed(2)} $ n'a pas pu lui être rendue (${restored.error}).`,
                                'systemNotification',
                                { disputeId: dispute._id.toString() }
                            );
                        }
                    }
                    // Absence reconnue automatiquement : ses points de fiabilite sont retires
                    if (dispute.type === 'no_show') {
                        await cancelIncident(partyId(appellant), reservation._id);
                    }
                }
            }
        }

        // --- Remboursement (une seule fois par decision) ---
        let refundFailed = false;
        if (refundAmount > 0) {
            const refundResult = await processRefund(
                reservation,
                refundAmount,
                `Litige résolu: ${decision}`,
                {
                    // La part du deneigeur n'est reprise que s'il perd : defendeur
                    // condamne, ou plaignant d'un "vehicule introuvable" (frais
                    // rendus au client) qui n'obtient pas gain de cause
                    chargeWorker: dispute.respondent?.role === 'worker'
                        ? !RESPONDENT_WINS.includes(decision)
                        : dispute.type === 'vehicle_not_found' && !CLAIMANT_WINS.includes(decision),
                    idempotencyKey: `dispute_refund_${dispute._id}_${isAppeal ? 'appeal' : 'initial'}`,
                }
            );

            if (refundResult.success) {
                dispute.resolution.refundProcessed = true;
                dispute.resolution.refundProcessedAt = new Date();
                dispute.resolution.stripeRefundId = refundResult.refundId;
                dispute.resolution.workerShareRecovered = refundResult.workerShareRecovered || 0;
            } else {
                refundFailed = true;
                dispute.resolution.refundError = refundResult.error;
                await notifyAllAdmins(
                    'Remboursement de litige refusé',
                    `Le remboursement de ${refundAmount.toFixed(2)} $ du litige #${dispute._id} a été refusé par Stripe (${refundResult.error}). Refaites-le depuis la fiche de la réservation.`,
                    'systemNotification',
                    { disputeId: dispute._id.toString() }
                );
            }
        }

        // --- Sanctions ---
        if (workerPenalty !== 'none' && workerParty) {
            await applyPenalty(partyId(workerParty), workerPenalty, `Litige #${dispute._id}: ${notes || decision}`, req.user.id);
        }
        if (clientPenalty !== 'none' && clientParty) {
            await applyPenalty(partyId(clientParty), clientPenalty, `Litige #${dispute._id}: ${notes || decision}`, req.user.id);
        }

        // --- Statistiques ---
        await updateOutcomeStats(dispute, favoredClaimant, 1);

        if (dispute.type === 'no_show' && dispute.respondent.role === 'worker') {
            const wasConfirmed = isAppeal && CLAIMANT_WINS.includes(previous.decision);
            await setNoShowOutcome(partyId(dispute.respondent), dispute._id, favoredClaimant, wasConfirmed);
        }

        if (reservation) {
            await Reservation.findByIdAndUpdate(reservation._id, {
                'dispute.disputeStatus': 'resolved',
                'dispute.disputeResolvedAt': new Date(),
                'noShow.confirmed': dispute.type === 'no_show' && favoredClaimant,
                'noShow.confirmedAt': dispute.type === 'no_show' && favoredClaimant ? new Date() : null,
            });
        }

        dispute.addHistory(
            isAppeal ? 'appeal_resolved' : 'resolved',
            isAppeal ? `Appel ${appealUpheld ? 'accepté' : 'rejeté'} : ${decision}` : `Résolu: ${decision}`,
            req.user.id
        );
        await dispute.save();

        // --- Notifications ---
        const claimantNotification = generateClaimantNotification(decision, refundAmount, dispute.type, { refundFailed });
        const respondentNotification = generateRespondentNotification(decision, workerPenalty, dispute.type, dispute.claimant.role);
        // Vehicule introuvable : dire clairement ce qui arrive aux frais
        if (dispute.type === 'vehicle_not_found') {
            if (RESPONDENT_WINS.includes(decision) || refundAmount > 0) {
                claimantNotification.message = refundAmount > 0
                    ? `Après examen, le véhicule était bien accessible : les frais d’annulation (${refundAmount.toFixed(2)} $) sont rendus au client et votre compensation est reprise. Vous pouvez faire appel dans les ${DEADLINES.appeal} h.`
                    : `Après examen, le véhicule était bien accessible. Vous pouvez faire appel dans les ${DEADLINES.appeal} h.`;
                respondentNotification.message = refundAmount > 0 && !refundFailed
                    ? `Votre contestation est acceptée : les frais d’annulation de ${refundAmount.toFixed(2)} $ vous sont remboursés.`
                    : `Votre contestation est acceptée.${refundAmount > 0 ? ' Le remboursement des frais est en cours.' : ''}`;
            } else {
                claimantNotification.message = 'Après examen, votre annulation pour véhicule introuvable est confirmée : vous gardez votre compensation.';
                respondentNotification.message = `Après examen, le véhicule n’a pas pu être trouvé à l’adresse indiquée : les frais d’annulation sont maintenus. Vous pouvez faire appel dans les ${DEADLINES.appeal} h.`;
            }
        }
        if (isAppeal) {
            const verdict = appealUpheld
                ? ' Suite à l\'appel, la décision précédente a été révisée.'
                : ' Suite à l\'appel, la décision précédente est maintenue. Cette décision est définitive.';
            claimantNotification.message += verdict;
            respondentNotification.message += verdict;
        }

        await sendNotification(
            partyId(dispute.claimant),
            claimantNotification.title,
            claimantNotification.message,
            'dispute',
            { disputeId: dispute._id, decision, refundAmount },
            { email: true },
        );
        await sendNotification(
            partyId(dispute.respondent),
            respondentNotification.title,
            respondentNotification.message,
            'dispute',
            { disputeId: dispute._id, decision },
            { email: true },
        );

        res.json({
            success: true,
            message: refundFailed
                ? 'Litige résolu, mais le remboursement a été refusé par Stripe : refaites-le depuis la fiche de la réservation.'
                : 'Litige résolu avec succès',
            refundFailed,
            dispute,
        });
    } catch (error) {
        console.error('Error resolving dispute:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// @desc    Ajouter une note admin
// @route   POST /api/disputes/:id/admin-note
// @access  Private (admin only)
exports.addAdminNote = async (req, res) => {
    try {
        const { note } = req.body;

        if (!note) {
            return res.status(400).json({
                success: false,
                message: 'La note est requise',
            });
        }

        const dispute = await Dispute.findById(req.params.id);

        if (!dispute) {
            return res.status(404).json({
                success: false,
                message: 'Litige non trouvé',
            });
        }

        dispute.addAdminNote(note, req.user.id);
        await dispute.save();

        res.json({
            success: true,
            message: 'Note ajoutée avec succès',
        });
    } catch (error) {
        console.error('Error adding admin note:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// @desc    Obtenir les statistiques des litiges (admin)
// @route   GET /api/disputes/admin/stats
// @access  Private (admin only)
exports.getDisputeStats = async (req, res) => {
    try {
        const stats = await Dispute.getStats();

        // Stats supplémentaires
        const avgResolutionTime = await Dispute.aggregate([
            { $match: { status: 'resolved', 'resolution.resolvedAt': { $exists: true } } },
            {
                $project: {
                    resolutionTime: {
                        $subtract: ['$resolution.resolvedAt', '$createdAt'],
                    },
                },
            },
            {
                $group: {
                    _id: null,
                    avgTime: { $avg: '$resolutionTime' },
                },
            },
        ]);

        const pendingCount = await Dispute.countDocuments({
            status: { $in: ['open', 'under_review', 'pending_response'] },
        });

        const overdueCount = await Dispute.countDocuments({
            status: { $nin: ['resolved', 'closed'] },
            'deadlines.resolutionDeadline': { $lt: new Date() },
        });

        res.json({
            success: true,
            stats: {
                ...stats,
                pendingCount,
                overdueCount,
                avgResolutionTimeHours: avgResolutionTime[0]
                    ? Math.round(avgResolutionTime[0].avgTime / (1000 * 60 * 60))
                    : 0,
            },
        });
    } catch (error) {
        console.error('Error getting dispute stats:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// ============== QUALITY VERIFICATION ==============

// @desc    Vérifier la qualité d'un travail complété
// @route   POST /api/disputes/verify-quality/:reservationId
// @access  Private (admin or system)
exports.verifyWorkQuality = async (req, res) => {
    try {
        const { reservationId } = req.params;

        const reservation = await Reservation.findById(reservationId);

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        if (reservation.status !== 'completed') {
            return res.status(400).json({
                success: false,
                message: 'Seules les réservations complétées peuvent être vérifiées',
            });
        }

        const flags = [];
        let qualityScore = 100;

        // 1. Vérifier le temps de travail
        if (reservation.startedAt && reservation.completedAt) {
            const actualDuration = (reservation.completedAt - reservation.startedAt) / (1000 * 60); // en minutes
            const expectedDuration = 15; // Minimum attendu en minutes

            reservation.qualityVerification.timeVerification = {
                expectedDuration,
                actualDuration: Math.round(actualDuration),
            };

            if (actualDuration < 5) {
                flags.push('Durée de travail suspicieusement courte');
                reservation.qualityVerification.timeVerification.isSuspicious = true;
                reservation.qualityVerification.timeVerification.suspiciousReason = 'Moins de 5 minutes';
                qualityScore -= 30;
            } else if (actualDuration < 10) {
                flags.push('Durée de travail très courte');
                qualityScore -= 15;
            }
        }

        // 2. Vérifier les photos
        const beforePhotos = reservation.photos?.filter(p => p.type === 'before').length || 0;
        const afterPhotos = reservation.photos?.filter(p => p.type === 'after').length || 0;

        reservation.qualityVerification.photoVerification = {
            beforePhotoCount: beforePhotos,
            afterPhotoCount: afterPhotos,
            photosValidated: beforePhotos >= 1 && afterPhotos >= 1,
        };

        if (afterPhotos === 0) {
            flags.push('Aucune photo après travail');
            qualityScore -= 20;
        }

        // 3. Vérifier la distance GPS
        if (reservation.qualityVerification?.gpsData?.length > 0) {
            const completionGps = reservation.qualityVerification.gpsData.find(
                g => g.event === 'workCompleted'
            );

            if (completionGps && reservation.location?.coordinates) {
                const distance = calculateDistance(
                    completionGps.coordinates[1],
                    completionGps.coordinates[0],
                    reservation.location.coordinates[1],
                    reservation.location.coordinates[0]
                );

                reservation.qualityVerification.distanceFromJobSite = Math.round(distance);

                if (distance > 500) { // Plus de 500m du site
                    flags.push('Travail terminé loin du site');
                    qualityScore -= 25;
                } else if (distance > 200) {
                    flags.push('Distance significative du site');
                    qualityScore -= 10;
                }

                reservation.qualityVerification.gpsVerified = distance <= 200;
            }
        }

        // 4. Vérifier la ponctualité
        if (reservation.workerArrivedAt && reservation.estimatedArrivalTime) {
            const delay = (reservation.workerArrivedAt - reservation.estimatedArrivalTime) / (1000 * 60);
            if (delay > 0) {
                reservation.punctuality = {
                    ...reservation.punctuality,
                    delayMinutes: Math.round(delay),
                    isLate: delay > 15,
                };

                if (delay > 30) {
                    flags.push('Retard significatif (>30 min)');
                    qualityScore -= 15;
                } else if (delay > 15) {
                    flags.push('Retard modéré (>15 min)');
                    qualityScore -= 5;
                }
            }
        }

        // Mettre à jour le score et les flags
        reservation.qualityVerification.qualityScore = Math.max(0, qualityScore);

        if (flags.length > 0) {
            reservation.flags = {
                suspiciousActivity: qualityScore < 50,
                requiresReview: qualityScore < 70,
                flagReasons: flags,
                flaggedAt: new Date(),
            };
        }

        await reservation.save();

        // Si score très bas, créer automatiquement un flag pour review
        if (qualityScore < 50) {
            // Mettre à jour les stats du worker
            await User.findByIdAndUpdate(reservation.workerId, {
                $inc: { 'workerProfile.qualityComplaints': 1 },
            });
        }

        res.json({
            success: true,
            verification: {
                qualityScore,
                flags,
                timeVerification: reservation.qualityVerification.timeVerification,
                photoVerification: reservation.qualityVerification.photoVerification,
                gpsVerified: reservation.qualityVerification.gpsVerified,
                distanceFromJobSite: reservation.qualityVerification.distanceFromJobSite,
            },
        });
    } catch (error) {
        console.error('Error verifying work quality:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// @desc    Client confirme que le travail est satisfaisant
// @route   POST /api/disputes/confirm-satisfaction/:reservationId
// @access  Private (client only)
exports.confirmSatisfaction = async (req, res) => {
    try {
        const { reservationId } = req.params;
        const { satisfied, comments } = req.body;

        const reservation = await Reservation.findById(reservationId);

        if (!reservation) {
            return res.status(404).json({
                success: false,
                message: 'Réservation non trouvée',
            });
        }

        if (reservation.userId.toString() !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: 'Accès non autorisé',
            });
        }

        if (reservation.status !== 'completed') {
            return res.status(400).json({
                success: false,
                message: 'La réservation doit être complétée',
            });
        }

        reservation.qualityVerification.clientConfirmed = true;
        reservation.qualityVerification.clientConfirmedAt = new Date();
        reservation.qualityVerification.clientSatisfied = satisfied;

        if (!satisfied && comments) {
            reservation.qualityVerification.validationNotes = comments;
        }

        await reservation.save();

        // Si pas satisfait, proposer d'ouvrir un litige
        res.json({
            success: true,
            message: satisfied
                ? 'Merci pour votre confirmation!'
                : 'Votre insatisfaction a été enregistrée. Souhaitez-vous ouvrir un litige?',
            canOpenDispute: !satisfied,
        });
    } catch (error) {
        console.error('Error confirming satisfaction:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// ============== STRIPE CHARGEBACK HANDLING ==============

// @desc    Gérer un webhook Stripe pour chargeback
// @access  Internal (called by Stripe webhook)
exports.handleStripeDispute = async (stripeDispute) => {
    try {
        const { id, payment_intent, amount, reason, status } = stripeDispute;

        // Trouver la réservation associée
        const reservation = await Reservation.findOne({ paymentIntentId: payment_intent });

        if (!reservation) {
            console.log('No reservation found for payment intent:', payment_intent);
            return { success: false, reason: 'Reservation not found' };
        }

        // Vérifier si un dispute existe déjà pour ce chargeback
        let dispute = await Dispute.findOne({ 'stripeDispute.disputeId': id });

        if (!dispute) {
            // Créer un nouveau litige
            dispute = await Dispute.create({
                type: 'payment_issue',
                reservation: reservation._id,
                claimant: {
                    user: reservation.userId,
                    role: 'client',
                },
                respondent: {
                    user: reservation.workerId || reservation.userId, // Si pas de worker, mettre le client
                    role: reservation.workerId ? 'worker' : 'client',
                },
                description: `Chargeback Stripe: ${reason}`,
                claimedAmount: amount / 100,
                priority: 'urgent',
                status: 'escalated',
                stripeDispute: {
                    disputeId: id,
                    status,
                    amount: amount / 100,
                    reason,
                    createdAt: new Date(),
                },
            });

            dispute.addHistory('created', `Chargeback Stripe reçu: ${reason}`, null);
        } else {
            // Mettre à jour le statut existant
            dispute.stripeDispute.status = status;

            if (status === 'won') {
                dispute.resolution = {
                    decision: 'favor_respondent',
                    notes: 'Chargeback Stripe gagné par la plateforme',
                    resolvedAt: new Date(),
                };
                dispute.status = 'resolved';
                dispute.stripeDispute.resolvedAt = new Date();
            } else if (status === 'lost') {
                dispute.resolution = {
                    decision: 'favor_claimant',
                    refundAmount: amount / 100,
                    notes: 'Chargeback Stripe perdu',
                    resolvedAt: new Date(),
                };
                dispute.status = 'resolved';
                dispute.stripeDispute.resolvedAt = new Date();

                // Mettre à jour le client
                await User.findByIdAndUpdate(reservation.userId, {
                    $inc: { 'clientProfile.chargebackCount': 1 },
                    $push: {
                        'clientProfile.chargebackHistory': {
                            stripeDisputeId: id,
                            amount: amount / 100,
                            status,
                            reason,
                            createdAt: new Date(),
                            resolvedAt: new Date(),
                        },
                    },
                });
            }

            dispute.addHistory('status_changed', `Statut Stripe: ${status}`, null);
        }

        await dispute.save();

        return { success: true, disputeId: dispute._id };
    } catch (error) {
        console.error('Error handling Stripe dispute:', error);
        return { success: false, error: error.message };
    }
};

// @desc    Obtenir les types de litiges disponibles
// @route   GET /api/disputes/types
// @access  Public
exports.getDisputeTypes = async (req, res) => {
    try {
        const types = [
            { value: 'no_show', label: 'Déneigeur non venu', description: 'Le déneigeur n\'est jamais arrivé' },
            { value: 'incomplete_work', label: 'Travail incomplet', description: 'Le travail n\'a pas été terminé' },
            { value: 'quality_issue', label: 'Qualité insuffisante', description: 'Le travail n\'est pas satisfaisant' },
            { value: 'late_arrival', label: 'Retard important', description: 'Le déneigeur est arrivé très en retard' },
            { value: 'damage', label: 'Dommage causé', description: 'Des dommages ont été causés à la propriété' },
            { value: 'wrong_location', label: 'Mauvais emplacement', description: 'Le travail a été fait au mauvais endroit' },
            { value: 'overcharge', label: 'Surfacturation', description: 'Le montant facturé est incorrect' },
            { value: 'unprofessional', label: 'Comportement inapproprié', description: 'Comportement non professionnel' },
            { value: 'other', label: 'Autre', description: 'Autre type de problème' },
        ];

        res.json({
            success: true,
            types,
        });
    } catch (error) {
        console.error('Error getting dispute types:', error);
        res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};

// --- Echanges entre l'equipe et les parties ---

const MESSAGE_TYPE_LABELS = {
    no_show: 'absence du déneigeur',
    incomplete_work: 'travail incomplet',
    quality_issue: 'qualité du travail',
    late_arrival: 'retard',
    damage: 'dommages',
    wrong_location: 'mauvais emplacement',
    overcharge: 'surfacturation',
    unprofessional: 'comportement inapproprié',
    payment_issue: 'problème de paiement',
    vehicle_not_found: 'véhicule introuvable',
    other: 'autre motif',
};
const MAX_MESSAGE_LENGTH = 2000;
const CLOSED_STATUSES = ['resolved', 'closed'];

const partyUserId = (p) => p?.user?._id || p?.user;

const cleanText = (text) => (typeof text === 'string' ? text.trim() : '');

/** Cote de l'utilisateur dans le litige : 'claimant', 'respondent' ou null. */
const sideOf = (dispute, userId) => {
    if (String(partyUserId(dispute.claimant)) === String(userId)) return 'claimant';
    if (String(partyUserId(dispute.respondent)) === String(userId)) return 'respondent';
    return null;
};

// @desc    Ecrire au client, au deneigeur ou aux deux (admin)
// @route   POST /api/disputes/:id/admin-message
// @access  Private (admin)
exports.sendAdminMessage = async (req, res) => {
    try {
        const text = cleanText(req.body.text);
        const { to } = req.body;
        if (!['claimant', 'respondent', 'both'].includes(to)) {
            return res.status(400).json({ success: false, code: 'INVALID_RECIPIENT', message: 'Choisissez le destinataire : plaignant, défendeur ou les deux.' });
        }
        if (!text || text.length > MAX_MESSAGE_LENGTH) {
            return res.status(400).json({ success: false, code: 'INVALID_MESSAGE', message: `Le message doit contenir entre 1 et ${MAX_MESSAGE_LENGTH} caractères.` });
        }

        const dispute = await Dispute.findById(req.params.id);
        if (!dispute) {
            return res.status(404).json({ success: false, message: 'Litige non trouvé' });
        }

        const sides = to === 'both' ? ['claimant', 'respondent'] : [to];
        for (const audience of sides) {
            dispute.messages.push({ author: req.user.id, authorRole: 'admin', audience, text });
        }
        dispute.addHistory('message_sent', `Message de l'équipe au ${to === 'both' ? 'plaignant et au défendeur' : to === 'claimant' ? 'plaignant' : 'défendeur'}`, req.user.id);
        await dispute.save();

        const typeLabel = MESSAGE_TYPE_LABELS[dispute.type] || 'votre litige';
        for (const audience of sides) {
            await sendNotification(
                partyUserId(dispute[audience]),
                '💬 Message de l’équipe Déneige Auto',
                `À propos du litige « ${typeLabel} » :\n\n${text}`,
                'dispute',
                { disputeId: dispute._id, reservationId: dispute.reservation, kind: 'admin_message' },
                { email: true },
            );
        }

        res.status(201).json({ success: true, messages: dispute.messages });
    } catch (error) {
        console.error('Error sending admin message:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

// @desc    Repondre a l'equipe dans son fil (plaignant ou defendeur)
// @route   POST /api/disputes/:id/messages
// @access  Private
exports.sendPartyMessage = async (req, res) => {
    try {
        const text = cleanText(req.body.text);
        if (!text || text.length > MAX_MESSAGE_LENGTH) {
            return res.status(400).json({ success: false, code: 'INVALID_MESSAGE', message: `Le message doit contenir entre 1 et ${MAX_MESSAGE_LENGTH} caractères.` });
        }

        const dispute = await Dispute.findById(req.params.id);
        if (!dispute) {
            return res.status(404).json({ success: false, message: 'Litige non trouvé' });
        }
        const audience = sideOf(dispute, req.user.id);
        if (!audience) {
            return res.status(403).json({ success: false, message: 'Accès non autorisé' });
        }
        if (CLOSED_STATUSES.includes(dispute.status)) {
            return res.status(409).json({ success: false, code: 'DISPUTE_CLOSED', message: 'Ce litige est terminé : vous ne pouvez plus y écrire. Pour une nouvelle question, contactez le support.' });
        }

        const role = dispute[audience].role === 'worker' ? 'worker' : 'client';
        dispute.messages.push({ author: req.user.id, authorRole: role, audience, text });
        dispute.addHistory('message_sent', `Message du ${audience === 'claimant' ? 'plaignant' : 'défendeur'} à l'équipe`, req.user.id);
        await dispute.save();

        const who = role === 'worker' ? 'Le déneigeur' : 'Le client';
        await notifyAllAdmins(
            `💬 ${who} a répondu dans un litige`,
            text.length > 300 ? `${text.slice(0, 299)}…` : text,
            'dispute',
            { disputeId: dispute._id.toString() },
        );
        emitToAdmins('dispute:message', { disputeId: dispute._id.toString(), audience });

        res.status(201).json({
            success: true,
            messages: dispute.messages.filter((m) => m.audience === audience),
        });
    } catch (error) {
        console.error('Error sending party message:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

// --- Litiges regroupes par reservation (admin) ---

const PRIORITY_RANK = { low: 1, medium: 2, high: 3, urgent: 4 };
const STATUS_RANK = { closed: 0, resolved: 1, under_review: 2, pending_response: 3, open: 4, appealed: 5, escalated: 6 };
const rankToKey = (ranks, rank) => Object.keys(ranks).find((k) => ranks[k] === rank);
const rankSwitch = (field, ranks) => ({
    $switch: {
        branches: Object.entries(ranks).map(([key, rank]) => ({ case: { $eq: [field, key] }, then: rank })),
        default: 0,
    },
});

// @desc    Une ligne par reservation : ses litiges, la priorite la plus haute,
//          le statut le plus urgent et l'echeance la plus proche
// @route   GET /api/disputes/admin/by-reservation
// @access  Private (admin)
exports.getDisputeGroups = async (req, res) => {
    try {
        const { status, type, priority } = req.query;
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));

        // Une reservation apparait des qu'un de ses litiges correspond aux filtres
        const filter = {};
        if (status) filter.status = status;
        if (type) filter.type = type;
        if (priority) filter.priority = priority;
        const reservationIds = await Dispute.distinct('reservation', filter);

        const [result] = await Dispute.aggregate([
            { $match: { reservation: { $in: reservationIds } } },
            {
                $addFields: {
                    pRank: rankSwitch('$priority', PRIORITY_RANK),
                    sRank: rankSwitch('$status', STATUS_RANK),
                    isOpen: { $not: [{ $in: ['$status', CLOSED_STATUSES] }] },
                },
            },
            { $sort: { createdAt: 1 } },
            {
                $group: {
                    _id: '$reservation',
                    disputes: { $push: { _id: '$_id', type: '$type', status: '$status', priority: '$priority', createdAt: '$createdAt' } },
                    count: { $sum: 1 },
                    openCount: { $sum: { $cond: ['$isOpen', 1, 0] } },
                    maxPriority: { $max: { $cond: ['$isOpen', '$pRank', 0] } },
                    anyPriority: { $max: '$pRank' },
                    maxStatus: { $max: '$sRank' },
                    nextDeadline: { $min: { $cond: ['$isOpen', '$deadlines.resolutionDeadline', null] } },
                    lastActivity: { $max: '$updatedAt' },
                },
            },
            {
                $addFields: {
                    hasOpen: { $gt: ['$openCount', 0] },
                    deadlineSort: { $ifNull: ['$nextDeadline', new Date('9999-12-31')] },
                },
            },
            // Dossiers ouverts d'abord, les plus urgents en tete
            { $sort: { hasOpen: -1, maxPriority: -1, deadlineSort: 1, lastActivity: -1 } },
            {
                $facet: {
                    total: [{ $count: 'n' }],
                    items: [{ $skip: (page - 1) * limit }, { $limit: limit }],
                },
            },
        ]);

        const items = result?.items || [];
        const total = result?.total?.[0]?.n || 0;
        const reservations = await Reservation.find({ _id: { $in: items.map((g) => g._id) } })
            .select('totalPrice refundAmount status departureTime location.address userId workerId')
            .populate('userId', 'firstName lastName')
            .populate('workerId', 'firstName lastName')
            .lean();
        const byId = new Map(reservations.map((r) => [String(r._id), r]));

        res.json({
            success: true,
            groups: items.map((g) => {
                const r = byId.get(String(g._id));
                return {
                    reservation: r
                        ? {
                            _id: r._id,
                            totalPrice: r.totalPrice,
                            refundAmount: r.refundAmount,
                            status: r.status,
                            departureTime: r.departureTime,
                            address: r.location?.address,
                            client: r.userId,
                            worker: r.workerId,
                        }
                        : { _id: g._id },
                    disputes: g.disputes,
                    count: g.count,
                    openCount: g.openCount,
                    priority: rankToKey(PRIORITY_RANK, g.hasOpen ? g.maxPriority : g.anyPriority) || 'medium',
                    status: rankToKey(STATUS_RANK, g.maxStatus) || 'open',
                    nextDeadline: g.nextDeadline,
                    lastActivity: g.lastActivity,
                };
            }),
            pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
        });
    } catch (error) {
        console.error('Error grouping disputes:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};

// @desc    Tous les litiges d'une reservation (dossier admin)
// @route   GET /api/disputes/admin/reservation/:reservationId
// @access  Private (admin)
exports.getReservationDisputes = async (req, res) => {
    try {
        const disputes = await Dispute.find({ reservation: req.params.reservationId })
            .populate('reservation', 'departureTime totalPrice refundAmount status location.address')
            .populate('claimant.user', 'firstName lastName email')
            .populate('respondent.user', 'firstName lastName email')
            .sort({ createdAt: 1 });
        res.json({ success: true, disputes });
    } catch (error) {
        console.error('Error getting reservation disputes:', error);
        res.status(500).json({ success: false, message: error.message });
    }
};
