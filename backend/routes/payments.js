/**
 * Routes de paiement Stripe : création d'intentions, confirmation, méthodes de paiement, remboursements et versements.
 * @module routes/payments
 */

const express = require('express');
const router = express.Router();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { protect } = require('../middleware/auth');
const User = require('../models/User');
const {
  getPaymentMethods,
  savePaymentMethod,
  deletePaymentMethod,
  setDefaultPaymentMethod,
  getPendingPayouts,
  getWorkerPayoutHistory,
  getWorkerEarningsSummary,
} = require('../controllers/paymentController');
const { paymentLimiter } = require('../middleware/rateLimiter');
const { validateCreatePaymentIntent } = require('../middleware/validators');
const { handleError } = require('../utils/errorHandler');

// --- Création et confirmation de paiement ---

/**
 * POST /api/payments/create-intent
 * Cree le paiement du client (avant la reservation). Le deneigeur n'est
 * jamais paye ici : sa part est versee par services/payoutService une fois
 * le travail termine (photo a l'appui), ce qui permet de rembourser ou de
 * retenir son versement en cas d'annulation ou de contestation.
 * @param {number} req.body.amount - Montant en dollars CAD
 * @param {string} [req.body.reservationId] - ID de la réservation liée
 * @returns {Object} clientSecret et paymentIntentId
 */
router.post('/create-intent', protect, paymentLimiter, validateCreatePaymentIntent, async (req, res) => {
    try {
        const { amount, reservationId } = req.body;
        const user = await User.findById(req.user.id);
        const amountInCents = Math.round(amount * 100);

        // Une cle par tentative : evite une double charge si la requete est rejouee
        const idempotencyKey = `payment_${req.user.id}_${reservationId || 'temp'}_${amountInCents}_${Date.now()}`;

        const paymentIntentParams = {
            amount: amountInCents,
            currency: 'cad',
            automatic_payment_methods: { enabled: true },
            metadata: {
                userId: req.user.id.toString(),
                reservationId: reservationId || 'temp',
                idempotencyKey,
            },
        };
        if (user?.stripeCustomerId) {
            paymentIntentParams.customer = user.stripeCustomerId;
        }

        const paymentIntent = await stripe.paymentIntents.create(paymentIntentParams, { idempotencyKey });

        res.status(200).json({
            success: true,
            clientSecret: paymentIntent.client_secret,
            paymentIntentId: paymentIntent.id,
        });
    } catch (error) {
        return handleError(res, error, 'payments:create-intent', 'Erreur lors de la création du paiement');
    }
});

// Paiement d'une reservation : verifie a la creation (POST /api/reservations)
// et par le webhook payment_intent.succeeded.

// --- Gestion des méthodes de paiement ---

/**
 * GET /api/payments/payment-methods
 * Récupère les méthodes de paiement enregistrées du client.
 */
router.get('/payment-methods', protect, getPaymentMethods);

/**
 * POST /api/payments/payment-methods
 * Ajoute une nouvelle méthode de paiement au client.
 */
router.post('/payment-methods', protect, savePaymentMethod);

/**
 * DELETE /api/payments/payment-methods/:id
 * Supprime une méthode de paiement.
 */
router.delete('/payment-methods/:id', protect, deletePaymentMethod);

/**
 * PATCH /api/payments/payment-methods/:id/default
 * Définit une méthode de paiement comme méthode par défaut.
 */
router.patch('/payment-methods/:id/default', protect, setDefaultPaymentMethod);

// --- Remboursements ---

// Les remboursements passent par l'annulation (regles d'annulation), les
// litiges ou l'admin (POST /api/admin/reservations/:id/refund) : un client
// ne peut pas se rembourser lui-meme.


// --- Versements aux déneigeurs ---

// Les versements passent tous par services/payoutService (fin du
// deneigement, activation du compte Stripe, bouton de l'admin).

/**
 * GET /api/payments/payouts/pending
 * Récupère les versements en attente du déneigeur.
 */
router.get('/payouts/pending', protect, getPendingPayouts);

/**
 * GET /api/payments/payouts/history
 * Retourne l'historique des versements reçus par le déneigeur.
 */
router.get('/payouts/history', protect, getWorkerPayoutHistory);

/**
 * GET /api/payments/payouts/summary
 * Retourne le résumé des gains du déneigeur (total, en attente, transféré).
 */
router.get('/payouts/summary', protect, getWorkerEarningsSummary);

module.exports = router;