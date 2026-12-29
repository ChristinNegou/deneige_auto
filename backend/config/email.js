const { Resend } = require('resend');

// Validation de la configuration email en production
const isProduction = process.env.NODE_ENV === 'production';
const isTest = process.env.NODE_ENV === 'test';

// Initialiser Resend de manière lazy pour éviter les erreurs pendant les tests
let resend = null;
const getResend = () => {
    if (!resend) {
        const apiKey = (process.env.RESEND_API_KEY || '').trim();

        // Sans cle, Resend repond "API key is invalid" : on le dit clairement
        if (!apiKey && !isTest) {
            console.error('[CRITICAL] RESEND_API_KEY manquante : ajoutez-la dans backend/.env (local) ou dans les variables Railway (production). Clé sur https://resend.com/api-keys');
            throw new Error('RESEND_API_KEY non configurée');
        }

        resend = new Resend(apiKey || 'test_key');
    }
    return resend;
};

// Valider l'adresse email d'envoi
const getEmailFrom = () => {
    const emailFrom = process.env.EMAIL_FROM;

    // En production, interdire l'utilisation de l'adresse de test Resend
    if (isProduction && (!emailFrom || emailFrom.includes('resend.dev'))) {
        console.error('[CRITICAL] EMAIL_FROM non configurée correctement en production!');
        throw new Error('EMAIL_FROM doit être une adresse email valide en production (pas resend.dev)');
    }

    return emailFrom || 'Deneige Auto <onboarding@resend.dev>';
};

// Envoyer un email
const sendEmail = async (options) => {
    console.log('\n[*] Préparation de l\'envoi d\'email avec Resend...');
    console.log('[*] Destinataire:', options.email);
    console.log('[*] Sujet:', options.subject);

    try {
        console.log('[*] Envoi de l\'email en cours...');
        const { data, error } = await getResend().emails.send({
            from: getEmailFrom(),
            to: [options.email],
            subject: options.subject,
            html: options.html,
        });

        if (error) {
            console.error('[X] Erreur Resend:', error);
            throw new Error(error.message);
        }

        console.log('[OK] Email envoyé avec succes:', data.id);
        return data;
    } catch (error) {
        console.error('[X] Erreur lors de l\'envoi de l\'email:', error);
        console.error('[X] Message:', error.message);
        throw error;
    }
};

// Template d'email pour la réinitialisation de mot de passe
/**
 * Adresse publique du serveur : la page /reset-password est servie par le
 * serveur lui-meme (public/reset-password.html), comme les pages Stripe
 * Connect (APP_URL). FRONTEND_URL reste accepte pour les anciennes configs.
 * Sans adresse, on refuse d'envoyer un lien casse ("undefined/...").
 */
const resetBaseUrl = () => {
    const base = (process.env.APP_URL || process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(base)) {
        console.error('[CRITICAL] APP_URL non configurée : impossible de créer le lien de réinitialisation');
        throw new Error('APP_URL doit être configurée pour les liens de réinitialisation');
    }
    return base;
};

const sendPasswordResetEmail = async (user, resetToken) => {
    console.log('[*] Génération du template email pour:', user.email);

    const resetUrl = `${resetBaseUrl()}/reset-password?token=${resetToken}`;

    const html = `
        <!DOCTYPE html>
        <html>
        <head>
            <style>
                body {
                    font-family: Arial, sans-serif;
                    line-height: 1.6;
                    color: #333;
                }
                .container {
                    max-width: 600px;
                    margin: 0 auto;
                    padding: 20px;
                    background-color: #f4f4f4;
                }
                .email-content {
                    background-color: white;
                    padding: 30px;
                    border-radius: 10px;
                    box-shadow: 0 2px 4px rgba(0,0,0,0.1);
                }
                .header {
                    text-align: center;
                    color: #1E3A8A;
                    margin-bottom: 30px;
                }
                .button {
                    display: inline-block;
                    padding: 12px 30px;
                    background-color: #3B82F6;
                    color: #ffffff !important;
                    text-decoration: none;
                    border-radius: 5px;
                    margin: 20px 0;
                    font-weight: bold;
                    mso-padding-alt: 0;
                }
                .footer {
                    text-align: center;
                    color: #666;
                    font-size: 12px;
                    margin-top: 30px;
                }
                .warning {
                    background-color: #FFF3CD;
                    border-left: 4px solid #FFA000;
                    padding: 15px;
                    margin: 20px 0;
                }
            </style>
        </head>
        <body>
            <div class="container">
                <div class="email-content">
                    <div class="header">
                        <h1>❄️ Déneige Auto</h1>
                        <h2>Réinitialisation de mot de passe</h2>
                    </div>

                    <p>Bonjour <strong>${user.firstName} ${user.lastName}</strong>,</p>

                    <p>Vous avez demandé la réinitialisation de votre mot de passe pour votre compte Déneige Auto.</p>

                    <p>Cliquez sur le bouton ci-dessous pour réinitialiser votre mot de passe :</p>

                    <table width="100%" cellspacing="0" cellpadding="0" style="margin: 25px 0;">
                        <tr>
                            <td align="center">
                                <a href="${resetUrl}" target="_blank" style="background-color: #1E3A8A; color: #ffffff; padding: 16px 40px; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 15px; display: inline-block;">
                                    Réinitialiser mon mot de passe
                                </a>
                            </td>
                        </tr>
                    </table>

                    <p><strong>Ou copiez ce lien</strong> dans votre navigateur :</p>
                    <div style="background-color: #F3F4F6; padding: 15px; border-radius: 8px; margin: 15px 0;">
                        <a href="${resetUrl}" style="word-break: break-all; color: #3B82F6; font-size: 14px;">${resetUrl}</a>
                    </div>

                    <div class="warning">
                        <p><strong>⚠️ Important :</strong></p>
                        <ul>
                            <li>Ce lien expire dans <strong>1 heure</strong></li>
                            <li>Si vous n'avez pas demandé cette réinitialisation, ignorez cet email</li>
                            <li>Votre mot de passe restera inchangé</li>
                        </ul>
                    </div>

                    <div class="footer">
                        <p>Cet email a été envoyé par Déneige Auto</p>
                        <p>Si vous avez des questions, contactez-nous à support@deneige-auto.ca</p>
                    </div>
                </div>
            </div>
        </body>
        </html>
    `;

    await sendEmail({
        email: user.email,
        subject: '🔐 Réinitialisation de votre mot de passe - Déneige Auto',
        html,
    });
    console.log('[OK] Email de réinitialisation traité');
};

const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Courriel simple qui double une notification importante (litige, message
 * de l'equipe). Le texte est echappe ; les sauts de ligne sont gardes.
 * @param {{email: string, firstName?: string}} user
 * @param {{subject: string, heading: string, body: string, footnote?: string}} content
 */
const sendNotificationEmail = async (user, { subject, heading, body, footnote }) => {
    const paragraphs = String(body || '')
        .split(/\n{2,}/)
        .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
        .join('');
    const html = `<!DOCTYPE html>
<html><body style="font-family: Arial, sans-serif; line-height: 1.6; color: #1F2937; background: #F4F6F8; padding: 20px;">
  <div style="max-width: 600px; margin: 0 auto; background: #ffffff; padding: 28px; border-radius: 10px;">
    <p style="color: #1E3A8A; font-weight: bold; margin: 0 0 4px;">Déneige Auto</p>
    <h2 style="color: #0F1B2D; margin: 0 0 20px;">${escapeHtml(heading)}</h2>
    <p>Bonjour ${escapeHtml(user.firstName || '')},</p>
    ${paragraphs}
    <p style="margin-top: 24px;">Ouvrez l'application Déneige Auto pour voir le détail et répondre.</p>
    ${footnote ? `<p style="color: #6B7280; font-size: 12px; margin-top: 24px;">${escapeHtml(footnote)}</p>` : ''}
  </div>
</body></html>`;
    return sendEmail({ email: user.email, subject, html });
};

module.exports = {
    sendEmail,
    sendPasswordResetEmail,
    sendNotificationEmail,
    escapeHtml,
};
