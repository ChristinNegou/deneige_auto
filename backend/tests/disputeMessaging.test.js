const request = require('supertest');
const express = require('express');
const Notification = require('../models/Notification');
const Dispute = require('../models/Dispute');
const realtime = require('../services/realtime');
const {
  createTestUser,
  createTestWorker,
  createTestAdmin,
  createTestVehicle,
  createTestReservation,
  generateAuthToken,
} = require('./helpers');

jest.mock('stripe');
jest.mock('../config/email', () => ({
  sendEmail: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
  sendNotificationEmail: jest.fn(),
  escapeHtml: (v) => String(v),
}));
const { sendNotificationEmail } = require('../config/email');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/disputes', require('../routes/disputes'));
  return app;
};

describe('Litiges : notifications, échanges avec l’équipe, regroupement', () => {
  let app;
  let client;
  let worker;
  let admin;
  let vehicle;
  let emitted;
  const savedKey = process.env.RESEND_API_KEY;

  beforeAll(() => {
    app = createApp();
  });

  afterAll(() => {
    if (savedKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = savedKey;
    realtime.setIO(null);
  });

  beforeEach(async () => {
    process.env.RESEND_API_KEY = 're_test';
    sendNotificationEmail.mockResolvedValue({ id: 'email' });
    emitted = [];
    realtime.setIO({ to: (room) => ({ emit: (event, payload) => emitted.push({ room, event, payload }) }) });

    client = await createTestUser();
    worker = await createTestWorker();
    admin = await createTestAdmin();
    vehicle = await createTestVehicle(client._id);
  });

  const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });

  const completedJob = (extra = {}) => createTestReservation(client._id, vehicle._id, {
    status: 'completed',
    workerId: worker._id,
    completedAt: new Date(Date.now() - 30 * 60 * 1000),
    paymentStatus: 'paid',
    ...extra,
  });

  const openDispute = async (reservation, type = 'quality_issue') => {
    const res = await request(app).post('/api/disputes').set(auth(client)).send({
      reservationId: reservation._id.toString(),
      type,
      description: 'Le pare-brise est resté couvert de glace après le passage.',
    });
    expect(res.status).toBe(201);
    return res.body.dispute;
  };

  it('prévient le déneigeur visé : notification, temps réel et courriel', async () => {
    const reservation = await completedJob();
    await openDispute(reservation);

    const notes = await Notification.find({ userId: worker._id });
    expect(notes.some((n) => /litige/i.test(n.title))).toBe(true);
    expect(emitted.some((e) => e.room === `user:${worker._id}` && e.event === 'notification:new')).toBe(true);
    expect(sendNotificationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ email: worker.email }),
      expect.objectContaining({ subject: expect.stringContaining('litige') }),
    );
  });

  it('envoie le message de l’équipe seulement à la partie choisie', async () => {
    const reservation = await completedJob();
    const dispute = await openDispute(reservation);

    const sent = await request(app)
      .post(`/api/disputes/${dispute._id}/admin-message`)
      .set(auth(admin))
      .send({ to: 'respondent', text: 'Pouvez-vous envoyer une photo du pare-brise ?' });
    expect(sent.status).toBe(201);

    const workerView = await request(app).get(`/api/disputes/${dispute._id}`).set(auth(worker));
    expect(workerView.body.dispute.messages).toHaveLength(1);
    expect(workerView.body.dispute.messages[0].text).toMatch(/photo du pare-brise/);

    const clientView = await request(app).get(`/api/disputes/${dispute._id}`).set(auth(client));
    expect(clientView.body.dispute.messages).toHaveLength(0);

    expect(await Notification.countDocuments({ userId: worker._id, message: /photo du pare-brise/ })).toBe(1);
    expect(await Notification.countDocuments({ userId: client._id, message: /photo du pare-brise/ })).toBe(0);
  });

  it('écrit aux deux parties et refuse un destinataire ou un texte invalide', async () => {
    const reservation = await completedJob();
    const dispute = await openDispute(reservation);

    const both = await request(app)
      .post(`/api/disputes/${dispute._id}/admin-message`)
      .set(auth(admin))
      .send({ to: 'both', text: 'Nous examinons le dossier.' });
    expect(both.status).toBe(201);
    const saved = await Dispute.findById(dispute._id);
    expect(saved.messages.map((m) => m.audience).sort()).toEqual(['claimant', 'respondent']);

    const badTo = await request(app)
      .post(`/api/disputes/${dispute._id}/admin-message`)
      .set(auth(admin))
      .send({ to: 'everyone', text: 'x' });
    expect(badTo.status).toBe(400);

    const empty = await request(app)
      .post(`/api/disputes/${dispute._id}/admin-message`)
      .set(auth(admin))
      .send({ to: 'claimant', text: '   ' });
    expect(empty.status).toBe(400);

    const notAdmin = await request(app)
      .post(`/api/disputes/${dispute._id}/admin-message`)
      .set(auth(client))
      .send({ to: 'respondent', text: 'Je me fais justice' });
    expect(notAdmin.status).toBe(403);
  });

  it('laisse une partie répondre dans son fil et prévient les admins', async () => {
    const reservation = await completedJob();
    const dispute = await openDispute(reservation);

    const reply = await request(app)
      .post(`/api/disputes/${dispute._id}/messages`)
      .set(auth(worker))
      .send({ text: 'J’ai gratté le pare-brise, voici ma version.' });
    expect(reply.status).toBe(201);
    expect(reply.body.messages).toHaveLength(1);
    expect(reply.body.messages[0].audience).toBe('respondent');

    expect(await Notification.countDocuments({ userId: admin._id, message: /ma version/ })).toBe(1);

    // Le client ne voit pas le fil du deneigeur
    const clientView = await request(app).get(`/api/disputes/${dispute._id}`).set(auth(client));
    expect(clientView.body.dispute.messages).toHaveLength(0);

    // Un tiers ne peut pas ecrire
    const stranger = await createTestUser({ email: 'autre@example.com', phoneNumber: '+15145559999' });
    const refused = await request(app)
      .post(`/api/disputes/${dispute._id}/messages`)
      .set(auth(stranger))
      .send({ text: 'Bonjour' });
    expect(refused.status).toBe(403);
  });

  it('ferme les échanges des parties quand le litige est terminé', async () => {
    const reservation = await completedJob();
    const dispute = await openDispute(reservation);
    await Dispute.findByIdAndUpdate(dispute._id, { status: 'closed' });

    const res = await request(app)
      .post(`/api/disputes/${dispute._id}/messages`)
      .set(auth(client))
      .send({ text: 'Encore une question' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DISPUTE_CLOSED');
  });

  it('regroupe les litiges d’une même réservation sur une seule ligne', async () => {
    const first = await completedJob();
    await openDispute(first, 'quality_issue');
    await openDispute(first, 'damage');

    const second = await completedJob({ departureTime: new Date(Date.now() + 48 * 3600 * 1000) });
    await openDispute(second, 'late_arrival');

    const res = await request(app).get('/api/disputes/admin/by-reservation').set(auth(admin));
    expect(res.status).toBe(200);
    expect(res.body.pagination.total).toBe(2);
    const group = res.body.groups.find((g) => String(g.reservation._id) === String(first._id));
    expect(group.count).toBe(2);
    expect(group.openCount).toBe(2);
    expect(group.disputes.map((d) => d.type).sort()).toEqual(['damage', 'quality_issue']);
    // Dommages = priorite haute : ce dossier passe en premier
    expect(group.priority).toBe('high');
    expect(String(res.body.groups[0].reservation._id)).toBe(String(first._id));

    // Un filtre garde le dossier entier des qu'un litige correspond
    const filtered = await request(app)
      .get('/api/disputes/admin/by-reservation')
      .query({ type: 'damage' })
      .set(auth(admin));
    expect(filtered.body.groups).toHaveLength(1);
    expect(filtered.body.groups[0].count).toBe(2);

    const dossier = await request(app)
      .get(`/api/disputes/admin/reservation/${first._id}`)
      .set(auth(admin));
    expect(dossier.status).toBe(200);
    expect(dossier.body.disputes).toHaveLength(2);
  });
});
