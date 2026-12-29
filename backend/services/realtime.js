/**
 * Acces a Socket.IO depuis les modeles et services (sans passer par req.app).
 * server.js l'enregistre au demarrage ; dans les tests il reste vide et
 * les envois sont simplement ignores.
 */
let io = null;

const setIO = (instance) => {
    io = instance;
};

/** Envoie un evenement a un utilisateur connecte (salle user:<id>). */
const emitToUser = (userId, event, payload) => {
    if (!io || !userId) return;
    try {
        io.to(`user:${userId}`).emit(event, payload);
    } catch (err) {
        console.error(`[realtime] ${event} non envoye:`, err.message);
    }
};

/** Envoie un evenement a tous les admins connectes (salle admins). */
const emitToAdmins = (event, payload) => {
    if (!io) return;
    try {
        io.to('admins').emit(event, payload);
    } catch (err) {
        console.error(`[realtime] ${event} non envoye aux admins:`, err.message);
    }
};

module.exports = { setIO, emitToUser, emitToAdmins };
