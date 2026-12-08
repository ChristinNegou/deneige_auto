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
const { recordPaidTip, recoverWorkerShare, payoutReservation } = require('../services/payoutService');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/workers', require('../routes/workers'));
  app.use('/api/reservations', require('../routes/reservations'));
  app.use('/api/admin', require('../routes/admin'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });

describe('Versements aux déneigeurs', () => {
  let app;
  let client;
  let worker;
  let vehicle;

  beforeAll(() => {
    app = createApp();
  });

  beforeEach(async () => {
    stripe.transfers.create.mockImplementation(async (params) => ({ id: `tr_${params.metadata.kind}_${seq}`, amount: params.amount }));
    stripe.transfers.createReversal.mockResolvedValue({ id: 'trr_1' });
    stripe.refunds.create.mockResolvedValue({ id: 're_1', status: 'succeeded' });
    client = await createTestUser({ email: email('client') });
    worker = await createTestWorker({ email: email('worker') });
    vehicle = await createTestVehicle(client._id);
  });

  const jobInProgress = (overrides = {}) => createTestReservation(client._id, vehicle._id, {
    status: 'inProgress',
    workerId: worker._id,
    paymentStatus: 'paid',
    paymentIntentId: `pi_job_${++seq}`,
    totalPrice: 40,
    photos: [{ url: 'https://example.com/after.jpg', type: 'after' }],
    ...overrides,
  });

  describe('fin du déneigement', () => {
    it('verse 75 % du prix une seule fois et compte la part, pas le prix', async () => {
      // Virement rattache au paiement du client : pas besoin de solde disponible
      stripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_job', latest_charge: 'ch_client_job' });
      const job = await jobInProgress();

      const res = await request(app)
        .patch(`/api/workers/jobs/${job._id}/complete`)
        .set(auth(worker));
      expect(res.status).toBe(200);

      expect(stripe.transfers.create).toHaveBeenCalledTimes(1);
      const [params, options] = stripe.transfers.create.mock.calls[0];
      expect(params.amount).toBe(3000);
      expect(params.source_transaction).toBe('ch_client_job');
      expect(options.idempotencyKey).toBe(`payout_job_v2_${job._id}`);

      const saved = await Reservation.findById(job._id);
      expect(saved.payout.status).toBe('paid');
      expect(saved.payout.workerAmount).toBe(30);
      const updated = await User.findById(worker._id);
      expect(updated.workerProfile.totalEarnings).toBe(30);
      expect(await Notification.countDocuments({ userId: worker._id, type: 'paymentReceived' })).toBe(1);

      // Un second passage (webhook, admin) ne verse rien de plus
      await payoutReservation(saved, updated);
      expect(stripe.transfers.create).toHaveBeenCalledTimes(1);
    });

    it('met la part en attente sans compte de paiement, puis l’admin la verse', async () => {
      const noAccount = await createTestWorker({
        email: email('noacct'),
        workerProfile: { ...worker.workerProfile.toObject(), stripeConnectId: null },
      });
      const job = await jobInProgress({ workerId: noAccount._id });

      await request(app).patch(`/api/workers/jobs/${job._id}/complete`).set(auth(noAccount));
      expect((await Reservation.findById(job._id)).payout.status).toBe('pending_account');
      expect(stripe.transfers.create).not.toHaveBeenCalled();

      await User.findByIdAndUpdate(noAccount._id, { 'workerProfile.stripeConnectId': 'acct_new' });
      const admin = await createTestAdmin({ email: email('admin') });
      const res = await request(app)
        .post('/api/admin/finance/process-pending-payouts')
        .set(auth(admin))
        .send({ dryRun: false });

      expect(res.body.summary.succeeded).toBe(1);
      const [params, options] = stripe.transfers.create.mock.calls[0];
      expect(params).toMatchObject({ amount: 3000, destination: 'acct_new' });
      expect(options.idempotencyKey).toBe(`payout_job_v2_${job._id}`);
    });
  });

  describe('pourboire', () => {
    const completed = () => createTestReservation(client._id, vehicle._id, {
      status: 'completed',
      workerId: worker._id,
      paymentStatus: 'paid',
      paymentIntentId: `pi_job_${++seq}`,
      totalPrice: 40,
      completedAt: new Date(),
    });

    it('refuse un pourboire non payé', async () => {
      const job = await completed();
      const res = await request(app)
        .post(`/api/reservations/${job._id}/tip`)
        .set(auth(client))
        .send({ amount: 5 });
      expect(res.status).toBe(402);
      expect(res.body.code).toBe('TIP_PAYMENT_REQUIRED');
      expect(stripe.transfers.create).not.toHaveBeenCalled();
    });

    it('fait payer le client puis verse 100 % du pourboire au déneigeur', async () => {
      const job = await completed();
      stripe.paymentIntents.create.mockResolvedValue({ id: 'pi_tip_1', client_secret: 'secret_tip' });

      const intent = await request(app)
        .post(`/api/reservations/${job._id}/tip/intent`)
        .set(auth(client))
        .send({ amount: 5 });
      expect(intent.status).toBe(200);
      expect(stripe.paymentIntents.create.mock.calls[0][0]).toMatchObject({
        amount: 500,
        metadata: { type: 'tip', reservationId: String(job._id), userId: String(client._id) },
      });

      stripe.paymentIntents.retrieve.mockResolvedValue({
        id: 'pi_tip_1',
        status: 'succeeded',
        amount_received: 500,
        metadata: { type: 'tip', reservationId: String(job._id), userId: String(client._id), amount: '5' },
      });
      const res = await request(app)
        .post(`/api/reservations/${job._id}/tip`)
        .set(auth(client))
        .send({ amount: 5, paymentIntentId: 'pi_tip_1' });
      expect(res.status).toBe(200);

      const saved = await Reservation.findById(job._id);
      expect(saved.tipAmount).toBe(5);
      expect(saved.tipPayout.status).toBe('paid');
      const [params, options] = stripe.transfers.create.mock.calls[0];
      expect(params.amount).toBe(500);
      expect(options.idempotencyKey).toBe(`tip_job_v2_${job._id}`);
      expect((await User.findById(worker._id)).workerProfile.totalTipsReceived).toBe(5);

      // Le webhook du meme paiement n'ajoute rien
      const again = await recordPaidTip(job._id, 5, 'pi_tip_1');
      expect(again).toMatchObject({ ok: true, duplicate: true });
      expect(stripe.transfers.create).toHaveBeenCalledTimes(1);
    });

    it('refuse un paiement qui ne correspond pas au pourboire', async () => {
      const job = await completed();
      stripe.paymentIntents.retrieve.mockResolvedValue({
        id: 'pi_other',
        status: 'succeeded',
        amount_received: 100,
        metadata: { type: 'tip', reservationId: String(job._id), userId: String(client._id) },
      });
      const res = await request(app)
        .post(`/api/reservations/${job._id}/tip`)
        .set(auth(client))
        .send({ amount: 50, paymentIntentId: 'pi_other' });
      expect(res.status).toBe(402);
      expect((await Reservation.findById(job._id)).tipAmount).toBe(0);
    });

    it('rembourse un second pourboire payé en double', async () => {
      const job = await completed();
      await recordPaidTip(job._id, 5, 'pi_first');
      const second = await recordPaidTip(job._id, 5, 'pi_second');
      expect(second).toMatchObject({ ok: false, conflict: true });
    });
  });

  describe('litige perdu par le déneigeur', () => {
    it('annule sa part du virement déjà versé', async () => {
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'completed',
        workerId: worker._id,
        paymentStatus: 'paid',
        totalPrice: 40,
        payout: { status: 'paid', workerAmount: 30, stripeTransferId: 'tr_job_x' },
      });
      await User.findByIdAndUpdate(worker._id, { 'workerProfile.totalEarnings': 30 });

      const result = await recoverWorkerShare(job, 40, 'Litige');

      expect(result).toMatchObject({ recovered: 30, method: 'transfer_reversal' });
      expect(stripe.transfers.createReversal).toHaveBeenCalledWith(
        'tr_job_x', expect.objectContaining({ amount: 3000 }), expect.any(Object));
      const saved = await Reservation.findById(job._id);
      expect(saved.payout.status).toBe('reversed');
      expect(saved.payout.reversedAmount).toBe(30);
      expect((await User.findById(worker._id)).workerProfile.totalEarnings).toBe(0);
    });

    it('reprend aussi sa part quand l’admin rembourse à la main', async () => {
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'completed',
        workerId: worker._id,
        paymentStatus: 'paid',
        paymentIntentId: 'pi_admin_refund',
        totalPrice: 40,
        payout: { status: 'paid', workerAmount: 30, stripeTransferId: 'tr_job_admin' },
      });
      const admin = await createTestAdmin({ email: email('admin') });

      const res = await request(app)
        .post(`/api/admin/reservations/${job._id}/refund`)
        .set(auth(admin))
        .send({ amount: 10, reason: 'Geste commercial' });

      expect(res.status).toBe(200);
      expect(res.body.workerShareRecovered).toBe(7.5);
      expect(stripe.transfers.createReversal).toHaveBeenCalledWith(
        'tr_job_admin', expect.objectContaining({ amount: 750 }), expect.any(Object));
    });

    it('réduit ce qui reste à verser quand rien n’est encore parti', async () => {
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'completed',
        workerId: worker._id,
        paymentStatus: 'paid',
        totalPrice: 40,
        payout: { status: 'pending_account', workerAmount: 30 },
      });

      const partial = await recoverWorkerShare(job, 20, 'Litige');
      expect(partial).toMatchObject({ recovered: 15, method: 'withheld' });
      let saved = await Reservation.findById(job._id);
      expect(saved.payout.workerAmount).toBe(15);

      await recoverWorkerShare(saved, 20, 'Appel');
      saved = await Reservation.findById(job._id);
      expect(saved.payout.status).toBe('cancelled');
      expect(stripe.transfers.createReversal).not.toHaveBeenCalled();
    });
  });
});

describe('Part du déneigeur : prix du service, hors taxes et frais', () => {
  const { priceBreakdown, workerShareOf } = require('../services/pricingService');
  let client;
  let worker;
  let vehicle;

  beforeEach(async () => {
    stripe.transfers.create.mockImplementation(async (params) => ({ id: `tr_${++seq}`, amount: params.amount }));
    stripe.transfers.createReversal.mockClear();
    stripe.transfers.createReversal.mockResolvedValue({ id: 'trr_pricing' });
    client = await createTestUser({ email: email('pc') });
    worker = await createTestWorker({ email: email('pw') });
    vehicle = await createTestVehicle(client._id);
  });

  it('sépare les taxes et les frais du prix du service', () => {
    // (15 $ de service + 1,50 $ + 0,75 $ de frais) x 1,14975 (TPS + TVQ)
    expect(priceBreakdown(19.83, 'QC')).toMatchObject({ subtotal: 15, taxAmount: 2.58, provinceCode: 'QC' });
    // (15 + 2,25) x 1,13 (TVH Ontario)
    expect(priceBreakdown(19.49, 'ON').subtotal).toBe(15);
    // Province inconnue ou absente (ancienne app) : Quebec
    expect(priceBreakdown(19.83, 'XX').provinceCode).toBe('QC');
  });

  it('enregistre la décomposition à la création de la réservation', async () => {
    stripe.paymentIntents.retrieve.mockResolvedValue({
        id: 'pi_new', status: 'succeeded', amount_received: 1983,
        metadata: { userId: client._id.toString() },
      });
    const app = express();
    app.use(express.json());
    app.use('/api/reservations', require('../routes/reservations'));

    const res = await request(app)
      .post('/api/reservations')
      .set(auth(client))
      .send({
        vehicleId: vehicle._id.toString(),
        customLocation: '1 Rue Test',
        departureTime: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
        totalPrice: 19.83,
        provinceCode: 'QC',
        paymentMethod: 'card',
        paymentIntentId: 'pi_new',
        latitude: 46.34,
        longitude: -72.54,
      });

    expect(res.status).toBe(201);
    const saved = await Reservation.findById(res.body.reservation.id);
    expect(saved.pricing).toMatchObject({ subtotal: 15, serviceFee: 1.5, insuranceFee: 0.75, provinceCode: 'QC' });
  });

  it('verse 75 % du prix du service, pas des taxes', async () => {
    const job = await createTestReservation(client._id, vehicle._id, {
      status: 'completed',
      workerId: worker._id,
      paymentStatus: 'paid',
      paymentIntentId: `pi_pricing_${++seq}`,
      totalPrice: 19.83,
      pricing: priceBreakdown(19.83, 'QC'),
    });

    const result = await payoutReservation(job, worker);

    expect(result).toMatchObject({ status: 'paid', amount: 11.25 });
    const saved = await Reservation.findById(job._id);
    expect(saved.payout.workerAmount).toBe(11.25);
    // Commission (3,75 $) + frais de service et d'assurance (2,25 $)
    expect(saved.payout.platformFee).toBe(6);
  });

  it('prend la province du code postal de l’adresse plutôt que celle envoyée par l’app', () => {
    const { provinceFromAddress } = require('../services/pricingService');
    expect(provinceFromAddress('100 Quebec St, Toronto, ON M5V 2T6')).toBe('ON');
    expect(provinceFromAddress('1 rue Principale, Gatineau J8X 1A1')).toBe('QC');
    expect(provinceFromAddress('Sans code postal')).toBeNull();
  });

  it('garde la règle d’origine pour les anciennes réservations', () => {
    expect(workerShareOf({ totalPrice: 40 })).toBe(30);
  });

  it('reprend sa part au prorata d’un remboursement partiel', async () => {
    const job = await createTestReservation(client._id, vehicle._id, {
      status: 'completed',
      workerId: worker._id,
      paymentStatus: 'paid',
      paymentIntentId: `pi_prorata_${++seq}`,
      totalPrice: 19.83,
      pricing: priceBreakdown(19.83, 'QC'),
    });
    await payoutReservation(job, worker);

    // Moitie du prix remboursee : moitie de sa part (5,63 $), pas 75 % du remboursement
    const recovery = await recoverWorkerShare(await Reservation.findById(job._id), 9.915, 'Litige');

    expect(recovery.recovered).toBe(5.63);
  });
});
