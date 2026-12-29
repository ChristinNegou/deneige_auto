const request = require('supertest');
const express = require('express');
const Reservation = require('../models/Reservation');
const User = require('../models/User');
const Dispute = require('../models/Dispute');
const Notification = require('../models/Notification');
const {
  createTestUser,
  createTestWorker,
  createTestAdmin,
  createTestVehicle,
  createTestReservation,
  generateAuthToken,
} = require('./helpers');

jest.mock('stripe');
const stripe = require('stripe')();
const { alertOverdueResponses } = require('../controllers/disputeController');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/reservations', require('../routes/reservations'));
  app.use('/api/disputes', require('../routes/disputes'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@dispute-safety.example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });
const minutesAgo = (m) => new Date(Date.now() - m * 60 * 1000);
const photo = (name) => `https://res.cloudinary.com/test/image/upload/v1/deneige-auto/disputes/${name}.jpg`;

describe('Litiges : véhicule introuvable, confidentialité, délais, photos', () => {
  let app;
  let client;
  let worker;
  let admin;
  let vehicle;

  beforeAll(() => {
    app = createApp();
  });

  beforeEach(async () => {
    stripe.refunds.create.mockReset();
    stripe.refunds.create.mockResolvedValue({ id: 're_dispute', status: 'succeeded' });
    stripe.transfers.create.mockReset();
    stripe.transfers.create.mockImplementation(async () => ({ id: `tr_${++seq}` }));
    stripe.transfers.createReversal.mockReset();
    stripe.transfers.createReversal.mockResolvedValue({ id: 'trr_1' });
    client = await createTestUser({ email: email('client') });
    worker = await createTestWorker({ email: email('worker') });
    admin = await createTestAdmin({ email: email('admin') });
    vehicle = await createTestVehicle(client._id);
  });

  const job = (overrides = {}) => createTestReservation(client._id, vehicle._id, {
    status: 'enRoute',
    workerId: worker._id,
    workerEnRouteAt: minutesAgo(20),
    paymentStatus: 'paid',
    paymentIntentId: `pi_ds_${++seq}`,
    totalPrice: 40,
    ...overrides,
  });
  const notFound = (reservation) => request(app)
    .patch(`/api/reservations/${reservation._id}/cancel-by-worker`)
    .set(auth(worker))
    .send({ reasonCode: 'vehicle_not_found', reason: 'Véhicule introuvable', description: 'Aucun véhicule à cette adresse' });

  describe('véhicule introuvable', () => {
    it('annule sans points, facture 50 % au client, paie la compensation et ouvre un litige', async () => {
      const reservation = await job();

      const res = await notFound(reservation);
      expect(res.status).toBe(200);
      expect(res.body.consequence).toBeNull();

      // Client : moitie remboursee
      expect(stripe.refunds.create.mock.calls[0][0].amount).toBe(2000);
      const saved = await Reservation.findById(reservation._id);
      expect(saved.status).toBe('cancelled');
      expect(String(saved.workerId)).toBe(String(worker._id));
      expect(saved.cancellationFee).toMatchObject({ amount: 20, percentage: 50, charged: true });
      expect(saved.paymentStatus).toBe('partially_refunded');

      // Deneigeur : compensation versee, aucun point
      expect(stripe.transfers.create).toHaveBeenCalledTimes(1);
      expect(saved.payout.status).toBe('paid');
      const after = await User.findById(worker._id);
      expect(after.workerProfile.cancellationHistory || []).toHaveLength(0);

      // Litige ouvert d'office, le client peut repondre
      const dispute = await Dispute.findOne({ reservation: reservation._id });
      expect(dispute).toMatchObject({ type: 'vehicle_not_found', status: 'pending_response' });
      expect(String(dispute.claimant.user)).toBe(String(worker._id));
      expect(dispute.respondent.role).toBe('client');
      const notice = await Notification.findOne({ userId: client._id, reservationId: reservation._id });
      expect(notice.message).toContain('contestez');
    });

    it('refuse avant 15 minutes en route, et avant d’être en route', async () => {
      const early = await job({ workerEnRouteAt: minutesAgo(5) });
      const tooEarly = await notFound(early);
      expect(tooEarly.status).toBe(400);
      expect(tooEarly.body.code).toBe('TOO_EARLY');

      const assigned = await job({ status: 'assigned', workerEnRouteAt: null });
      const notEnRoute = await notFound(assigned);
      expect(notEnRoute.status).toBe(400);
      expect(notEnRoute.body.code).toBe('NOT_EN_ROUTE');

      expect(stripe.refunds.create).not.toHaveBeenCalled();
      expect(await Dispute.countDocuments({ reservation: { $in: [early._id, assigned._id] } })).toBe(0);
    });

    it('le client qui a raison récupère les frais, la compensation est reprise', async () => {
      const reservation = await job();
      await notFound(reservation);
      const dispute = await Dispute.findOne({ reservation: reservation._id });

      const res = await request(app)
        .post(`/api/disputes/${dispute._id}/resolve`)
        .set(auth(admin))
        .send({ decision: 'favor_respondent', refundAmount: 20, notes: 'Véhicule visible sur les photos du client' });
      expect(res.status).toBe(200);

      expect(stripe.refunds.create.mock.calls[1][0].amount).toBe(2000);
      expect(stripe.transfers.createReversal).toHaveBeenCalledTimes(1);
      const saved = await Reservation.findById(reservation._id);
      expect(saved.paymentStatus).toBe('refunded');
      expect(saved.payout.reversedAmount).toBeGreaterThan(0);
    });
  });

  describe('confidentialité', () => {
    it('ne montre ni coordonnées ni part du déneigeur aux parties', async () => {
      const reservation = await job({ status: 'completed', completedAt: new Date() });
      const created = await request(app)
        .post('/api/disputes')
        .set(auth(client))
        .send({ reservationId: reservation._id.toString(), type: 'incomplete_work', description: 'Le toit est resté enneigé.' });
      const id = created.body.dispute._id;

      const forClient = await request(app).get(`/api/disputes/${id}`).set(auth(client));
      expect(forClient.status).toBe(200);
      const c = forClient.body.dispute;
      expect(c.respondent.user.email).toBeUndefined();
      expect(c.respondent.user.phoneNumber).toBeUndefined();
      expect(c.respondent.user.firstName).toBeDefined();
      expect(c.reservation.payout).toBeUndefined();
      expect(c.reservation.paymentIntentId).toBeUndefined();
      expect(c.reservation.totalPrice).toBe(40);

      const forWorker = await request(app).get(`/api/disputes/${id}`).set(auth(worker));
      const w = forWorker.body.dispute;
      expect(w.claimant.user.email).toBeUndefined();
      expect(w.reservation.totalPrice).toBeUndefined();
      expect(w.reservation.paymentStatus).toBeUndefined();

      const forAdmin = await request(app).get(`/api/disputes/${id}`).set(auth(admin));
      expect(forAdmin.body.dispute.claimant.user.email).toBe(client.email);
    });
  });

  describe('délai de réponse', () => {
    const openDispute = async () => {
      const reservation = await job({ status: 'completed', completedAt: new Date() });
      const created = await request(app)
        .post('/api/disputes')
        .set(auth(client))
        .send({ reservationId: reservation._id.toString(), type: 'quality_issue', description: 'Vitres encore givrées.' });
      return Dispute.findById(created.body.dispute._id);
    };

    it('refuse une réponse après le délai', async () => {
      const dispute = await openDispute();
      dispute.deadlines.responseDeadline = minutesAgo(1);
      await dispute.save();

      const res = await request(app)
        .post(`/api/disputes/${dispute._id}/respond`)
        .set(auth(worker))
        .send({ text: 'Les vitres étaient dégagées à mon départ, photos à l’appui.' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('RESPONSE_DEADLINE_PASSED');
    });

    it('prévient les admins une seule fois quand le délai passe sans réponse', async () => {
      const dispute = await openDispute();
      dispute.deadlines.responseDeadline = minutesAgo(1);
      await dispute.save();

      await alertOverdueResponses();
      await alertOverdueResponses();

      const alerts = await Notification.find({ userId: admin._id, title: 'Litige à trancher : pas de réponse' });
      expect(alerts).toHaveLength(1);
      const saved = await Dispute.findById(dispute._id);
      expect(saved.status).toBe('under_review');
      expect(saved.responseOverdueAlertedAt).toBeTruthy();
    });
  });

  describe('photos de preuve', () => {
    it('n’accepte que les photos envoyées par l’app', async () => {
      const reservation = await job({ status: 'completed', completedAt: new Date() });
      const body = (photos) => ({
        reservationId: reservation._id.toString(), type: 'damage', description: 'Rayure sur la portière avant.', photos,
      });

      const outside = await request(app).post('/api/disputes').set(auth(client)).send(body(['https://example.com/x.jpg']));
      expect(outside.status).toBe(400);

      const ours = await request(app).post('/api/disputes').set(auth(client)).send(body([photo('rayure')]));
      expect(ours.status).toBe(201);

      const evidence = await request(app)
        .post(`/api/disputes/${ours.body.dispute._id}/evidence`)
        .set(auth(worker))
        .send({ photos: ['http://evil.test/a.jpg'] });
      expect(evidence.status).toBe(400);
    });
  });
});
