/**
 * Emplacement du vehicule dans une reservation : un numero de place tape par
 * le client, ou une description libre. Le catalogue de places (ParkingSpot)
 * n'est pas utilise par les reservations.
 *
 * Formats recus de l'app (parkingSpotId) : "manual-<numero>", "custom-<texte>",
 * ou "manual" avec parkingSpotNumber. Sans parkingSpotId, parkingSpotNumber
 * ou customLocation directement.
 */

const MAX_SPOT_NUMBER = 20;
const MAX_CUSTOM_LOCATION = 200;

const fail = (code, message) => ({ error: { code, message } });

/**
 * @returns {{parkingSpotNumber: string|null, customLocation: string|null}
 *   | {error: {code: string, message: string}} | null} null si rien n'est fourni
 */
function parseParkingLocation({ parkingSpotId, parkingSpotNumber, customLocation } = {}) {
    let number = null;
    let location = null;

    if (parkingSpotId !== undefined && parkingSpotId !== null && parkingSpotId !== '') {
        if (typeof parkingSpotId !== 'string') {
            return fail('INVALID_LOCATION', 'Emplacement invalide.');
        }
        if (parkingSpotId === 'manual') {
            number = parkingSpotNumber;
        } else if (parkingSpotId.startsWith('manual-')) {
            number = parkingSpotId.slice('manual-'.length);
        } else if (parkingSpotId.startsWith('custom-')) {
            location = parkingSpotId.slice('custom-'.length);
        } else {
            return fail('PARKING_SPOT_UNSUPPORTED',
                'Indiquez le numéro de votre place ou décrivez où se trouve le véhicule.');
        }
    } else if (parkingSpotNumber !== undefined && parkingSpotNumber !== null) {
        number = parkingSpotNumber;
    } else if (customLocation !== undefined && customLocation !== null) {
        location = customLocation;
    } else {
        return null;
    }

    if (number !== null && typeof number !== 'string') return fail('INVALID_LOCATION', 'Emplacement invalide.');
    if (location !== null && typeof location !== 'string') return fail('INVALID_LOCATION', 'Emplacement invalide.');
    number = number?.trim() || null;
    location = location?.trim() || null;

    if (!number && !location) {
        return fail('LOCATION_REQUIRED', 'Indiquez le numéro de votre place ou décrivez où se trouve le véhicule.');
    }
    if (number && number.length > MAX_SPOT_NUMBER) {
        return fail('LOCATION_TOO_LONG', `Le numéro de place ne peut pas dépasser ${MAX_SPOT_NUMBER} caractères.`);
    }
    if (location && location.length > MAX_CUSTOM_LOCATION) {
        return fail('LOCATION_TOO_LONG', `La description de l’emplacement ne peut pas dépasser ${MAX_CUSTOM_LOCATION} caractères.`);
    }
    return { parkingSpotNumber: number, customLocation: location };
}

module.exports = { parseParkingLocation, MAX_SPOT_NUMBER, MAX_CUSTOM_LOCATION };
