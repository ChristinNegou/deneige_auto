/**
 * Libere un travail qu'un deneigeur ne fera pas (desistement, suspension).
 * Le client a paye : sa reservation ne disparait pas avec le deneigeur. S'il
 * reste du temps avant l'heure limite, elle redevient ouverte pour un autre
 * deneigeur ; sinon elle est annulee et remboursee en entier.
 * @module services/jobReleaseService
 */

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const Reservation = require('../models/Reservation');
const Notification = require('../models/Notification');
const { notifyNearbyWorkers, formatTime } = require('./dispatchService');
const { alertRefundFailed } = require('./adminAlertService');
const { safeNotify } = require('../utils/errorHandler');

/**
 * @param {Object} reservation - Reservation chargee (assigned/enRoute/inProgress)
 * @param {string|ObjectId} workerId - Deneigeur qui la rend
 * @param {string} cancelReason - Raison enregistree si elle est annulee
 * @returns {Promise<null|{updated: Object, reopen: boolean, refunded: boolean}>}
 *   null si la reservation a change entre-temps (client qui annule, etc.)
 */
async function releaseWorkerJob(reservation, workerId, cancelReason) {
    const now = new Date();
    const reopen = reservation.paymentStatus === 'paid'
        && reservation.deadlineTime && new Date(reservation.deadlineTime) > now;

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
            // Le deneigeur qui la rend n'est pas re-sollicite
            $addToSet: { 'dispatch.notifiedWorkers': workerId },
        }
        : {
            $set: {
                status: 'cancelled',
                cancelledAt: now,
                cancelledBy: 'worker',
                cancelReason,
                workerId: null,
            },
        };

    // Conditionnel : si le client vient d'annuler, on ne l'ecrase pas
    const updated = await Reservation.findOneAndUpdate(
        { _id: reservation._id, workerId, status: reservation.status },
        update,
        { new: true },
    );
    if (!updated) return null;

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
            console.error('❌ Remboursement après désistement du déneigeur:', refundError.message);
            // L'admin le relance depuis le site (statut "Remboursement à refaire")
            updated.paymentStatus = 'pending_refund';
            await alertRefundFailed(updated, updated.totalPrice, refundError);
        }
        await updated.save();
    }

    // Prevenir le client (sans faire echouer ce qui est deja enregistre)
    if (reopen) {
        await safeNotify(() => Notification.createNotification({
            userId: updated.userId,
            type: 'searchingWorker',
            title: 'Votre déneigeur a dû se désister',
            message: `Nous cherchons un autre déneigeur pour votre réservation. Si personne ne l’accepte avant ${formatTime(updated.deadlineTime)}, elle sera annulée et remboursée en entier.`,
            reservationId: updated._id,
            priority: 'high',
        }), 'releaseJob:client');
        // Proposer la demande aux autres deneigeurs proches
        notifyNearbyWorkers(updated).catch((err) =>
            console.error('⚠️ Relance des déneigeurs échouée:', err.message));
    } else {
        await safeNotify(() => Notification.notifyReservationCancelled(
            updated,
            refunded
                ? 'Votre déneigeur a dû annuler et il est trop tard pour en trouver un autre. Votre paiement a été remboursé en entier.'
                : 'Votre déneigeur a dû annuler et il est trop tard pour en trouver un autre. Votre remboursement complet est en cours.',
        ), 'releaseJob:client');
    }

    return { updated, reopen, refunded };
}

module.exports = { releaseWorkerJob };
