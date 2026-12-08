/**
 * Suspension d'un compte par un admin : elle se termine a sa date de fin.
 * @module utils/suspension
 */

/** Le compte est encore suspendu (pas de date de fin = jusqu'a nouvel ordre). */
const isSuspensionActive = (user) => Boolean(user?.isSuspended)
    && (!user.suspendedUntil || new Date(user.suspendedUntil) > new Date());

/**
 * Leve une suspension dont la date de fin est passee (et la meme suspension
 * copiee dans le profil du deneigeur). Enregistre le compte si besoin.
 * @returns {Promise<boolean>} true si une suspension a ete levee
 */
const clearExpiredSuspension = async (user) => {
    if (!user?.isSuspended || isSuspensionActive(user)) return false;
    user.isSuspended = false;
    user.suspendedUntil = null;
    user.suspensionReason = null;
    user.isActive = true;
    const wp = user.workerProfile;
    if (wp?.isSuspended && wp.suspendedUntil && new Date(wp.suspendedUntil) <= new Date()) {
        wp.isSuspended = false;
        wp.suspendedUntil = null;
        wp.suspensionReason = null;
    }
    await user.save({ validateBeforeSave: false });
    return true;
};

module.exports = { isSuspensionActive, clearExpiredSuspension };
