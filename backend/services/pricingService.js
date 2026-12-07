/**
 * Prix plancher d'une reservation, recalcule cote serveur.
 *
 * Le prix exact (taxes selon la province) est calcule dans l'application ;
 * le serveur verifie seulement que le montant recu n'est pas inferieur au
 * minimum possible pour ce service, afin qu'un client ne puisse pas fixer
 * lui-meme un prix derisoire.
 */
const { PRICING, WORKER_PERCENT } = require('../config/constants');

const round2 = (n) => Math.round((n || 0) * 100) / 100;

/** Facteur le plus bas connu : pour un type inconnu, on reste prudent. */
const LOWEST_VEHICLE_FACTOR = 0.7;

/**
 * @param {Object} params
 * @param {string} [params.vehicleType] - type du vehicule (Vehicle.type)
 * @param {string} [params.parkingLevel] - niveau de la place (ParkingSpot.level)
 * @param {number} [params.snowDepthCm]
 * @param {string[]} [params.serviceOptions]
 * @returns {number} Total minimum accepte, en CAD, arrondi au cent inferieur
 */
const minimumTotal = ({ vehicleType, parkingLevel, snowDepthCm, serviceOptions = [] }) => {
    const vehicleFactor = PRICING.VEHICLE_FACTORS[vehicleType] ?? LOWEST_VEHICLE_FACTOR;
    const parkingFactor = parkingLevel ? (PRICING.PARKING_FACTORS[parkingLevel] ?? 0.6) : 1.0;

    let price = PRICING.BASE_PRICE * vehicleFactor * parkingFactor;
    if (snowDepthCm && snowDepthCm > 10) {
        price += (snowDepthCm - 10) * PRICING.PRICE_PER_CM_OVER_10;
    }
    for (const option of serviceOptions) {
        price += PRICING.OPTION_SURCHARGES[option] || 0;
    }
    price += PRICING.SERVICE_FEE + PRICING.INSURANCE_FEE;

    const withMinTax = price * (1 + PRICING.MIN_TAX_RATE);
    return Math.floor(withMinTax * 100) / 100;
};

/**
 * Decompose le prix paye : taxes (reversees a l'Etat), frais de service et
 * d'assurance (plateforme) et prix du service (partage avec le deneigeur).
 * Le prix du service est deduit du total, jamais recu de l'app.
 * @param {number} totalPrice - Total paye, taxes comprises
 * @param {string} [provinceCode] - Province des taxes, detectee par l'app
 * @returns {{provinceCode: string, taxRate: number, taxAmount: number,
 *            serviceFee: number, insuranceFee: number, subtotal: number}}
 */
// Premiere lettre du code postal canadien -> province (X : NT et NU, meme taux)
const POSTAL_PREFIX_PROVINCE = {
    A: 'NL', B: 'NS', C: 'PE', E: 'NB', G: 'QC', H: 'QC', J: 'QC',
    K: 'ON', L: 'ON', M: 'ON', N: 'ON', P: 'ON', R: 'MB', S: 'SK',
    T: 'AB', V: 'BC', X: 'NT', Y: 'YT',
};

/**
 * Province des taxes d'apres le code postal de l'adresse du service, comme
 * le font les commercants (lieu de la prestation). null sans code postal.
 * @param {string} [address]
 * @returns {string|null}
 */
const provinceFromAddress = (address) => {
    const match = /\b([A-Z])\d[A-Z]\s?\d[A-Z]\d\b/.exec(String(address || '').toUpperCase());
    return (match && POSTAL_PREFIX_PROVINCE[match[1]]) || null;
};

const priceBreakdown = (totalPrice, provinceCode) => {
    const code = PRICING.TAX_RATES[provinceCode] !== undefined ? provinceCode : PRICING.DEFAULT_PROVINCE;
    const taxRate = PRICING.TAX_RATES[code];
    const total = Number(totalPrice) || 0;
    const beforeTax = total / (1 + taxRate);
    return {
        provinceCode: code,
        taxRate,
        taxAmount: round2(total - beforeTax),
        serviceFee: PRICING.SERVICE_FEE,
        insuranceFee: PRICING.INSURANCE_FEE,
        subtotal: Math.max(0, round2(beforeTax - PRICING.SERVICE_FEE - PRICING.INSURANCE_FEE)),
    };
};

/**
 * Part du deneigeur pour une reservation (hors pourboire) : 75 % du prix du
 * service. Les reservations creees avant la decomposition du prix gardent
 * la regle promise a l'epoque (75 % du total).
 * @param {Object|number} reservation - Reservation, ou ancien total seul
 */
const workerShareOf = (reservation) => {
    if (typeof reservation === 'number' || reservation == null) {
        return round2((reservation || 0) * WORKER_PERCENT);
    }
    const subtotal = reservation.pricing?.subtotal;
    const base = typeof subtotal === 'number' ? subtotal : (reservation.totalPrice || 0);
    return round2(base * WORKER_PERCENT);
};

/** Ce que garde la plateforme avant taxes : commission + frais (ou 25 % de l'ancien total). */
const platformFeeOf = (reservation) => {
    const pricing = reservation?.pricing;
    if (typeof pricing?.subtotal !== 'number') {
        return round2((reservation?.totalPrice || 0) - workerShareOf(reservation));
    }
    return round2(pricing.subtotal - workerShareOf(reservation)
        + (pricing.serviceFee || 0) + (pricing.insuranceFee || 0));
};

/** Meme regle que workerShareOf, en agregation MongoDB (statistiques). */
const workerShareExpr = {
    $round: [{
        $multiply: [
            { $ifNull: ['$pricing.subtotal', { $ifNull: ['$totalPrice', 0] }] },
            WORKER_PERCENT,
        ],
    }, 2],
};

module.exports = { minimumTotal, priceBreakdown, provinceFromAddress, workerShareOf, platformFeeOf, workerShareExpr };
