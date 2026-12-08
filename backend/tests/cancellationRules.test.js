const request = require('supertest');
const express = require('express');
const Reservation = require('../models/Reservation');
const User = require('../models/User');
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
const { cancelExpiredJob } = require('../services/expiredJobsService');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/reservations', require('../routes/reservations'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@cancel.example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });
const settle = () => new Promise((r) => setTimeout(r, 200));

describe('Annulations', () => {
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
    stripe.refunds.create.mockResolvedValue({ id: 're_cancel', status: 'succeeded' });
    stripe.transfers.create.mockReset();
    stripe.transfers.create.mockImplementation(async (params) => ({ id: `tr_${params.metadata.kind}_${++seq}` }));
    client = await createTestUser({ email: email('client') });
    worker = await createTestWorker({ email: email('worker') });
    admin = await createTestAdmin({ email: email('admin') });
    vehicle = await createTestVehicle(client._id);
  });

  const paidJob = (overrides = {}) => createTestReservation(client._id, vehicle._id, {
    status: 'enRoute',
    workerId: worker._id,
    paymentStatus: 'paid',
    paymentIntentId: `pi_cancel_${++seq}`,
    totalPrice: 40,
    ...overrides,
  });
  const cancel = (job) => request(app)
    .patch(`/api/reservations/${job._id}/cancel-by-client`)
    .set(auth(client))
    .send({ reason: 'Plus besoin' });

  describe('par le client, déneigeur en retard', () => {
    it('rembourse en entier et compte 3 points quand l’heure limite est passée', async () => {
      const job = await paidJob({
        departureTime: new Date(Date.now() + 5 * 60 * 1000),
        deadlineTime: new Date(Date.now() - 25 * 60 * 1000),
      });

      const res = await cancel(job);
      expect(res.status).toBe(200);
      expect(res.body.billing).toMatchObject({ cancellationFeePercent: 0, refundAmount: 40 });
      expect(stripe.refunds.create.mock.calls[0][0].amount).toBe(4000);
      // Pas de compensation : il n'est pas venu a temps
      expect(stripe.transfers.create).not.toHaveBeenCalled();

      const saved = await Reservation.findById(job._id);
      expect(saved.paymentStatus).toBe('refunded');
      const wp = (await User.findById(worker._id)).workerProfile;
      expect(wp.cancellationHistory.map((h) => h.points)).toEqual([3]);
      expect(await Notification.countDocuments({ userId: worker._id, message: /avant l’heure limite/ })).toBe(1);
    });

    it('garde les frais de 50 % tant que l’heure limite n’est pas passée', async () => {
      const job = await paidJob();
      const res = await cancel(job);
      expect(res.body.billing).toMatchObject({ cancellationFeePercent: 50, refundAmount: 20 });
      expect((await User.findById(worker._id)).workerProfile.cancellationHistory).toHaveLength(0);
    });

    it('ne change rien pour un travail commencé', async () => {
      const job = await paidJob({ status: 'inProgress', deadlineTime: new Date(Date.now() - 25 * 60 * 1000) });
      const res = await cancel(job);
      expect(res.body.billing).toMatchObject({ cancellationFeePercent: 100, refundAmount: 0 });
    });
  });

  describe('remboursement refusé par Stripe', () => {
    it('alerte les admins quand le client annule', async () => {
      stripe.refunds.create.mockRejectedValue(new Error('card_declined'));
      const job = await paidJob({ status: 'assigned' });
      await cancel(job);
      expect((await Reservation.findById(job._id)).paymentStatus).toBe('pending_refund');
      expect(await Notification.countDocuments({ userId: admin._id, title: 'Remboursement à refaire' })).toBe(1);
    });

    it('à l’expiration : le client n’est pas assuré d’un crédit et les admins sont alertés', async () => {
      stripe.refunds.create.mockRejectedValue(new Error('card_declined'));
      const job = await paidJob({ status: 'pending', workerId: null, deadlineTime: new Date(Date.now() - 60 * 1000) });
      const loaded = await Reservation.findById(job._id).populate('userId').populate('vehicle');

      const result = await cancelExpiredJob(loaded);
      expect(result.action).toBe('cancelled');
      await settle();

      const toClient = await Notification.findOne({ userId: client._id, type: 'reservationUpdate' });
      expect(toClient.message).toMatch(/en cours de traitement/);
      expect(toClient.message).not.toMatch(/remboursés en entier/);
      expect(await Notification.countDocuments({ userId: admin._id, title: 'Remboursement à refaire' })).toBe(1);
    });

    it('à l’expiration sans paiement : aucun remboursement annoncé', async () => {
      const job = await paidJob({
        status: 'pending', workerId: null, paymentStatus: 'pending', paymentIntentId: null,
        deadlineTime: new Date(Date.now() - 60 * 1000),
      });
      const loaded = await Reservation.findById(job._id).populate('userId').populate('vehicle');
      await cancelExpiredJob(loaded);
      await settle();

      const toClient = await Notification.findOne({ userId: client._id, type: 'reservationUpdate' });
      expect(toClient.message).toMatch(/Aucun montant/);
      expect(stripe.refunds.create).not.toHaveBeenCalled();
    });
  });

  describe('routes de règles', () => {
    it('donne les raisons d’annulation du déneigeur et la politique client', async () => {
      const reasons = await request(app).get('/api/reservations/worker/cancellation-reasons').set(auth(worker));
      expect(reasons.status).toBe(200);
      expect(reasons.body.success).toBe(true);

      const policy = await request(app).get('/api/reservations/client/cancellation-policy').set(auth(client));
      expect(policy.status).toBe(200);
      expect(policy.body.policy.enRoute.feePercent).toBe(50);
    });
  });
});
