const {
  checkEnv, checkWebhooks, PLATFORM_EVENTS, CONNECT_EVENTS,
} = require('../scripts/preflight-production');

const goodEnv = {
  NODE_ENV: 'production',
  STRIPE_SECRET_KEY: 'sk_live_abc',
  STRIPE_PUBLISHABLE_KEY: 'pk_live_abc',
  STRIPE_WEBHOOK_SECRET: 'whsec_a',
  STRIPE_WEBHOOK_SECRET_CONNECT: 'whsec_b',
  JWT_SECRET: 'x7Kp2Qm9Lw4Zr8Tn6Vb3Hc1Jd5Fg0Ys7Ue2Ia9Ok4Pl',
  MONGODB_URI: 'mongodb+srv://u:p@cluster.mongodb.net/deneige',
  FIREBASE_SERVICE_ACCOUNT: '{}',
  CLOUDINARY_CLOUD_NAME: 'c',
  CLOUDINARY_API_KEY: 'k',
  CLOUDINARY_API_SECRET: 's',
  RESEND_API_KEY: 're_x',
  APP_URL: 'https://deneigeauto-production.up.railway.app',
};

describe('preflight production : variables', () => {
  it('accepte une configuration de production complete', () => {
    const { errors, warnings } = checkEnv(goodEnv);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('refuse les cles Stripe de test', () => {
    const { errors } = checkEnv({
      ...goodEnv,
      STRIPE_SECRET_KEY: 'sk_test_a',
      STRIPE_PUBLISHABLE_KEY: 'pk_test_a',
    });
    expect(errors.join(' ')).toMatch(/sk_live_/);
  });

  it('refuse des cles Stripe de modes differents', () => {
    const { errors } = checkEnv({ ...goodEnv, STRIPE_PUBLISHABLE_KEY: 'pk_test_a' });
    expect(errors.join(' ')).toMatch(/meme mode/);
  });

  it('exige les deux secrets de webhook, une base distante et NODE_ENV', () => {
    const { errors } = checkEnv({
      ...goodEnv,
      NODE_ENV: 'development',
      STRIPE_WEBHOOK_SECRET_CONNECT: '',
      MONGODB_URI: 'mongodb://localhost:27017/deneige_auto',
    });
    expect(errors.join(' ')).toMatch(/NODE_ENV/);
    expect(errors.join(' ')).toMatch(/STRIPE_WEBHOOK_SECRET_CONNECT/);
    expect(errors.join(' ')).toMatch(/base locale/);
  });
});

describe('preflight production : webhooks', () => {
  const url = 'https://deneigeauto-production.up.railway.app/api/webhooks/stripe';

  it('accepte un endpoint plateforme et un endpoint Connect', () => {
    const { errors } = checkWebhooks([
      { url, status: 'enabled', enabled_events: PLATFORM_EVENTS },
      { url, status: 'enabled', enabled_events: CONNECT_EVENTS },
    ]);
    expect(errors).toEqual([]);
  });

  it('signale les evenements manquants et un endpoint desactive', () => {
    const { errors } = checkWebhooks([
      { url, status: 'enabled', enabled_events: ['payment_intent.succeeded'] },
      { url, status: 'disabled', enabled_events: CONNECT_EVENTS },
    ]);
    const text = errors.join(' ');
    expect(text).toMatch(/charge\.refunded/);
    expect(text).toMatch(/account\.updated/);
  });

  it('signale l\'absence de webhook vers le serveur', () => {
    const { errors } = checkWebhooks([
      { url: 'https://autre.site/hook', status: 'enabled', enabled_events: ['*'] },
    ]);
    expect(errors[0]).toMatch(/Aucun webhook/);
  });
});
