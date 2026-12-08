const request = require('supertest');
const express = require('express');
const Notification = require('../models/Notification');
const Dispute = require('../models/Dispute');
const Reservation = require('../models/Reservation');
const User = require('../models/User');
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
const { recoverWorkerShare, payoutReservation } = require('../services/payoutService');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/disputes', require('../routes/disputes'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@disputes.example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });
const APPEAL_REASON = 'Je suis bien venu : mes photos avant et après le montrent, la voiture était dégagée à 7 h.';

describe('Litiges : décisions, remboursements et appels', () => {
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
    stripe.transfers.createReversal.mockResolvedValue({ id: 'trr_dispute' });
    stripe.transfers.create.mockImplementation(async (params) => ({ id: `tr_${params.metadata.kind}_${++seq}` }));
    client = await createTestUser({ email: email('client') });
    worker = await createTestWorker({ email: email('worker') });
    admin = await createTestAdmin({ email: email('admin') });
    vehicle = await createTestVehicle(client._id);
  });

  const completedJob = (overrides = {}) => createTestReservation(client._id, vehicle._id, {
    status: 'completed',
    workerId: worker._id,
    completedAt: new Date(),
    paymentStatus: 'paid',
    paymentIntentId: `pi_dispute_${++seq}`,
    totalPrice: 40,
    payout: { status: 'paid', workerAmount: 30, stripeTransferId: `tr_job_${seq}` },
    ...overrides,
  });

  const openDispute = async (reservation, type = 'quality_issue') => {
    const res = await request(app)
      .post('/api/disputes')
      .set(auth(client))
      .send({ reservationId: reservation._id.toString(), type, description: 'Le pare-brise est encore couvert de glace.' });
    expect(res.status).toBe(201);
    return res.body.dispute._id;
  };

  const resolve = (disputeId, body) => request(app)
    .post(`/api/disputes/${disputeId}/resolve`)
    .set(auth(admin))
    .send({ notes: 'Décision motivée.', ...body });

  describe('décision admin', () => {
    it('accepte la suspension 3 jours d’un client et ne rembourse qu’une fois', async () => {
      const job = await completedJob();
      const disputeId = await openDispute(job);

      const res = await resolve(disputeId, { decision: 'partial_refund', refundAmount: 10, clientPenalty: 'suspension_3days' });
      expect(res.status).toBe(200);
      expect((await Dispute.findById(disputeId)).status).toBe('resolved');
      expect((await User.findById(client._id)).isSuspended).toBe(true);

      const again = await resolve(disputeId, { decision: 'partial_refund', refundAmount: 10 });
      expect(again.status).toBe(400);
      expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
    });

    it('ne rembourse qu’une fois si la décision est envoyée deux fois en même temps', async () => {
      const job = await completedJob();
      const disputeId = await openDispute(job);

      const results = await Promise.all([
        resolve(disputeId, { decision: 'full_refund', refundAmount: 40 }),
        resolve(disputeId, { decision: 'full_refund', refundAmount: 40 }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
      expect(stripe.refunds.create.mock.calls[0][1]).toEqual({ idempotencyKey: `dispute_refund_${disputeId}_initial` });
    });

    it('refuse un remboursement supérieur à ce qui reste remboursable, sans rien appliquer', async () => {
      const job = await completedJob({ refundAmount: 30, paymentStatus: 'partially_refunded' });
      const disputeId = await openDispute(job);

      const res = await resolve(disputeId, { decision: 'partial_refund', refundAmount: 20, workerPenalty: 'warning' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('REFUND_TOO_HIGH');
      expect(stripe.refunds.create).not.toHaveBeenCalled();
      expect((await Dispute.findById(disputeId)).status).toBe('open');
      expect((await User.findById(worker._id)).workerProfile.warningCount || 0).toBe(0);
    });

    it('n’annonce pas un remboursement que Stripe a refusé et alerte les admins', async () => {
      stripe.refunds.create.mockRejectedValue(new Error('Charge already refunded'));
      const job = await completedJob();
      const disputeId = await openDispute(job);

      const res = await resolve(disputeId, { decision: 'full_refund', refundAmount: 40 });
      expect(res.status).toBe(200);
      expect(res.body.refundFailed).toBe(true);

      const saved = await Dispute.findById(disputeId);
      expect(saved.resolution.refundProcessed).toBe(false);
      expect(saved.resolution.refundError).toMatch(/already refunded/);

      const toClient = await Notification.find({ userId: client._id, type: 'dispute' });
      expect(toClient.some((n) => /crédité sur votre carte/.test(n.message))).toBe(false);
      expect(toClient.some((n) => /en cours de traitement/.test(n.message))).toBe(true);
      expect(await Notification.countDocuments({ userId: admin._id, title: /refusé/ })).toBe(1);
    });
  });

  describe('appel', () => {
    it('déneigeur qui gagne en appel : sanction levée et part rendue, le client garde son remboursement', async () => {
      const job = await completedJob();
      const disputeId = await openDispute(job);

      await resolve(disputeId, { decision: 'favor_claimant', refundAmount: 20, workerPenalty: 'suspension_7days' });
      let wp = (await User.findById(worker._id)).workerProfile;
      expect(wp.isSuspended).toBe(true);
      expect((await Reservation.findById(job._id)).payout.reversedAmount).toBe(15);

      const appeal = await request(app)
        .post(`/api/disputes/${disputeId}/appeal`)
        .set(auth(worker))
        .send({ reason: APPEAL_REASON });
      expect(appeal.status).toBe(200);

      const res = await resolve(disputeId, { decision: 'favor_respondent' });
      expect(res.status).toBe(200);

      wp = (await User.findById(worker._id)).workerProfile;
      expect(wp.isSuspended).toBe(false);
      expect(wp.disputesWon).toBe(1);
      expect(wp.disputesLost || 0).toBe(0);

      // 15 $ renvoyes par un nouveau virement, une seule fois
      const restore = stripe.transfers.create.mock.calls.filter(([p]) => p.metadata.kind === 'restore');
      expect(restore).toHaveLength(1);
      expect(restore[0][0].amount).toBe(1500);
      const saved = await Reservation.findById(job._id);
      expect(saved.payout.reversedAmount).toBe(0);
      expect(saved.payout.status).toBe('paid');
      // Pas de second remboursement au client
      expect(stripe.refunds.create).toHaveBeenCalledTimes(1);

      const dispute = await Dispute.findById(disputeId);
      expect(dispute.appeal.appealResolution.decision).toBe('upheld');
    });

    it('laisse le déneigeur faire appel d’un remboursement partiel', async () => {
      const job = await completedJob();
      const disputeId = await openDispute(job);
      await resolve(disputeId, { decision: 'partial_refund', refundAmount: 10 });

      const appeal = await request(app)
        .post(`/api/disputes/${disputeId}/appeal`)
        .set(auth(worker))
        .send({ reason: APPEAL_REASON });
      expect(appeal.status).toBe(200);
    });

    it('absence confirmée automatiquement puis annulée en appel : points de fiabilité retirés', async () => {
      const reservation = await createTestReservation(client._id, vehicle._id, {
        status: 'assigned',
        workerId: worker._id,
        departureTime: new Date(Date.now() - 60 * 60 * 1000),
        deadlineTime: new Date(Date.now() - 90 * 60 * 1000),
        paymentStatus: 'paid',
        paymentIntentId: `pi_noshow_${++seq}`,
      });
      const report = await request(app)
        .post(`/api/disputes/report-no-show/${reservation._id}`)
        .set(auth(client))
        .send({});
      expect(report.body.dispute.autoResolved).toBe(true);
      const disputeId = report.body.dispute.id;

      let wp = (await User.findById(worker._id)).workerProfile;
      expect(wp.noShowCount).toBe(1);
      expect(wp.cancellationHistory.map((h) => h.points)).toEqual([3]);
      expect((await Dispute.findById(disputeId)).deadlines.appealDeadline).toBeTruthy();

      await request(app).post(`/api/disputes/${disputeId}/appeal`).set(auth(worker)).send({ reason: APPEAL_REASON });
      const res = await resolve(disputeId, { decision: 'favor_respondent' });
      expect(res.status).toBe(200);

      wp = (await User.findById(worker._id)).workerProfile;
      expect(wp.cancellationHistory.map((h) => h.points)).toEqual([0]);
      expect(wp.noShowCount).toBe(0);
      expect(wp.noShowHistory[0].resolution).toBe('dismissed');
    });
  });

  describe('ouverture d’un litige', () => {
    it('refuse un litige sans déneigeur assigné', async () => {
      const reservation = await createTestReservation(client._id, vehicle._id, { status: 'pending' });
      const res = await request(app)
        .post('/api/disputes')
        .set(auth(client))
        .send({ reservationId: reservation._id.toString(), type: 'other', description: 'Personne n’a encore accepté.' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('NO_WORKER');
    });

    it('envoie une absence vers le signalement dédié', async () => {
      const job = await completedJob();
      const res = await request(app)
        .post('/api/disputes')
        .set(auth(client))
        .send({ reservationId: job._id.toString(), type: 'no_show', description: 'Personne n’est venu ce matin.' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('USE_NO_SHOW_REPORT');
    });

    it('accepte un litige jusqu’à 24 h après la fin', async () => {
      const job = await completedJob({ completedAt: new Date(Date.now() - 23 * 60 * 60 * 1000) });
      const res = await request(app)
        .post('/api/disputes')
        .set(auth(client))
        .send({ reservationId: job._id.toString(), type: 'quality_issue', description: 'Le travail était mal fait.' });
      expect(res.status).toBe(201);
    });

    it('refuse un litige plus de 24 h après la fin', async () => {
      const job = await completedJob({ completedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) });
      const res = await request(app)
        .post('/api/disputes')
        .set(auth(client))
        .send({ reservationId: job._id.toString(), type: 'quality_issue', description: 'Le travail était mal fait.' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('DISPUTE_WINDOW_CLOSED');
    });

    it('ne compte une absence qu’une fois confirmée', async () => {
      const job = await completedJob({ completedAt: new Date(Date.now() - 30 * 60 * 1000) });
      const report = await request(app)
        .post(`/api/disputes/report-no-show/${job._id}`)
        .set(auth(client))
        .send({});
      expect(report.status).toBe(201);
      expect((await User.findById(worker._id)).workerProfile.noShowCount || 0).toBe(0);

      await resolve(report.body.dispute.id, { decision: 'favor_respondent' });
      const wp = (await User.findById(worker._id)).workerProfile;
      expect(wp.noShowCount || 0).toBe(0);
      expect(wp.noShowHistory[0].resolution).toBe('dismissed');
    });
  });

  it('verse la part réduite, pas la part entière, après une reprise retenue', async () => {
    const job = await completedJob({ payout: { status: 'pending_account', workerAmount: 30 } });
    await recoverWorkerShare(job, 20, 'Litige');
    const saved = await Reservation.findById(job._id);
    expect(saved.payout.workerAmount).toBe(15);

    await payoutReservation(saved, await User.findById(worker._id));
    const job_transfer = stripe.transfers.create.mock.calls.find(([p]) => p.metadata.kind === 'job');
    expect(job_transfer[0].amount).toBe(1500);
  });
});
