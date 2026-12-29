const request = require('supertest');
const express = require('express');
const User = require('../models/User');
const { createTestUser, generateAuthToken } = require('./helpers');

jest.mock('stripe');
jest.mock('../config/email', () => ({
  ...jest.requireActual('../config/email'),
  sendPasswordResetEmail: jest.fn(),
}));
const email = require('../config/email');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', require('../routes/auth'));
  return app;
};

let seq = 0;
const address = () => `reset${++seq}@reset-rules.example.com`;

describe('Mot de passe oublié', () => {
  let app;
  let user;
  let sentToken;
  let saved;

  beforeAll(() => {
    app = createApp();
    saved = { APP_URL: process.env.APP_URL, FRONTEND_URL: process.env.FRONTEND_URL };
  });

  beforeEach(async () => {
    user = await createTestUser({ email: address() });
    sentToken = null;
    email.sendPasswordResetEmail.mockImplementation(async (_user, token) => {
      sentToken = token;
    });
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const ask = (to) => request(app).post('/api/auth/forgot-password').send({ email: to });
  const reset = (token, password) => request(app).put(`/api/auth/reset-password/${token}`).send({ password });

  it('envoie un lien valable 1 heure, et un mot de passe conforme le remplace', async () => {
    const res = await ask(`  ${user.email.toUpperCase()} `);
    expect(res.status).toBe(200);
    expect(sentToken).toMatch(/^[0-9a-f]{64}$/);

    const saved = await User.findById(user._id);
    const minutes = (saved.resetPasswordExpire - Date.now()) / 60000;
    expect(minutes).toBeGreaterThan(55);

    const done = await reset(sentToken, 'Nouveau123');
    expect(done.status).toBe(200);
    const after = await User.findById(user._id).select('+password');
    expect(await after.comparePassword('Nouveau123')).toBe(true);

    // Le lien ne sert qu'une fois
    const again = await reset(sentToken, 'Encore456');
    expect(again.status).toBe(400);
    expect(again.body.code).toBe('RESET_LINK_INVALID');
  });

  it('exige les mêmes règles qu’à l’inscription', async () => {
    await ask(user.email);
    const weak = await reset(sentToken, 'abcdef');
    expect(weak.status).toBe(400);
    expect(weak.body.errors[0].message).toMatch(/majuscule/);
  });

  it('ferme les sessions ouvertes avant le changement', async () => {
    const oldToken = generateAuthToken(user);
    await User.findByIdAndUpdate(user._id, { refreshToken: 'hash', refreshTokenExpire: new Date(Date.now() + 86400000) });
    // Le jeton existant a ete emis avant (heure arrondie a la seconde)
    await new Promise((r) => setTimeout(r, 1100));

    await ask(user.email);
    const done = await reset(sentToken, 'Nouveau123');
    expect(done.status).toBe(200);

    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${oldToken}`);
    expect(me.status).toBe(401);
    expect(me.body.code).toBe('PASSWORD_CHANGED');

    const fresh = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${done.body.token}`);
    expect(fresh.status).toBe(200);
    expect((await User.findById(user._id)).refreshToken).toBeUndefined();
  });

  it('ne révèle pas si un compte existe', async () => {
    const res = await ask('personne@reset-rules.example.com');
    expect(res.status).toBe(200);
    expect(email.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it('refuse d’envoyer un lien sans adresse de serveur configurée', async () => {
    email.sendPasswordResetEmail.mockImplementation(jest.requireActual('../config/email').sendPasswordResetEmail);
    delete process.env.APP_URL;
    delete process.env.FRONTEND_URL;

    const res = await ask(user.email);
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('EMAIL_NOT_SENT');
    const saved = await User.findById(user._id);
    expect(saved.resetPasswordToken).toBeUndefined();
  });
});
