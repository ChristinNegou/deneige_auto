const request = require('supertest');
const express = require('express');
const SupportRequest = require('../models/SupportRequest');
const Notification = require('../models/Notification');
const { createTestUser, createTestAdmin, generateAuthToken } = require('./helpers');

jest.mock('stripe');
jest.mock('../config/email', () => ({ sendEmail: jest.fn().mockResolvedValue(true) }));

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/support', require('../routes/support'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@support-rules.example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });

describe('Support', () => {
  let app;
  let user;
  let admin;

  beforeAll(() => {
    app = createApp();
  });

  beforeEach(async () => {
    user = await createTestUser({ email: email('user') });
    admin = await createTestAdmin({ email: email('admin') });
  });

  const submit = (body) => request(app).post('/api/support/request').set(auth(user)).send(body);

  it('refuse une demande invalide avec un message clair', async () => {
    const badSubject = await submit({ subject: 'urgent', message: 'Mon paiement ne passe pas.' });
    expect(badSubject.status).toBe(400);
    expect(badSubject.body.message).toBe('Sujet invalide');

    const tooShort = await submit({ subject: 'bug', message: 'Bug   ' });
    expect(tooShort.status).toBe(400);
    expect(tooShort.body.message).toContain('entre 10 et 2000');

    expect(await SupportRequest.countDocuments({ userId: user._id })).toBe(0);
  });

  it('montre à l’utilisateur la réponse complète, et la notification mène à ses demandes', async () => {
    const created = await submit({ subject: 'question', message: 'Comment changer mon véhicule par défaut ?' });
    expect(created.status).toBe(201);

    const long = 'Bonjour, voici la marche à suivre. '.repeat(30);
    const replied = await request(app)
      .post(`/api/support/requests/${created.body.data.id}/respond`)
      .set(auth(admin))
      .send({ message: long, sendEmail: false, sendNotification: true });
    expect(replied.status).toBe(200);

    const mine = await request(app).get('/api/support/my-requests').set(auth(user));
    expect(mine.body.data[0].responses[0].message).toBe(long.trim());
    expect(mine.body.data[0].status).toBe('in_progress');

    const notice = await Notification.findOne({ userId: user._id, title: 'Réponse du support' });
    expect(notice.message).toContain('Mes demandes');
    expect(notice.message.length).toBeLessThanOrEqual(500);
    expect(String(notice.metadata.supportRequestId)).toBe(String(created.body.data.id));
  });

  it('n’accepte que les statuts prévus et efface la date de résolution quand on rouvre', async () => {
    const req = await SupportRequest.create({
      userId: user._id, userEmail: user.email, userName: 'Test User', subject: 'bug', message: 'L’app plante au démarrage.',
    });
    const put = (status) => request(app).put(`/api/support/requests/${req._id}`).set(auth(admin)).send({ status });

    expect((await put('archived')).status).toBe(400);

    await put('resolved');
    expect((await SupportRequest.findById(req._id)).resolvedAt).toBeTruthy();

    await put('in_progress');
    const reopened = await SupportRequest.findById(req._id);
    expect(reopened.status).toBe('in_progress');
    expect(reopened.resolvedAt).toBeNull();
  });
});
