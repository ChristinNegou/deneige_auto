/**
 * Distance a vol d'oiseau entre deux points (formule de haversine).
 * @returns {number} distance en km
 */
const distanceKm = (lat1, lng1, lat2, lng2) => {
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2
        + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

/**
 * Distance maximale entre la nouvelle adresse d'une reservation modifiee et
 * son adresse d'origine : meme ville ou banlieue. Au-dela, le prix paye et
 * les deneigeurs prevenus ne correspondent plus ; il faut une nouvelle
 * reservation. Meme valeur dans l'app (AppConfig.maxEditDistanceKm).
 */
const MAX_EDIT_DISTANCE_KM = 20;

module.exports = { distanceKm, MAX_EDIT_DISTANCE_KM };
