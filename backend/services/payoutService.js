/**
 * Versements aux deneigeurs : une seule regle pour tout le serveur.
 *
 * - Part du deneigeur pour un deneigement : WORKER_PERCENT (75 %) du prix
 *   du service (hors taxes et frais, voir pricingService), SANS le pourboire. Versee une seule fois (cle Stripe `payout_job_<id>`).
 * - Pourboire : 100 % au deneigeur, verse a part (cle `tip_job_<id>`), une
 *   fois paye par le client.
 * - Litige perdu par le deneigeur : sa part, au prorata du remboursement, est reprise
 *   (annulation du virement Stripe, ou versement en attente reduit).
 *
 * Compteurs du profil : totalEarnings = parts + pourboires gagnes,
 * mis a jour quand le deneigement est termine / le pourboire paye / la part
 * reprise, jamais au moment du virement (pas de double comptage).
 */

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Notification = require('../models/Notification');
const { workerShareOf, platformFeeOf } = require('./pricingService');

const round2 = (n) => Math.round((n || 0) * 100) / 100;

/**
 * Paiement Stripe (charge) du client derriere un PaymentIntent. Le virement
 * qui s'y rattache (source_transaction) part des que l'argent de ce paiement
 * est disponible, au lieu d'exiger un solde disponible sur la plateforme :
 * l'argent des paiements reste "en attente" quelques jours chez Stripe.
 */
async function chargeIdOf(paymentIntentId) {
    if (!paymentIntentId) return null;
    try {
        const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
        const charge = intent?.latest_charge;
        return typeof charge === 'string' ? charge : charge?.id || null;
    } catch (error) {
        console.error('[payout] Paiement source introuvable:', error.message);
        return null;
    }
}

/** Statuts ou la part du deneigeur est deja partie. */
const PAID_STATUSES = ['paid', 'completed'];

/**
 * Verse la part du deneigeur pour un deneigement termine. Sans compte Stripe
 * ou sans paiement du client, le versement reste en attente (repris plus tard
 * par l'activation du compte ou par l'admin).
 * @returns {Promise<{status: string, transferId?: string, amount?: number, error?: string}>}
 */
async function payoutReservation(reservation, worker) {
    const payout = reservation.payout || {};
    if (PAID_STATUSES.includes(payout.status) || ['reversed', 'cancelled'].includes(payout.status)) {
        return { status: 'already_done' };
    }
    // Contestation de carte en cours : rien ne part avant sa conclusion
    if (payout.status === 'held') return { status: 'held' };
    // Annulee par le client : seule la compensation est due, pas la part entiere
    if (reservation.status === 'cancelled') return payoutCancellationCompensation(reservation, worker);
    if (!worker) worker = await User.findById(reservation.workerId);
    if (!worker) return { status: 'no_worker' };

    // Rien n'est encore parti : une part reprise apres un litige (retenue)
    // reste deduite de ce qui est verse
    const share = round2(Math.max(0, workerShareOf(reservation) - (payout.reversedAmount || 0)));
    if (share <= 0) {
        reservation.payout.workerAmount = 0;
        reservation.payout.status = 'cancelled';
        await reservation.save();
        return { status: 'already_done' };
    }
    reservation.payout.workerAmount = share;
    reservation.payout.platformFee = platformFeeOf(reservation);

    if (!worker.workerProfile?.stripeConnectId) {
        reservation.payout.status = 'pending_account';
        reservation.payout.note = 'En attente de configuration du compte de paiement';
        await reservation.save();
        return { status: 'pending_account' };
    }
    if (reservation.paymentStatus !== 'paid') {
        reservation.payout.status = 'pending_payment';
        reservation.payout.note = 'En attente du paiement client';
        await reservation.save();
        return { status: 'pending_payment' };
    }

    try {
        const sourceCharge = await chargeIdOf(reservation.paymentIntentId);
        const transfer = await stripe.transfers.create(
            {
                amount: Math.round(share * 100),
                currency: 'cad',
                destination: worker.workerProfile.stripeConnectId,
                description: `Paiement pour réservation #${reservation._id}`,
                ...(sourceCharge && { source_transaction: sourceCharge }),
                metadata: {
                    kind: 'job',
                    reservationId: reservation._id.toString(),
                    workerId: worker._id.toString(),
                },
            },
            // v2 : virements rattaches au paiement du client (une cle deja
            // utilisee ne peut pas etre reprise avec d'autres parametres)
            { idempotencyKey: `payout_job_v2_${reservation._id}` },
        );

        reservation.payout.status = 'paid';
        reservation.payout.stripeTransferId = transfer.id;
        reservation.payout.paidAt = new Date();
        reservation.payout.error = null;
        reservation.payout.note = null;
        await reservation.save();

        await Transaction.create({
            type: 'payout',
            status: 'succeeded',
            amount: share,
            reservationId: reservation._id,
            toUserId: worker._id,
            stripeTransferId: transfer.id,
            description: `Paiement pour réservation #${reservation._id}`,
            processedAt: new Date(),
        }).catch((e) => console.error('[payout] Transaction non enregistrée:', e.message));

        await Notification.createNotification({
            userId: worker._id,
            type: 'paymentReceived',
            title: 'Paiement envoyé',
            message: `${share.toFixed(2).replace('.', ',')} $ ont été envoyés sur votre compte de paiement.`,
            reservationId: reservation._id,
            metadata: { amount: share, transferId: transfer.id },
        }).catch((e) => console.error('[payout] Notification non envoyée:', e.message));

        return { status: 'paid', transferId: transfer.id, amount: share };
    } catch (error) {
        console.error('[payout] Virement échoué:', error.message);
        reservation.payout.status = 'failed';
        reservation.payout.error = error.message;
        await reservation.save();
        return { status: 'failed', error: error.message };
    }
}

/** Statuts d'une part (ou compensation) qui reste a verser. */
const DUE_PAYOUT_STATUSES = ['pending', 'pending_payment', 'pending_account', 'failed'];

/**
 * Filtre MongoDB des reservations ou il reste quelque chose a verser au
 * deneigeur : part d'un deneigement termine, pourboire, ou compensation
 * d'une annulation par le client.
 * @param {Object} [extra] - Conditions en plus (ex. { workerId })
 */
const pendingPayoutsFilter = (extra = {}) => ({
    ...extra,
    $or: [
        {
            status: 'completed',
            paymentStatus: 'paid',
            $or: [
                { 'payout.status': { $in: DUE_PAYOUT_STATUSES } },
                { 'tipPayout.status': { $in: ['pending', 'failed'] } },
            ],
        },
        {
            status: 'cancelled',
            'cancellationFee.charged': true,
            'payout.status': { $in: DUE_PAYOUT_STATUSES },
        },
    ],
});

/** Le client a paye et les frais d'annulation retenus sont toujours la. */
const FEE_RETAINED_STATUSES = ['paid', 'partially_refunded', 'pending_refund'];

/**
 * Verse au deneigeur la compensation d'une annulation par le client (sa part
 * au prorata des frais retenus, deja calculee dans payout.workerAmount).
 * Sans compte Stripe, elle reste en attente et part avec les autres
 * versements en attente (activation du compte ou admin).
 * @returns {Promise<{status: string, transferId?: string, amount?: number, error?: string}>}
 */
async function payoutCancellationCompensation(reservation, worker) {
    const payout = reservation.payout || {};
    if (PAID_STATUSES.includes(payout.status) || ['reversed', 'cancelled'].includes(payout.status)) {
        return { status: 'already_done' };
    }
    if (payout.status === 'held') return { status: 'held' };
    const amount = round2(payout.workerAmount);
    if (!reservation.cancellationFee?.charged || amount <= 0) return { status: 'nothing_due' };

    const workerId = reservation.workerId?._id || reservation.workerId;
    if (!worker?.workerProfile) worker = workerId ? await User.findById(workerId) : null;
    if (!worker) return { status: 'no_worker' };

    if (!worker.workerProfile?.stripeConnectId) {
        reservation.payout.status = 'pending_account';
        reservation.payout.note = 'En attente de configuration du compte de paiement';
        await reservation.save();
        return { status: 'pending_account' };
    }
    if (!FEE_RETAINED_STATUSES.includes(reservation.paymentStatus)) {
        reservation.payout.status = 'pending_payment';
        reservation.payout.note = 'En attente du paiement client';
        await reservation.save();
        return { status: 'pending_payment' };
    }

    try {
        const sourceCharge = await chargeIdOf(reservation.paymentIntentId);
        const transfer = await stripe.transfers.create(
            {
                amount: Math.round(amount * 100),
                currency: 'cad',
                destination: worker.workerProfile.stripeConnectId,
                description: `Compensation annulation réservation #${reservation._id}`,
                ...(sourceCharge && { source_transaction: sourceCharge }),
                metadata: {
                    kind: 'cancellation_compensation',
                    reservationId: reservation._id.toString(),
                    workerId: worker._id.toString(),
                    originalAmount: reservation.cancellationFee?.amount,
                },
            },
            { idempotencyKey: `cancel_transfer_${reservation._id}` }, // une seule compensation
        );

        reservation.payout.status = 'paid';
        reservation.payout.stripeTransferId = transfer.id;
        reservation.payout.paidAt = new Date();
        reservation.payout.error = null;
        reservation.payout.note = null;
        await reservation.save();

        await User.findByIdAndUpdate(worker._id, { $inc: { 'workerProfile.totalEarnings': amount } });
        await Transaction.create({
            type: 'payout',
            status: 'succeeded',
            amount,
            reservationId: reservation._id,
            toUserId: worker._id,
            stripeTransferId: transfer.id,
            description: `Compensation annulation réservation #${reservation._id}`,
            processedAt: new Date(),
        }).catch((e) => console.error('[payout] Transaction de compensation non enregistrée:', e.message));

        return { status: 'paid', transferId: transfer.id, amount };
    } catch (error) {
        console.error('[payout] Virement de la compensation échoué:', error.message);
        reservation.payout.status = 'failed';
        reservation.payout.error = error.message;
        await reservation.save();
        return { status: 'failed', error: error.message };
    }
}

/**
 * Verse un pourboire deja paye par le client. Sans compte Stripe, il reste en
 * attente et part avec les versements en attente.
 */
async function payoutTip(reservation, worker) {
    const amount = round2(reservation.tipAmount);
    if (amount <= 0 || reservation.tipPayout?.status === 'paid') return { status: 'already_done' };
    if (!worker) worker = await User.findById(reservation.workerId);
    if (!worker?.workerProfile?.stripeConnectId) {
        reservation.tipPayout.status = 'pending';
        await reservation.save();
        return { status: 'pending' };
    }

    try {
        const sourceCharge = await chargeIdOf(reservation.tipPaymentIntentId);
        const transfer = await stripe.transfers.create(
            {
                amount: Math.round(amount * 100),
                currency: 'cad',
                destination: worker.workerProfile.stripeConnectId,
                description: `Pourboire pour réservation #${reservation._id}`,
                ...(sourceCharge && { source_transaction: sourceCharge }),
                metadata: {
                    kind: 'tip',
                    reservationId: reservation._id.toString(),
                    workerId: worker._id.toString(),
                },
            },
            { idempotencyKey: `tip_job_v2_${reservation._id}` },
        );
        reservation.tipPayout = { status: 'paid', stripeTransferId: transfer.id, paidAt: new Date(), error: null };
        await reservation.save();

        await Transaction.create({
            type: 'tip',
            status: 'succeeded',
            amount,
            reservationId: reservation._id,
            fromUserId: reservation.userId,
            toUserId: worker._id,
            stripeTransferId: transfer.id,
            description: `Pourboire pour réservation #${reservation._id}`,
            processedAt: new Date(),
        }).catch((e) => console.error('[payout] Transaction pourboire non enregistrée:', e.message));

        return { status: 'paid', transferId: transfer.id, amount };
    } catch (error) {
        console.error('[payout] Virement du pourboire échoué:', error.message);
        reservation.tipPayout.status = 'failed';
        reservation.tipPayout.error = error.message;
        await reservation.save();
        return { status: 'failed', error: error.message };
    }
}

/**
 * Reprend au deneigeur sa part d'un remboursement accorde au client apres un
 * litige perdu : 75 % du montant rembourse, au plus ce qui lui a ete attribue.
 * @returns {Promise<{recovered: number, method?: string, error?: string}>}
 */
async function recoverWorkerShare(reservation, refundAmount, reason) {
    const payout = reservation.payout || {};
    const attributed = payout.workerAmount || workerShareOf(reservation);
    const alreadyRecovered = payout.reversedAmount || 0;
    const transferred = PAID_STATUSES.includes(payout.status) || (payout.status === 'reversed' && payout.stripeTransferId);
    // Deja verse : workerAmount reste le montant vire, on deduit ce qui a ete
    // repris. Pas encore verse : workerAmount est deja reduit a chaque reprise.
    const remaining = transferred ? attributed - alreadyRecovered : attributed;
    // Au prorata : rembourser 40 % du prix reprend 40 % de sa part (les taxes
    // et frais rembourses ne lui avaient jamais ete verses)
    const fullShare = workerShareOf(reservation);
    const ratio = reservation.totalPrice > 0 ? Math.min(1, refundAmount / reservation.totalPrice) : 1;
    const toRecover = round2(Math.min(round2(fullShare * ratio), remaining));
    if (toRecover <= 0) return { recovered: 0 };

    let method;
    if (transferred) {
        if (!payout.stripeTransferId) return { recovered: 0, error: 'Virement introuvable' };
        try {
            await stripe.transfers.createReversal(
                payout.stripeTransferId,
                {
                    amount: Math.round(toRecover * 100),
                    metadata: { reservationId: reservation._id.toString(), reason: reason || 'Litige' },
                },
                { idempotencyKey: `reversal_job_${reservation._id}_${Math.round((alreadyRecovered + toRecover) * 100)}` },
            );
            method = 'transfer_reversal';
        } catch (error) {
            console.error('[payout] Reprise de la part échouée:', error.message);
            reservation.payout.reversalError = error.message;
            await reservation.save();
            return { recovered: 0, error: error.message };
        }
    } else {
        // Pas encore verse : on reduit ce qui reste a verser
        method = 'withheld';
    }

    reservation.payout.reversedAmount = round2(alreadyRecovered + toRecover);
    reservation.payout.reversalError = null;
    if (method === 'withheld') {
        reservation.payout.workerAmount = round2(attributed - toRecover);
        if (reservation.payout.workerAmount <= 0) reservation.payout.status = 'cancelled';
    } else {
        reservation.payout.status = 'reversed';
    }
    await reservation.save();

    if (reservation.workerId) {
        await User.findByIdAndUpdate(
            reservation.workerId._id || reservation.workerId,
            { $inc: { 'workerProfile.totalEarnings': -toRecover } },
        );
        await Transaction.create({
            type: 'payout_reversal',
            status: 'succeeded',
            amount: toRecover,
            reservationId: reservation._id,
            fromUserId: reservation.workerId._id || reservation.workerId,
            stripeTransferId: payout.stripeTransferId || undefined,
            description: reason || 'Part reprise après un litige',
            processedAt: new Date(),
        }).catch((e) => console.error('[payout] Transaction de reprise non enregistrée:', e.message));
    }

    return { recovered: toRecover, method };
}

/**
 * Rend au deneigeur une part reprise apres un litige qu'il gagne finalement
 * en appel. Le client garde son remboursement : la plateforme absorbe la
 * perte. Retenue (rien n'etait parti) : la somme redevient a verser.
 * Virement deja annule : un nouveau virement lui renvoie la somme.
 * @param {Document} reservation
 * @param {number} amount - Part a rendre (reprise par la decision annulee)
 * @param {string} key - Identifiant unique de la restitution (anti-doublon)
 * @returns {Promise<{restored: number, method?: string, error?: string}>}
 */
async function restoreWorkerShare(reservation, amount, key) {
    const toRestore = round2(Math.min(amount, reservation.payout?.reversedAmount || 0));
    if (toRestore <= 0) return { restored: 0 };
    const payout = reservation.payout;
    const workerId = reservation.workerId?._id || reservation.workerId;
    const transferred = PAID_STATUSES.includes(payout.status) || (payout.status === 'reversed' && payout.stripeTransferId);

    let method;
    let transferId;
    if (transferred) {
        const worker = workerId ? await User.findById(workerId) : null;
        if (!worker?.workerProfile?.stripeConnectId) {
            return { restored: 0, error: 'Compte de paiement du déneigeur introuvable' };
        }
        try {
            const transfer = await stripe.transfers.create(
                {
                    amount: Math.round(toRestore * 100),
                    currency: 'cad',
                    destination: worker.workerProfile.stripeConnectId,
                    description: `Part rendue après appel, réservation #${reservation._id}`,
                    metadata: { kind: 'restore', reservationId: reservation._id.toString(), workerId: worker._id.toString() },
                },
                { idempotencyKey: `restore_job_${reservation._id}_${key}` },
            );
            transferId = transfer.id;
            method = 'transfer';
        } catch (error) {
            console.error('[payout] Part non rendue au déneigeur:', error.message);
            return { restored: 0, error: error.message };
        }
        payout.reversedAmount = round2(payout.reversedAmount - toRestore);
        if (payout.status === 'reversed' && payout.reversedAmount <= 0) payout.status = 'paid';
    } else {
        method = 'released';
        payout.reversedAmount = round2(payout.reversedAmount - toRestore);
        payout.workerAmount = round2((payout.workerAmount || 0) + toRestore);
        if (payout.status === 'cancelled') payout.status = 'pending';
    }
    await reservation.save();

    if (workerId) {
        await User.findByIdAndUpdate(workerId, { $inc: { 'workerProfile.totalEarnings': toRestore } });
        await Transaction.create({
            type: 'payout',
            status: 'succeeded',
            amount: toRestore,
            reservationId: reservation._id,
            toUserId: workerId,
            stripeTransferId: transferId,
            description: `Part rendue après appel, réservation #${reservation._id}`,
            processedAt: new Date(),
        }).catch((e) => console.error('[payout] Transaction de restitution non enregistrée:', e.message));
    }

    // Retenue rendue : versee maintenant si possible (ou laissee en attente)
    if (method === 'released' && reservation.status === 'completed') {
        await payoutReservation(reservation);
    }

    return { restored: toRestore, method };
}

/**
 * Enregistre un pourboire que le client a paye (PaymentIntent de type "tip"
 * deja verifie) puis le verse au deneigeur. Sans danger si appele deux fois
 * (app + webhook) : un seul pourboire par reservation.
 * @returns {Promise<{ok: boolean, reservation?: object, duplicate?: boolean, conflict?: boolean}>}
 */
async function recordPaidTip(reservationId, amount, paymentIntentId) {
    const Reservation = require('../models/Reservation');
    const tip = round2(amount);

    const reservation = await Reservation.findOneAndUpdate(
        { _id: reservationId, status: 'completed', tipAmount: { $in: [0, null] }, tipPaymentIntentId: null },
        {
            $set: {
                tipAmount: tip,
                tipPaymentIntentId: paymentIntentId,
                'payout.tipAmount': tip,
                'tipPayout.status': 'pending',
            },
        },
        { new: true },
    ).populate('workerId', 'firstName lastName workerProfile');

    if (!reservation) {
        const existing = await Reservation.findById(reservationId).select('tipPaymentIntentId');
        if (existing?.tipPaymentIntentId === paymentIntentId) return { ok: true, duplicate: true, reservation: existing };
        // Un autre pourboire est deja enregistre : celui-ci doit etre rembourse
        return { ok: false, conflict: true };
    }

    const worker = reservation.workerId;
    if (worker) {
        await User.findByIdAndUpdate(worker._id, {
            $inc: {
                'workerProfile.totalTipsReceived': tip,
                'workerProfile.totalEarnings': tip,
            },
        });
        // Toujours dans sa liste ; en push seulement s'il garde le reglage
        const wantsPush = worker.workerProfile?.notificationPreferences?.tips !== false;
        await Notification[wantsPush ? 'createNotification' : 'create']({
            userId: worker._id,
            type: 'tipReceived',
            title: 'Pourboire reçu',
            message: `Un client vous a laissé un pourboire de ${tip.toFixed(2).replace('.', ',')} $.`,
            priority: 'high',
            reservationId: reservation._id,
            metadata: { tipAmount: tip },
        }).catch((e) => console.error('[tip] Notification non envoyée:', e.message));

        await payoutTip(reservation, worker);
    }

    return { ok: true, reservation };
}

module.exports = {
    recordPaidTip,
    chargeIdOf,
    workerShareOf,
    payoutReservation,
    payoutCancellationCompensation,
    pendingPayoutsFilter,
    DUE_PAYOUT_STATUSES,
    payoutTip,
    recoverWorkerShare,
    restoreWorkerShare,
    PAID_STATUSES,
};
