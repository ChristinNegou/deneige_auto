/**
 * Verification avant la mise en production (lecture seule, ne modifie rien).
 *
 * Controle avec les variables d'environnement de PRODUCTION :
 *   - variables critiques (cles Stripe live et de meme mode, secrets des
 *     webhooks, JWT, Firebase, Cloudinary, courriel) ;
 *   - compte Stripe : paiements et virements actives, nom affiche ;
 *   - webhooks Stripe : endpoints vers /api/webhooks/stripe avec les
 *     evenements que le serveur traite ;
 *   - MongoDB : connexion et presence d'un compte admin.
 *
 * Usage, avec les variables de Railway :
 *   railway run node scripts/preflight-production.js
 * ou avec un fichier :
 *   node scripts/preflight-production.js --env=.env.production
 *
 * Code de sortie 1 si un point bloquant est trouve.
 */

const path = require('path');

/** Chemin des webhooks Stripe sur le serveur (voir server.js). */
const WEBHOOK_PATH = '/api/webhooks/stripe';

/** Evenements du compte plateforme traites par routes/webhooks.js. */
const PLATFORM_EVENTS = [
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'charge.refunded',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
  'transfer.created',
];

/** Evenements des comptes Connect des deneigeurs. */
const CONNECT_EVENTS = ['account.updated', 'account.external_account.created'];

function keyMode(key) {
  if (!key) return null;
  if (/^(sk|pk|rk)_live_/.test(key)) return 'live';
  if (/^(sk|pk|rk)_test_/.test(key)) return 'test';
  return null;
}

/**
 * Verifie les variables d'environnement.
 * @returns {{errors: string[], warnings: string[], ok: string[]}}
 */
function checkEnv(env) {
  const errors = [];
  const warnings = [];
  const ok = [];

  if (env.NODE_ENV !== 'production') {
    errors.push(`NODE_ENV vaut "${env.NODE_ENV || ''}" au lieu de "production"`);
  } else {
    ok.push('NODE_ENV=production');
  }

  const secretMode = keyMode(env.STRIPE_SECRET_KEY);
  const publicMode = keyMode(env.STRIPE_PUBLISHABLE_KEY);
  if (secretMode !== 'live') {
    errors.push('STRIPE_SECRET_KEY doit etre une cle sk_live_ (les paiements de test ne sont pas reels)');
  }
  if (publicMode !== 'live') {
    errors.push('STRIPE_PUBLISHABLE_KEY doit etre une cle pk_live_');
  }
  if (secretMode && publicMode && secretMode !== publicMode) {
    errors.push('Les cles Stripe secrete et publique ne sont pas du meme mode (live/test)');
  }
  if (secretMode === 'live' && publicMode === 'live') ok.push('Cles Stripe live');

  for (const key of ['STRIPE_WEBHOOK_SECRET', 'STRIPE_WEBHOOK_SECRET_CONNECT']) {
    if (!env[key]) {
      errors.push(`${key} manquant : sans lui, les evenements Stripe sont refuses`);
    } else if (!env[key].startsWith('whsec_')) {
      errors.push(`${key} doit commencer par whsec_`);
    } else {
      ok.push(key);
    }
  }

  const jwt = env.JWT_SECRET || '';
  if (jwt.length < 32 || /votre_|a_changer|secret/i.test(jwt)) {
    errors.push('JWT_SECRET trop court ou valeur d\'exemple : generez 64 caracteres aleatoires');
  } else {
    ok.push('JWT_SECRET');
  }

  if (!env.MONGODB_URI) {
    errors.push('MONGODB_URI manquant');
  } else if (/localhost|127\.0\.0\.1/.test(env.MONGODB_URI)) {
    errors.push('MONGODB_URI pointe vers une base locale');
  }

  if (!env.FIREBASE_SERVICE_ACCOUNT) {
    warnings.push('FIREBASE_SERVICE_ACCOUNT manquant : pas de notifications push');
  } else {
    ok.push('Firebase (notifications push)');
  }

  if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
    errors.push('Cloudinary incomplet : les photos avant/apres et les pieces d\'identite ne peuvent pas etre envoyees');
  } else {
    ok.push('Cloudinary (photos)');
  }

  if (!env.RESEND_API_KEY) {
    warnings.push('RESEND_API_KEY manquant : pas de courriels (mot de passe oublie, recus)');
  } else {
    ok.push('Courriel (Resend)');
  }

  if (env.APP_URL && !env.APP_URL.startsWith('https://')) {
    errors.push(`APP_URL doit etre en https (actuellement ${env.APP_URL})`);
  }

  return { errors, warnings, ok };
}

/**
 * Verifie les endpoints de webhook Stripe.
 * @param {Array<{url: string, status: string, enabled_events: string[]}>} endpoints
 */
function checkWebhooks(endpoints) {
  const errors = [];
  const ok = [];
  const ours = endpoints.filter(
    (e) => e.status === 'enabled' && e.url.replace(/\/+$/, '').endsWith(WEBHOOK_PATH),
  );

  if (ours.length === 0) {
    errors.push(`Aucun webhook Stripe actif vers ...${WEBHOOK_PATH}`);
    return { errors, ok };
  }

  const covered = new Set(ours.flatMap((e) => e.enabled_events));
  const has = (event) => covered.has('*') || covered.has(event);
  const missingPlatform = PLATFORM_EVENTS.filter((e) => !has(e));
  const missingConnect = CONNECT_EVENTS.filter((e) => !has(e));

  if (missingPlatform.length) {
    errors.push(`Webhook plateforme : evenements manquants ${missingPlatform.join(', ')}`);
  } else {
    ok.push('Webhook plateforme (paiements, remboursements, litiges)');
  }
  if (missingConnect.length) {
    errors.push(`Webhook Connect : evenements manquants ${missingConnect.join(', ')}`);
  } else {
    ok.push('Webhook Connect (comptes des deneigeurs)');
  }
  if (ours.length < 2) {
    errors.push(
      'Un seul webhook trouve : il en faut deux (un pour le compte, un pour "Comptes connectes"), '
      + 'chacun avec son secret',
    );
  }

  return { errors, ok };
}

async function checkStripe(env) {
  const errors = [];
  const warnings = [];
  const ok = [];
  // eslint-disable-next-line global-require
  const stripe = require('stripe')(env.STRIPE_SECRET_KEY);

  const account = await stripe.accounts.retrieve();
  if (!account.charges_enabled) errors.push('Compte Stripe : paiements pas encore actives');
  else ok.push('Compte Stripe : paiements actives');
  if (!account.payouts_enabled) errors.push('Compte Stripe : virements vers votre banque pas actives');
  else ok.push('Compte Stripe : virements actives');

  const name = account.settings?.dashboard?.display_name || account.business_profile?.name;
  const descriptor = account.settings?.payments?.statement_descriptor;
  warnings.push(
    `Nom du compte Stripe : "${name || '?'}", libelle sur les releves : "${descriptor || '?'}" `
    + '(verifiez que les clients reconnaitront Deneige Auto)',
  );

  const endpoints = await stripe.webhookEndpoints.list({ limit: 100 });
  const hooks = checkWebhooks(endpoints.data);
  errors.push(...hooks.errors);
  ok.push(...hooks.ok);

  return { errors, warnings, ok };
}

async function checkDatabase(env) {
  const errors = [];
  const ok = [];
  // eslint-disable-next-line global-require
  const mongoose = require('mongoose');
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  try {
    ok.push(`MongoDB joignable (${mongoose.connection.name})`);
    const admins = await mongoose.connection.db
      .collection('users')
      .countDocuments({ role: 'admin' });
    if (admins === 0) errors.push('Aucun compte admin : lancez node scripts/create-admin.js');
    else ok.push(`${admins} compte(s) admin`);
  } finally {
    await mongoose.disconnect();
  }
  return { errors, ok };
}

async function main() {
  const envArg = process.argv.find((a) => a.startsWith('--env='));
  // eslint-disable-next-line global-require
  require('dotenv').config(envArg ? { path: path.resolve(envArg.slice(6)) } : {});
  const env = process.env;

  const errors = [];
  const warnings = [];
  const ok = [];
  const merge = (r) => {
    errors.push(...(r.errors || []));
    warnings.push(...(r.warnings || []));
    ok.push(...(r.ok || []));
  };

  merge(checkEnv(env));
  if (env.STRIPE_SECRET_KEY) {
    try {
      merge(await checkStripe(env));
    } catch (e) {
      errors.push(`Stripe injoignable ou cle refusee : ${e.message}`);
    }
  }
  if (env.MONGODB_URI) {
    try {
      merge(await checkDatabase(env));
    } catch (e) {
      errors.push(`MongoDB injoignable : ${e.message}`);
    }
  }

  console.log('\nVerification avant la mise en production\n');
  ok.forEach((m) => console.log(`  OK  ${m}`));
  warnings.forEach((m) => console.log(`  !!  ${m}`));
  errors.forEach((m) => console.log(`  XX  ${m}`));
  console.log(
    errors.length
      ? `\n${errors.length} point(s) bloquant(s) a corriger.\n`
      : '\nAucun point bloquant.\n',
  );
  process.exitCode = errors.length ? 1 : 0;
}

if (require.main === module) {
  main();
}

module.exports = {
  checkEnv, checkWebhooks, PLATFORM_EVENTS, CONNECT_EVENTS,
};
