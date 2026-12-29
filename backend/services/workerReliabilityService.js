/**
 * Fiabilite des deneigeurs : une seule regle pour toutes les defaillances
 * (annulation d'un travail accepte, travail jamais effectue).
 *
 * Comme sur les plateformes de livraison et de transport : des points selon
 * la gravite, comptes sur 30 jours glissants (une erreur ancienne ne suit
 * pas le deneigeur), un avertissement puis une suspension toujours datee.
 * Apres une suspension, le compteur repart de zero ; une recidive dans les
 * 90 jours allonge la suspension.
 *
 * Les litiges juges par un admin gardent leurs propres sanctions
 * (disputeController.applyPenalty) : ils sont examines au cas par cas.
 */

const User = require('../models/User');
const Notification = require('../models/Notification');
const { RELIABILITY } = require('../config/constants');

const DAY_MS = 24 * 60 * 60 * 1000;

/** Gravite d'une annulation par le deneigeur selon l'avancement du travail. */
const cancellationKind = (status) => (status === 'assigned' ? 'cancel_before_route' : 'cancel_en_route');

/** Debut de la periode comptee : 30 jours, ou depuis la fin d'une suspension / une remise a zero. */
const countingSince = (workerProfile, now) => {
    const starts = [now.getTime() - RELIABILITY.WINDOW_DAYS * DAY_MS];
    if (workerProfile.incidentsResetAt) starts.push(new Date(workerProfile.incidentsResetAt).getTime());
    const until = workerProfile.suspendedUntil ? new Date(workerProfile.suspendedUntil).getTime() : 0;
    if (workerProfile.lastAutoSuspensionAt && until && until <= now.getTime()) starts.push(until);
    return new Date(Math.max(...starts));
};

/** Points des defaillances comptees aujourd'hui. */
const windowPointsOf = (workerProfile, now = new Date()) => {
    const since = countingSince(workerProfile, now);
    return (workerProfile.cancellationHistory || [])
        .filter((h) => h.cancelledAt && new Date(h.cancelledAt) >= since)
        .reduce((sum, h) => sum + (typeof h.points === 'number' ? h.points : 1), 0);
};

const formatDate = (date) => date.toLocaleDateString('fr-CA', {
    day: 'numeric', month: 'long', timeZone: 'America/Toronto',
});

/**
 * Enregistre une defaillance et applique la consequence.
 * @param {ObjectId|string} workerId
 * @param {Object} incident
 * @param {string} incident.kind - cancel_before_route | cancel_en_route | expired
 * @param {ObjectId} [incident.reservationId]
 * @param {string} [incident.reason]
 * @returns {Promise<null | {points: number, windowPoints: number,
 *   consequence: null | {type: 'warning'|'suspension', message: string, suspendedUntil?: Date},
 *   stats: {totalCancellations: number, warningCount: number, isSuspended: boolean}}>}
 */
async function recordIncident(workerId, { kind, reservationId, reason }) {
    const worker = await User.findById(workerId);
    if (!worker || !worker.workerProfile) return null;

    const now = new Date();
    const wp = worker.workerProfile;
    const points = RELIABILITY.POINTS[kind] ?? 1;

    wp.totalCancellations = (wp.totalCancellations || 0) + 1;
    wp.cancellationHistory = wp.cancellationHistory || [];
    wp.cancellationHistory.push({ reservationId, reason: reason || kind, kind, points, cancelledAt: now });

    const windowPoints = windowPointsOf(wp, now);
    let consequence = null;

    if (windowPoints >= RELIABILITY.SUSPENSION_POINTS) {
        const repeat = wp.lastAutoSuspensionAt
            && now - new Date(wp.lastAutoSuspensionAt) < RELIABILITY.REPEAT_WINDOW_DAYS * DAY_MS;
        const days = repeat ? RELIABILITY.REPEAT_SUSPENSION_DAYS : RELIABILITY.SUSPENSION_DAYS;
        const suspendedUntil = new Date(now.getTime() + days * DAY_MS);

        wp.isSuspended = true;
        wp.suspendedUntil = suspendedUntil;
        wp.suspensionReason = `${windowPoints} points de fiabilité en ${RELIABILITY.WINDOW_DAYS} jours`;
        wp.lastAutoSuspensionAt = now;
        wp.isAvailable = false; // plus aucun travail propose ni accepte

        consequence = {
            type: 'suspension',
            suspendedUntil,
            message: `Votre compte est suspendu ${days} jours, jusqu'au ${formatDate(suspendedUntil)} : ${windowPoints} points de fiabilité en ${RELIABILITY.WINDOW_DAYS} jours.${repeat ? ' Deuxième suspension en 90 jours.' : ''} Si vous pensez qu'il s'agit d'une erreur, contactez le support.`,
        };
    } else if (windowPoints >= RELIABILITY.WARNING_POINTS) {
        wp.warningCount = (wp.warningCount || 0) + 1;
        consequence = {
            type: 'warning',
            message: `Avertissement : ${windowPoints} points de fiabilité sur ${RELIABILITY.WINDOW_DAYS} jours. À ${RELIABILITY.SUSPENSION_POINTS} points, votre compte est suspendu ${RELIABILITY.SUSPENSION_DAYS} jours.`,
        };
    }

    await worker.save();

    if (consequence) {
        await Notification.createNotification({
            userId: worker._id,
            type: 'systemNotification',
            title: consequence.type === 'suspension' ? 'Compte suspendu' : 'Avertissement de fiabilité',
            message: consequence.message,
            priority: 'high',
            reservationId: reservationId || null,
        }).catch((err) => console.error('[reliability] Notification non envoyée:', err.message));
    }

    return {
        points,
        windowPoints,
        consequence,
        stats: {
            totalCancellations: wp.totalCancellations,
            warningCount: wp.warningCount || 0,
            isSuspended: Boolean(wp.isSuspended),
        },
    };
}

/**
 * Retire les points d'une defaillance reconnue a tort (ex. absence annulee
 * en appel) et leve la suspension automatique si les points restants ne la
 * justifient plus. Les suspensions decidees par un admin ne sont pas touchees.
 * @returns {Promise<{removed: number, suspensionLifted: boolean}>}
 */
async function cancelIncident(workerId, reservationId) {
    const worker = await User.findById(workerId);
    const wp = worker?.workerProfile;
    if (!wp) return { removed: 0, suspensionLifted: false };

    let removed = 0;
    for (const h of wp.cancellationHistory || []) {
        if (String(h.reservationId) === String(reservationId) && (h.points || 0) > 0) {
            removed += h.points;
            h.points = 0;
        }
    }
    if (removed === 0) return { removed: 0, suspensionLifted: false };

    const now = new Date();
    const autoSuspended = wp.isSuspended && wp.suspendedUntil && new Date(wp.suspendedUntil) > now
        && wp.lastAutoSuspensionAt && /points de fiabilité/.test(wp.suspensionReason || '');
    let suspensionLifted = false;
    if (autoSuspended && windowPointsOf(wp, now) < RELIABILITY.SUSPENSION_POINTS) {
        wp.isSuspended = false;
        wp.suspendedUntil = null;
        wp.suspensionReason = null;
        wp.lastAutoSuspensionAt = null;
        suspensionLifted = true;
    }
    await worker.save();
    return { removed, suspensionLifted };
}

module.exports = { recordIncident, cancelIncident, cancellationKind, windowPointsOf };
