/**
 * Paiements de reservation sans reservation. L'app debite la carte puis cree
 * la reservation : si cette seconde demande n'arrive jamais (reseau coupe,
 * app fermee), le client a paye pour rien. Une tache planifiee rembourse ces
 * paiements une fois le delai de creation depasse.
 */

const Reservation = require('../models/Reservation');
const Notification = require('../models/Notification');

/** Au-dela, un paiement ne peut plus servir a creer une reservation. */
const PAYMENT_USABLE_MINUTES = 30;
/** Rembourse apres ce delai (marge sur le precedent : jamais les deux a la fois). */
const ORPHAN_AFTER_MINUTES = 40;
/** Paiements plus anciens deja traites par les passages precedents. */
const LOOKBACK_HOURS = 48;

const stripeClient = () => require('stripe')(process.env.STRIPE_SECRET_KEY);

/** Montant deja rembourse ou conteste sur le paiement (charge developpee). */
const alreadySettled = (intent) => {
    const charge = intent.latest_charge;
    return Boolean(charge && typeof charge === 'object'
        && (charge.refunded || charge.amount_refunded > 0 || charge.disputed));
};

/**
 * true si ce paiement peut encore servir a creer une reservation : ni trop
 * ancien (sinon la tache le rembourse), ni deja rembourse.
 */
function isPaymentStillUsable(intent, now = new Date()) {
    if (alreadySettled(intent)) return false;
    if (!intent.created) return true;
    return now.getTime() - intent.created * 1000 <= PAYMENT_USABLE_MINUTES * 60 * 1000;
}

/** Rembourse un paiement de reservation reussi qui n'a servi a rien. */
async function refundIfOrphan(stripe, intent) {
    if (intent.status !== 'succeeded' || !intent.metadata?.userId) return false;
    // Les pourboires ont leur propre suivi (app + webhook)
    if (intent.metadata.type === 'tip') return false;
    if (alreadySettled(intent)) return false;
    if (await Reservation.exists({ $or: [{ paymentIntentId: intent.id }, { tipPaymentIntentId: intent.id }] })) {
        return false;
    }

    // Meme cle que le remboursement fait a la creation : jamais deux fois
    await stripe.refunds.create(
        { payment_intent: intent.id, reason: 'requested_by_customer' },
        { idempotencyKey: `orphan_refund_${intent.id}` },
    );

    const amount = ((intent.amount_received ?? intent.amount ?? 0) / 100).toFixed(2);
    await Notification.createNotification({
        userId: intent.metadata.userId,
        type: 'refundProcessed',
        title: 'Paiement remboursé',
        message: `Votre réservation n'a pas pu être enregistrée : les ${amount} $ payés vous sont remboursés en entier. Ils apparaîtront sur votre carte sous 5 à 10 jours ouvrables.`,
        priority: 'high',
    }).catch((err) => console.error('[orphan-payments] Notification non envoyée:', err.message));

    console.warn(`💸 Paiement sans réservation remboursé: ${intent.id} (${amount} $)`);
    return true;
}

/**
 * Parcourt les paiements recents et rembourse ceux qui n'ont donne aucune
 * reservation. Appelee par la tache planifiee.
 * @returns {Promise<{refunded: string[], errors: number}>}
 */
async function refundOrphanPayments(now = new Date()) {
    const stripe = stripeClient();
    const created = {
        gte: Math.floor((now.getTime() - LOOKBACK_HOURS * 3600 * 1000) / 1000),
        lte: Math.floor((now.getTime() - ORPHAN_AFTER_MINUTES * 60 * 1000) / 1000),
    };
    const refunded = [];
    let errors = 0;
    let startingAfter;

    for (let page = 0; page < 20; page++) {
        const list = await stripe.paymentIntents.list({
            created,
            limit: 100,
            expand: ['data.latest_charge'],
            ...(startingAfter && { starting_after: startingAfter }),
        });
        for (const intent of list.data || []) {
            try {
                if (await refundIfOrphan(stripe, intent)) refunded.push(intent.id);
            } catch (error) {
                errors += 1;
                console.error(`[orphan-payments] Remboursement impossible ${intent.id}:`, error.message);
            }
        }
        if (!list.has_more || !list.data?.length) break;
        startingAfter = list.data[list.data.length - 1].id;
    }

    return { refunded, errors };
}

module.exports = {
    refundOrphanPayments,
    isPaymentStillUsable,
    PAYMENT_USABLE_MINUTES,
    ORPHAN_AFTER_MINUTES,
};
