const request = require('supertest');
const express = require('express');
const Reservation = require('../models/Reservation');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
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

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/workers', require('../routes/workers'));
  app.use('/api/reservations', require('../routes/reservations'));
  app.use('/api/admin', require('../routes/admin'));
  app.use('/api/payments', require('../routes/payments'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@biz.example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });

describe('Règles métier : cas limites', () => {
  let app;
  let client;
  let worker;
  let vehicle;

  beforeAll(() => {
    app = createApp();
  });

  beforeEach(async () => {
    stripe.transfers.create.mockImplementation(async (params) => ({ id: `tr_${params.metadata.kind}_${++seq}`, amount: params.amount }));
    stripe.refunds.create.mockResolvedValue({ id: 're_1', status: 'succeeded' });
    stripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_x', latest_charge: 'ch_client' });
    client = await createTestUser({ email: email('client') });
    worker = await createTestWorker({ email: email('worker') });
    vehicle = await createTestVehicle(client._id);
  });

  describe('compensation d’une annulation par le client', () => {
    it('reste en attente sans compte de paiement, puis l’admin verse la compensation (pas la part entière)', async () => {
      const noAccount = await createTestWorker({
        email: email('noacct'),
        workerProfile: { ...worker.workerProfile.toObject(), stripeConnectId: null },
      });
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'enRoute',
        workerId: noAccount._id,
        paymentStatus: 'paid',
        paymentIntentId: `pi_cancel_${++seq}`,
        totalPrice: 40,
      });

      const cancel = await request(app)
        .patch(`/api/reservations/${job._id}/cancel-by-client`)
        .set(auth(client))
        .send({ reason: 'Plus besoin' });
      expect(cancel.status).toBe(200);

      let saved = await Reservation.findById(job._id);
      expect(saved.status).toBe('cancelled');
      // 50 % de sa part (75 % de 40 $ = 30 $) : 15 $
      expect(saved.payout.workerAmount).toBe(15);
      expect(saved.payout.status).toBe('pending_account');
      expect(stripe.transfers.create).not.toHaveBeenCalled();

      await User.findByIdAndUpdate(noAccount._id, { 'workerProfile.stripeConnectId': 'acct_new' });
      const admin = await createTestAdmin({ email: email('admin') });
      const run = () => request(app)
        .post('/api/admin/finance/process-pending-payouts')
        .set(auth(admin))
        .send({ dryRun: false });

      const res = await run();
      expect(res.body.summary.succeeded).toBe(1);
      expect(stripe.transfers.create).toHaveBeenCalledTimes(1);
      const [params, options] = stripe.transfers.create.mock.calls[0];
      expect(params).toMatchObject({ amount: 1500, destination: 'acct_new' });
      expect(params.metadata.kind).toBe('cancellation_compensation');
      expect(options.idempotencyKey).toBe(`cancel_transfer_${job._id}`);

      saved = await Reservation.findById(job._id);
      expect(saved.payout.status).toBe('paid');
      expect((await User.findById(noAccount._id)).workerProfile.totalEarnings).toBe(15);

      // Un second passage ne verse rien de plus
      const again = await run();
      expect(again.body.summary.found).toBe(0);
      expect(stripe.transfers.create).toHaveBeenCalledTimes(1);
    });

    it('verse la compensation tout de suite quand le déneigeur a un compte', async () => {
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'enRoute',
        workerId: worker._id,
        paymentStatus: 'paid',
        paymentIntentId: `pi_cancel_${++seq}`,
        totalPrice: 40,
      });

      await request(app)
        .patch(`/api/reservations/${job._id}/cancel-by-client`)
        .set(auth(client))
        .send({});

      expect(stripe.transfers.create).toHaveBeenCalledTimes(1);
      expect(stripe.transfers.create.mock.calls[0][0].amount).toBe(1500);
      expect((await Reservation.findById(job._id)).payout.status).toBe('paid');
    });
  });

  describe('versements en attente vus par le déneigeur', () => {
    it('montre la compensation en attente, pas ce qui est déjà versé ou repris', async () => {
      const base = { workerId: worker._id, paymentIntentId: null, totalPrice: 40 };
      const compensation = await createTestReservation(client._id, vehicle._id, {
        ...base,
        status: 'cancelled',
        paymentStatus: 'partially_refunded',
        cancellationFee: { amount: 20, percentage: 50, charged: true },
        payout: { status: 'pending_account', workerAmount: 15 },
      });
      const jobDue = await createTestReservation(client._id, vehicle._id, {
        ...base,
        status: 'completed',
        paymentStatus: 'paid',
        payout: { status: 'pending_account' },
      });
      await createTestReservation(client._id, vehicle._id, {
        ...base, status: 'completed', paymentStatus: 'paid', payout: { status: 'paid', workerAmount: 30 },
      });
      await createTestReservation(client._id, vehicle._id, {
        ...base, status: 'completed', paymentStatus: 'paid', payout: { status: 'reversed', workerAmount: 30 },
      });
      // Annulee sans frais : rien n'est du
      await createTestReservation(client._id, vehicle._id, {
        ...base, status: 'cancelled', paymentStatus: 'refunded', payout: { status: 'pending' },
      });

      const res = await request(app).get('/api/payments/payouts/pending').set(auth(worker));
      expect(res.status).toBe(200);
      expect(res.body.count).toBe(2);
      const byId = Object.fromEntries(res.body.pendingPayouts.map((p) => [String(p.reservationId), p]));
      expect(byId[compensation._id]).toMatchObject({ type: 'cancellation_compensation', expectedAmount: 15 });
      expect(byId[jobDue._id]).toMatchObject({ type: 'job', expectedAmount: 30 });
    });
  });

  describe('fin du déneigement envoyée deux fois', () => {
    it('ne compte le travail et les gains qu’une seule fois', async () => {
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'inProgress',
        workerId: worker._id,
        paymentStatus: 'paid',
        paymentIntentId: `pi_job_${++seq}`,
        totalPrice: 40,
        photos: [{ url: 'https://example.com/after.jpg', type: 'after' }],
      });

      const send = () => request(app).patch(`/api/workers/jobs/${job._id}/complete`).set(auth(worker));
      const results = await Promise.all([send(), send()]);
      const statuses = results.map((r) => r.status).sort();
      expect(statuses[0]).toBe(200);
      expect([404, 409]).toContain(statuses[1]);

      const updated = await User.findById(worker._id);
      expect(updated.workerProfile.totalJobsCompleted).toBe(1);
      expect(updated.workerProfile.totalEarnings).toBe(30);
      expect(await Transaction.countDocuments({ reservationId: job._id, type: 'payout' })).toBe(1);
    });
  });

  describe('un paiement pour une seule réservation', () => {
    it('refuse en base une seconde réservation avec le même paiement', async () => {
      await createTestReservation(client._id, vehicle._id, { paymentIntentId: 'pi_unique_1', paymentStatus: 'paid' });
      await expect(createTestReservation(client._id, vehicle._id, { paymentIntentId: 'pi_unique_1', paymentStatus: 'paid' }))
        .rejects.toMatchObject({ code: 11000 });
    });

    it('accepte plusieurs réservations sans paiement', async () => {
      await createTestReservation(client._id, vehicle._id, { paymentIntentId: null });
      await createTestReservation(client._id, vehicle._id, { paymentIntentId: null });
      await createTestReservation(client._id, vehicle._id);
      expect(await Reservation.countDocuments({ userId: client._id })).toBe(3);
    });
  });

  describe('modification d’une réservation', () => {
    it('refuse un départ au-delà de 31 jours, comme à la création', async () => {
      const reservation = await createTestReservation(client._id, vehicle._id);
      const res = await request(app)
        .put(`/api/reservations/${reservation._id}`)
        .set(auth(client))
        .send({ departureTime: new Date(Date.now() + 40 * 24 * 60 * 60 * 1000).toISOString() });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('DEPARTURE_TOO_FAR');
    });

    it('n’enregistre pas une modification si un déneigeur vient d’accepter', async () => {
      const reservation = await createTestReservation(client._id, vehicle._id);
      const loaded = await Reservation.findById(reservation._id);
      // Un déneigeur accepte pendant que le client modifie
      await Reservation.updateOne({ _id: reservation._id }, { status: 'assigned', workerId: worker._id });

      loaded.departureTime = new Date(Date.now() + 6 * 60 * 60 * 1000);
      loaded.$where = { status: 'pending' };
      await expect(loaded.save()).rejects.toMatchObject({ name: 'DocumentNotFoundError' });

      const saved = await Reservation.findById(reservation._id);
      expect(saved.departureTime.getTime()).toBe(reservation.departureTime.getTime());
    });
  });
});
