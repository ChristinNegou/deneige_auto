/**
 * Webhooks Stripe : paiements, Connect, transferts, litiges et remboursements.
 * Endpoint public authentifié par signature Stripe.
 * @module routes/webhooks
 */

const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const Reservation = require('../models/Reservation');
const User = require('../models/User');
const Notification = require('../models/Notification');
const { payoutReservation, payoutTip, recordPaidTip, pendingPayoutsFilter } = require('../services/payoutService');
const { handleStripeDispute } = require('../controllers/disputeController');
const { alertAdmins } = require('../services/adminAlertService');

// --- Fonction utilitaire de versement ---

/**
 * Verse ce qui reste du au deneigeur pour une reservation terminee : sa part,
 * puis le pourboire s'il attend encore. Meme service (et memes cles
 * anti-doublon) que la fin de deneigement et l'admin.
 */
async function processWorkerPayout(reservation, worker = null) {
    const job = await payoutReservation(reservation, worker);
    if (reservation.tipAmount > 0 && ['pending', 'failed'].includes(reservation.tipPayout?.status)) {
        await payoutTip(reservation, worker);
    }
    return {
        success: job.status === 'paid' || job.status === 'already_done',
        transferId: job.transferId,
        error: job.error || job.status,
    };
}

// Webhook secrets - à configurer dans .env
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
const WEBHOOK_SECRET_CONNECT = process.env.STRIPE_WEBHOOK_SECRET_CONNECT;

// --- Endpoint principal du webhook ---

/**
 * POST /api/webhooks/stripe
 * Point d'entrée pour tous les événements Stripe (paiements, Connect, transferts, litiges).
 * La signature est vérifiée via STRIPE_WEBHOOK_SECRET et STRIPE_WEBHOOK_SECRET_CONNECT.
 */
const handleStripeWebhook = async (req, res) => {
    const sig = req.headers['stripe-signature'];

    let event;

    try {
        // Vérifier la signature du webhook - OBLIGATOIRE en production
        if (!WEBHOOK_SECRET && !WEBHOOK_SECRET_CONNECT) {
            if (process.env.NODE_ENV === 'production') {
                console.error('❌ STRIPE_WEBHOOK_SECRET non configuré en production - webhook rejeté');
                return res.status(500).json({ error: 'Webhook configuration error' });
            }
            // Mode développement uniquement - afficher un avertissement
            console.warn('⚠️ STRIPE_WEBHOOK_SECRET non configuré - webhook non vérifié (dev mode only)');
            event = JSON.parse(req.body);
        } else {
            // Essayer de vérifier avec le secret principal d'abord
            let verified = false;

            if (WEBHOOK_SECRET) {
                try {
                    event = stripe.webhooks.constructEvent(req.body, sig, WEBHOOK_SECRET);
                    verified = true;
                } catch (e) {
                    // Échec avec le secret principal, essayer le secret Connect
                }
            }

            // Si non vérifié, essayer avec le secret Connect
            if (!verified && WEBHOOK_SECRET_CONNECT) {
                try {
                    event = stripe.webhooks.constructEvent(req.body, sig, WEBHOOK_SECRET_CONNECT);
                    verified = true;
                } catch (e) {
                    // Échec avec les deux secrets
                }
            }

            if (!verified) {
                throw new Error('Signature verification failed with all secrets');
            }
        }
    } catch (err) {
        console.error('❌ Webhook signature verification failed:', err.message);
        return res.status(400).json({ error: 'Webhook signature verification failed' });
    }

    console.log(`📥 Stripe webhook received: ${event.type}`);

    try {
        switch (event.type) {
            // ============================================
            // PAYMENT EVENTS
            // ============================================
            case 'payment_intent.succeeded':
                await handlePaymentIntentSucceeded(event.data.object);
                break;

            case 'payment_intent.payment_failed':
                await handlePaymentIntentFailed(event.data.object);
                break;

            // ============================================
            // STRIPE CONNECT EVENTS
            // ============================================
            case 'account.updated':
                await handleAccountUpdated(event.data.object);
                break;

            case 'account.external_account.created':
                await handleExternalAccountCreated(event.data.object);
                break;

            // ============================================
            // TRANSFER EVENTS
            // ============================================
            case 'transfer.created':
                await handleTransferCreated(event.data.object);
                break;

            case 'transfer.failed':
                await handleTransferFailed(event.data.object);
                break;

            // ============================================
            // DISPUTE EVENTS
            // ============================================
            case 'charge.dispute.created':
                await handleDisputeCreated(event.data.object);
                await handleStripeDispute(event.data.object);
                break;

            case 'charge.dispute.updated':
                await handleStripeDispute(event.data.object);
                break;

            case 'charge.dispute.closed':
                await handleDisputeClosed(event.data.object);
                await handleStripeDispute(event.data.object);
                break;

            // ============================================
            // REFUND EVENTS
            // ============================================
            case 'charge.refunded':
                await handleChargeRefunded(event.data.object);
                break;

            default:
                console.log(`ℹ️ Unhandled event type: ${event.type}`);
        }

        res.json({ received: true });
    } catch (error) {
        console.error(`❌ Webhook handler error for ${event.type}:`, error);
        // Retourner 200 pour éviter les retries Stripe - ne jamais exposer les erreurs
        res.json({ received: true });
    }
};

router.post('/stripe', express.raw({ type: 'application/json' }), handleStripeWebhook);

// --- Gestionnaires d'événements de paiement ---

async function handlePaymentIntentSucceeded(paymentIntent) {
    console.log(`✅ PaymentIntent succeeded: ${paymentIntent.id}`);

    const reservationId = paymentIntent.metadata?.reservationId;
    if (!reservationId) {
        console.log('ℹ️ No reservationId in metadata, skipping');
        return;
    }

    // Pourboire paye : l'enregistrer si l'app ne l'a pas deja fait
    // (fermee juste apres le paiement, par exemple)
    if (paymentIntent.metadata?.type === 'tip') {
        const amount = Number(paymentIntent.metadata.amount) || (paymentIntent.amount_received || paymentIntent.amount) / 100;
        const result = await recordPaidTip(reservationId, amount, paymentIntent.id);
        if (!result.ok) {
            await stripe.refunds.create({ payment_intent: paymentIntent.id }).catch(() => {});
            console.log(`↩️ Tip ${paymentIntent.id} refunded: another tip already recorded`);
        }
        return;
    }

    // Paiement fait avant la creation de la reservation ("temp") : la
    // reservation le verifie elle-meme, sinon il est rembourse (orphanPaymentService)
    if (!mongoose.isValidObjectId(reservationId)) return;

    const reservation = await Reservation.findById(reservationId);
    if (!reservation) {
        console.error(`❌ Reservation not found: ${reservationId}`);
        return;
    }

    // Seulement une reservation qui attend son paiement : un evenement en
    // retard ne remet jamais "paye" sur une reservation remboursee ou annulee
    if (['pending', 'failed'].includes(reservation.paymentStatus || 'pending')
        && reservation.status !== 'cancelled') {
        reservation.paymentStatus = 'paid';
        reservation.paymentIntentId = paymentIntent.id;
        reservation.paidAt = new Date();
        await reservation.save();

        console.log(`✅ Reservation ${reservationId} marked as paid via webhook`);

        // Notifier le client
        if (reservation.userId) {
            await Notification.createNotification({
                userId: reservation.userId,
                type: 'payment_success',
                title: 'Paiement confirmé',
                message: 'Votre paiement a été confirmé avec succès.',
                reservationId: reservation._id,
            });
        }
    }

    // Si le job est déjà terminé et le payout en attente, déclencher le payout
    if (reservation.status === 'completed' &&
        reservation.payout?.status &&
        ['pending', 'pending_payment'].includes(reservation.payout.status)) {

        console.log(`💰 Job already completed, triggering payout for reservation ${reservationId}`);
        const payoutResult = await processWorkerPayout(reservation);

        if (payoutResult.success) {
            console.log(`✅ Automatic payout triggered: ${payoutResult.transferId}`);
        } else {
            console.log(`⚠️ Payout pending: ${payoutResult.error}`);
        }
    }
}

async function handlePaymentIntentFailed(paymentIntent) {
    console.log(`❌ PaymentIntent failed: ${paymentIntent.id}`);

    const reservationId = paymentIntent.metadata?.reservationId;
    if (!reservationId || !mongoose.isValidObjectId(reservationId)) return;

    const reservation = await Reservation.findById(reservationId);
    // Un essai rate n'efface pas un paiement reussi (autre carte, etc.)
    if (!reservation || (reservation.paymentStatus && reservation.paymentStatus !== 'pending')) return;

    reservation.paymentStatus = 'failed';
    await reservation.save();

    // Notifier le client
    if (reservation.userId) {
        await Notification.createNotification({
            userId: reservation.userId,
            type: 'payment_failed',
            title: 'Échec du paiement',
            message: 'Votre paiement a échoué. Veuillez réessayer.',
            reservationId: reservation._id,
        });
    }
}

// --- Gestionnaires d'événements Stripe Connect ---

async function handleAccountUpdated(account) {
    console.log(`📝 Stripe Connect account updated: ${account.id}`);

    const worker = await User.findOne({ 'workerProfile.stripeConnectId': account.id });
    if (!worker) {
        console.log(`ℹ️ No worker found for Stripe account: ${account.id}`);
        return;
    }

    // Mettre à jour le statut du compte Connect
    const wasReady = worker.workerProfile.stripeConnectReady;
    worker.workerProfile.stripeConnectReady = account.charges_enabled && account.payouts_enabled;
    worker.workerProfile.stripeConnectStatus = account.charges_enabled ? 'active' : 'pending';

    await worker.save();

    // Notifier si le compte vient d'être activé
    if (!wasReady && worker.workerProfile.stripeConnectReady) {
        console.log(`✅ Worker ${worker._id} Stripe Connect account is now active`);

        await Notification.createNotification({
            userId: worker._id,
            type: 'stripe_connect_ready',
            title: 'Compte de paiement activé',
            message: 'Votre compte est maintenant prêt à recevoir des paiements!',
            data: { stripeConnectId: account.id },
        });

        // Traiter les payouts en attente pour ce worker
        // Parts, pourboires et compensations d'annulation restes en attente
        const pendingReservations = await Reservation.find(pendingPayoutsFilter({ workerId: worker._id }));

        if (pendingReservations.length > 0) {
            console.log(`💰 Processing ${pendingReservations.length} pending payout(s) for worker ${worker._id}`);

            for (const reservation of pendingReservations) {
                const result = await processWorkerPayout(reservation, worker);
                if (result.success) {
                    console.log(`✅ Pending payout processed: ${result.transferId}`);
                } else {
                    console.log(`⚠️ Payout still pending: ${result.error}`);
                }
            }
        }
    }
}

async function handleExternalAccountCreated(externalAccount) {
    console.log(`🏦 External account added: ${externalAccount.id}`);
    // Log pour audit, pas d'action nécessaire
}

// --- Gestionnaires d'événements de transfert ---

async function handleTransferCreated(transfer) {
    console.log(`💸 Transfer created: ${transfer.id}`);

    const reservationId = transfer.metadata?.reservationId;
    // Les pourboires et compensations ont leur propre suivi
    if (!reservationId || (transfer.metadata?.kind && transfer.metadata.kind !== 'job')) return;

    const reservation = await Reservation.findById(reservationId);
    if (!reservation) return;

    // Filet de securite : le virement est parti meme si l'enregistrement a echoue
    if (!['paid', 'completed', 'reversed', 'cancelled'].includes(reservation.payout?.status)) {
        reservation.payout.status = 'paid';
        reservation.payout.stripeTransferId = transfer.id;
        reservation.payout.paidAt = new Date();
        await reservation.save();

        console.log(`✅ Payout marked as completed for reservation ${reservationId}`);
    }
}

async function handleTransferFailed(transfer) {
    console.log(`❌ Transfer failed: ${transfer.id}`);

    const reservationId = transfer.metadata?.reservationId;
    if (!reservationId || (transfer.metadata?.kind && transfer.metadata.kind !== 'job')) return;

    const reservation = await Reservation.findById(reservationId);
    if (!reservation) return;

    reservation.payout = {
        ...reservation.payout,
        status: 'failed',
        failedAt: new Date(),
        failureReason: transfer.failure_message || 'Unknown error',
    };
    await reservation.save();

    // Notifier le worker
    if (reservation.workerId) {
        await Notification.createNotification({
            userId: reservation.workerId,
            type: 'payout_failed',
            title: 'Échec du transfert',
            message: 'Le transfert de vos gains a échoué. Notre équipe va investiguer.',
            reservationId: reservation._id,
        });
    }
}

// --- Gestionnaires d'événements de litige Stripe ---

async function handleDisputeCreated(dispute) {
    console.log(`⚠️ Dispute created: ${dispute.id}`);

    const paymentIntentId = dispute.payment_intent;
    const reservation = await Reservation.findOne({ paymentIntentId });

    if (!reservation) {
        if (await alertTipChargeback(dispute, 'ouverte')) return;
        console.error(`❌ Reservation not found for dispute payment_intent: ${paymentIntentId}`);
        return;
    }

    // Marquer la réservation comme disputée
    reservation.isDisputed = true;
    reservation.disputeId = dispute.id;
    reservation.disputeStatus = dispute.status;
    reservation.disputeReason = dispute.reason;
    await reservation.save();

    // Bloquer le payout si pas encore effectué (quel que soit le motif de l'attente)
    if (['pending', 'pending_account', 'pending_payment', 'failed'].includes(reservation.payout?.status)) {
        reservation.payout.status = 'held';
        reservation.payout.holdReason = 'dispute';
        await reservation.save();
    }

    // Notifier l'admin (créer une notification système)
    console.log(`🚨 DISPUTE ALERT: Reservation ${reservation._id}, Amount: ${dispute.amount / 100} ${dispute.currency}`);

    // Notifier le worker si applicable
    if (reservation.workerId) {
        await Notification.createNotification({
            userId: reservation.workerId,
            type: 'dispute_created',
            title: 'Litige ouvert',
            message: 'Un litige a été ouvert sur une de vos réservations. Les paiements sont suspendus.',
            reservationId: reservation._id,
        });
    }
}

/**
 * Contestation de carte sur un pourboire (paiement a part) : la plateforme
 * absorbe la perte, comme pour les autres contestations, mais les admins
 * sont prevenus. @returns {Promise<boolean>} true si c'etait un pourboire
 */
async function alertTipChargeback(dispute, what) {
    const reservation = await Reservation.findOne({ tipPaymentIntentId: dispute.payment_intent })
        .select('_id tipAmount tipPayout.status').lean();
    if (!reservation) return false;
    await alertAdmins(
        `Contestation de pourboire ${what}`,
        `Le pourboire de ${(dispute.amount / 100).toFixed(2)} $ de la réservation #${reservation._id.toString().slice(-6)} est contesté auprès de la banque du client (motif : ${dispute.reason || 'non précisé'}, statut : ${dispute.status}). ${reservation.tipPayout?.status === 'paid' ? 'Le pourboire a déjà été versé au déneigeur.' : 'Le pourboire n’a pas encore été versé au déneigeur.'}`,
        { reservationId: reservation._id },
    );
    return true;
}

async function handleDisputeClosed(dispute) {
    console.log(`📋 Dispute closed: ${dispute.id}, status: ${dispute.status}`);

    const paymentIntentId = dispute.payment_intent;
    const reservation = await Reservation.findOne({ paymentIntentId });

    if (!reservation) {
        if (dispute.status === 'lost') await alertTipChargeback(dispute, 'perdue');
        return;
    }

    reservation.disputeStatus = dispute.status;
    let releasePayout = false;

    // Si le dispute est gagné (en faveur du marchand)
    if (dispute.status === 'won') {
        reservation.isDisputed = false;

        // Débloquer le payout si applicable (versé juste après l'enregistrement)
        if (reservation.payout?.status === 'held') {
            reservation.payout.status = 'pending';
            reservation.payout.holdReason = null;
            releasePayout = reservation.status === 'completed';
        }

        // Notifier le worker
        if (reservation.workerId) {
            await Notification.createNotification({
                userId: reservation.workerId,
                type: 'dispute_won',
                title: 'Litige résolu',
                message: 'Le litige a été résolu en votre faveur.',
                reservationId: reservation._id,
            });
        }
    }
    // Contestation perdue : la plateforme absorbe la perte, comme les
    // plateformes de livraison et de transport. Le travail a ete fait et
    // prouve (photo) : le deneigeur garde sa part, un versement retenu est
    // debloque. Un admin examine le cas et, si le deneigeur est en faute,
    // ouvre un litige interne (qui reprend sa part au besoin).
    else if (dispute.status === 'lost') {
        if (reservation.payout?.status === 'held') {
            reservation.payout.status = 'pending';
            reservation.payout.holdReason = null;
            releasePayout = reservation.status === 'completed';
        }

        const admins = await User.find({ role: 'admin' }).select('_id').lean();
        await Promise.all(admins.map((admin) => Notification.createNotification({
            userId: admin._id,
            type: 'systemNotification',
            title: 'Contestation de carte perdue',
            message: `Réservation #${reservation._id.toString().slice(-6)} : ${(dispute.amount / 100).toFixed(2)} $ repris par la banque du client (motif : ${dispute.reason || 'non précisé'}). Vérifiez si le déneigeur est en faute.`,
            reservationId: reservation._id,
            priority: 'high',
        }).catch((err) => console.error('⚠️ Alerte admin non envoyée:', err.message))));
    }

    await reservation.save();

    if (releasePayout) {
        const result = await processWorkerPayout(reservation);
        console.log(`💰 Payout released after won dispute: ${result.transferId || result.error}`);
    }
}

// --- Gestionnaires d'événements de remboursement ---

async function handleChargeRefunded(charge) {
    console.log(`💰 Charge refunded: ${charge.id}`);

    const paymentIntentId = charge.payment_intent;
    const reservation = await Reservation.findOne({ paymentIntentId });

    if (!reservation) return;

    const totalRefunded = charge.amount_refunded / 100;
    const originalAmount = charge.amount / 100;

    if (totalRefunded >= originalAmount) {
        reservation.paymentStatus = 'refunded';
    } else {
        reservation.paymentStatus = 'partially_refunded';
    }

    reservation.refundAmount = totalRefunded;
    reservation.refundedAt = new Date();
    await reservation.save();

    console.log(`✅ Reservation ${reservation._id} refund status updated: ${reservation.paymentStatus}`);
}

module.exports = router;
module.exports.handleStripeWebhook = handleStripeWebhook;
