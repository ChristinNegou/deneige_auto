/**
 * Rend paymentIntentId unique dans la collection reservations : un paiement
 * Stripe ne peut servir qu'a une seule reservation.
 *
 * 1. Liste les paiements deja utilises par plusieurs reservations (a regler
 *    a la main avant de continuer : le script s'arrete s'il en trouve).
 * 2. Supprime l'ancien index non unique "paymentIntentId_1".
 * 3. Cree l'index unique "paymentIntentId_unique" (celui du modele).
 *
 * Exécution: node scripts/make-payment-intent-unique.js
 */

const mongoose = require('mongoose');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

async function main() {
    if (!process.env.MONGODB_URI) {
        throw new Error('MONGODB_URI n\'est pas défini dans le fichier .env');
    }
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('✅ Connecté à MongoDB');

    const Reservation = require('../models/Reservation');
    const collection = Reservation.collection;

    const duplicates = await collection.aggregate([
        { $match: { paymentIntentId: { $type: 'string' } } },
        { $group: { _id: '$paymentIntentId', count: { $sum: 1 }, reservations: { $push: '$_id' } } },
        { $match: { count: { $gt: 1 } } },
    ]).toArray();

    if (duplicates.length > 0) {
        console.error(`❌ ${duplicates.length} paiement(s) utilisé(s) par plusieurs réservations :`);
        for (const d of duplicates) {
            console.error(`   ${d._id} -> ${d.reservations.join(', ')}`);
        }
        console.error('Réglez ces réservations (remboursement ou annulation), puis relancez le script.');
        process.exitCode = 1;
        return;
    }

    const indexes = await collection.indexes();
    if (indexes.some((i) => i.name === 'paymentIntentId_1')) {
        await collection.dropIndex('paymentIntentId_1');
        console.log('🗑️  Ancien index paymentIntentId_1 supprimé');
    }

    await Reservation.createIndexes();
    const created = (await collection.indexes()).find((i) => i.name === 'paymentIntentId_unique');
    console.log(created?.unique
        ? '✅ Index unique paymentIntentId_unique en place'
        : '⚠️ Index unique introuvable après création');
}

main()
    .catch((error) => {
        console.error('❌ Erreur:', error.message);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
