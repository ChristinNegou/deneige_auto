/**
 * Alertes envoyees a tous les admins (liste de notifications du site admin
 * et push s'ils l'acceptent). Ne fait jamais echouer l'operation appelante.
 */

const User = require('../models/User');
const Notification = require('../models/Notification');

/**
 * @param {string} title - Titre court (100 caracteres max)
 * @param {string} message - Ce qui s'est passe et quoi faire
 * @param {Object} [options]
 * @param {ObjectId|string} [options.reservationId]
 */
async function alertAdmins(title, message, { reservationId = null } = {}) {
    try {
        const admins = await User.find({ role: 'admin' }).select('_id').lean();
        await Promise.all(admins.map((admin) => Notification.createNotification({
            userId: admin._id,
            type: 'systemNotification',
            title,
            message,
            reservationId,
            priority: 'high',
        }).catch((err) => console.error('[admin-alert] Alerte non envoyée:', err.message))));
    } catch (error) {
        console.error('[admin-alert] Admins introuvables:', error.message);
    }
}

/** Remboursement refuse par Stripe : la reservation reste "Remboursement a refaire". */
function alertRefundFailed(reservation, amount, error) {
    const ref = reservation._id.toString().slice(-6);
    return alertAdmins(
        'Remboursement à refaire',
        `Le remboursement de ${Number(amount || 0).toFixed(2)} $ de la réservation #${ref} a été refusé par Stripe (${error?.message || error}). Refaites-le depuis la fiche de la réservation.`,
        { reservationId: reservation._id },
    );
}

module.exports = { alertAdmins, alertRefundFailed };
