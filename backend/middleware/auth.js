/**
 * Middleware d'authentification et d'autorisation JWT.
 * Vérifie le token Bearer, attache l'utilisateur à req.user et gère les suspensions.
 * @module middleware/auth
 */

const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { clearExpiredSuspension } = require('../utils/suspension');

/**
 * Protège une route en vérifiant le token JWT Bearer.
 * Attache l'utilisateur décodé à req.user. Rejette les comptes suspendus.
 */
exports.protect = async (req, res, next) => {
    let token;

    // Vérifier si le token existe dans les headers
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
        token = req.headers.authorization.split(' ')[1];
    }

    // Vérifier si le token existe
    if (!token) {
        return res.status(401).json({
            success: false,
            message: 'Non autorisé - Token manquant',
        });
    }

    try {
        // Vérifier le token
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        // Récupérer l'utilisateur depuis la base de données
        req.user = await User.findById(decoded.id).select('-password');

        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: 'Utilisateur non trouvé',
            });
        }

        // Mot de passe change depuis l'ouverture de cette session
        if (req.user.passwordChangedAt && decoded.iat * 1000 < req.user.passwordChangedAt.getTime()) {
            return res.status(401).json({
                success: false,
                code: 'PASSWORD_CHANGED',
                message: 'Votre mot de passe a été changé. Reconnectez-vous.',
            });
        }

        // Vérifier si l'utilisateur est suspendu (levee a sa date de fin)
        await clearExpiredSuspension(req.user);
        if (req.user.isSuspended) {
            const suspendedUntilStr = req.user.suspendedUntil
                ? req.user.suspendedUntil.toLocaleDateString('fr-CA')
                : 'indéterminée';

            return res.status(403).json({
                success: false,
                code: 'USER_SUSPENDED',
                message: 'Votre compte est suspendu',
                suspensionDetails: {
                    reason: req.user.suspensionReason || 'Non spécifiée',
                    suspendedUntil: req.user.suspendedUntil,
                    suspendedUntilDisplay: suspendedUntilStr,
                },
            });
        }

        next();
    } catch (error) {
        return res.status(401).json({
            success: false,
            message: 'Non autorisé - Token invalide',
        });
    }
};

/**
 * Restreint l'accès à certains rôles utilisateur.
 * Doit être utilisé après le middleware protect.
 * @param {...string} roles - Rôles autorisés (ex: 'admin', 'snowWorker')
 * @returns {Function} Middleware Express
 */
exports.authorize = (...roles) => {
    return (req, res, next) => {
        if (!roles.includes(req.user.role)) {
            return res.status(403).json({
                success: false,
                message: `Le rôle ${req.user.role} n'est pas autorisé à accéder à cette ressource`,
            });
        }
        next();
    };
};