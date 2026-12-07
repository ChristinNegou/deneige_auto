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
const { recordIncident, windowPointsOf } = require('../services/workerReliabilityService');

const DAY = 24 * 60 * 60 * 1000;
let seq = 0;
const email = (p) => `${p}${++seq}@example.com`;

describe('Fiabilité des déneigeurs : points sur 30 jours', () => {
  let worker;

  beforeEach(async () => {
    worker = await createTestWorker({ email: email('rel') });
  });

  const profile = async () => (await User.findById(worker._id)).workerProfile;

  it('avertit à 3 points, sans suspendre', async () => {
    await recordIncident(worker._id, { kind: 'cancel_before_route' });
    await recordIncident(worker._id, { kind: 'cancel_before_route' });
    const result = await recordIncident(worker._id, { kind: 'cancel_before_route' });

    expect(result.windowPoints).toBe(3);
    expect(result.consequence.type).toBe('warning');
    const wp = await profile();
    expect(wp.isSuspended).toBe(false);
    expect(wp.warningCount).toBe(1);
  });

  it('suspend 7 jours, avec une date de fin, à 6 points', async () => {
    await recordIncident(worker._id, { kind: 'expired' });
    const result = await recordIncident(worker._id, { kind: 'expired' });

    expect(result.consequence.type).toBe('suspension');
    const wp = await profile();
    expect(wp.isSuspended).toBe(true);
    expect(wp.isAvailable).toBe(false);
    const days = (new Date(wp.suspendedUntil) - Date.now()) / DAY;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
    expect(await Notification.countDocuments({ userId: worker._id, title: 'Compte suspendu' })).toBe(1);
  });

  it('oublie les défaillances de plus de 30 jours', async () => {
    await User.updateOne({ _id: worker._id }, {
      'workerProfile.cancellationHistory': [
        { reason: 'ancien', kind: 'expired', points: 3, cancelledAt: new Date(Date.now() - 40 * DAY) },
        { reason: 'ancien', kind: 'expired', points: 3, cancelledAt: new Date(Date.now() - 35 * DAY) },
      ],
    });

    const result = await recordIncident(worker._id, { kind: 'cancel_before_route' });

    expect(result.windowPoints).toBe(1);
    expect(result.consequence).toBeNull();
  });

  it('repart de zéro après une suspension, et allonge la suivante à 30 jours dans les 90 jours', async () => {
    const suspendedAt = new Date(Date.now() - 10 * DAY);
    await User.updateOne({ _id: worker._id }, {
      'workerProfile.cancellationHistory': [
        { reason: 'x', kind: 'expired', points: 3, cancelledAt: new Date(Date.now() - 11 * DAY) },
        { reason: 'x', kind: 'expired', points: 3, cancelledAt: suspendedAt },
      ],
      'workerProfile.lastAutoSuspensionAt': suspendedAt,
      'workerProfile.suspendedUntil': new Date(suspendedAt.getTime() + 7 * DAY),
      'workerProfile.isSuspended': false,
    });

    // Les points d'avant la suspension ne comptent plus
    expect((await recordIncident(worker._id, { kind: 'expired' })).windowPoints).toBe(3);
    const result = await recordIncident(worker._id, { kind: 'expired' });

    expect(result.consequence.type).toBe('suspension');
    const days = (new Date((await profile()).suspendedUntil) - Date.now()) / DAY;
    expect(days).toBeGreaterThan(29.9);
  });

  it('compte une remise à zéro par un admin', () => {
    const now = new Date();
    const wp = {
      incidentsResetAt: new Date(now.getTime() - DAY),
      cancellationHistory: [
        { points: 3, cancelledAt: new Date(now.getTime() - 2 * DAY) },
        { points: 1, cancelledAt: new Date(now.getTime() - 60 * 1000) },
      ],
    };
    expect(windowPointsOf(wp, now)).toBe(1);
  });
});

describe('Annulation par le déneigeur et job expiré', () => {
  let app;
  let client;
  let vehicle;
  let worker;

  beforeAll(() => {
    app = express();
    app.use(express.json());
    app.use('/api/reservations', require('../routes/reservations'));
  });

  beforeEach(async () => {
    stripe.refunds.create.mockResolvedValue({ id: 're_rel', status: 'succeeded' });
    client = await createTestUser({ email: email('relc') });
    vehicle = await createTestVehicle(client._id);
    worker = await createTestWorker({ email: email('relw') });
  });

  const cancel = (id) => request(app)
    .patch(`/api/reservations/${id}/cancel-by-worker`)
    .set('Authorization', `Bearer ${generateAuthToken(worker)}`)
    .send({ reasonCode: 'vehicle_breakdown', reason: 'Panne' });

  it('compte 1 point avant d’être en route et 2 points ensuite', async () => {
    const accepted = await createTestReservation(client._id, vehicle._id, {
      status: 'assigned', workerId: worker._id, paymentStatus: 'paid', paymentIntentId: `pi_rel_${++seq}`,
    });
    const enRoute = await createTestReservation(client._id, vehicle._id, {
      status: 'enRoute', workerId: worker._id, paymentStatus: 'paid', paymentIntentId: `pi_rel_${++seq}`,
    });

    const first = await cancel(accepted._id);
    const second = await cancel(enRoute._id);

    expect(first.status).toBe(200);
    expect(first.body.reliability).toEqual({ points: 1, windowPoints: 1 });
    expect(second.body.reliability).toEqual({ points: 2, windowPoints: 3 });
    expect(second.body.consequence.type).toBe('warning');
  });

  it('laisse un déneigeur suspendu rendre un job déjà accepté', async () => {
    await User.updateOne({ _id: worker._id }, {
      'workerProfile.isSuspended': true,
      'workerProfile.suspendedUntil': new Date(Date.now() + 3 * DAY),
    });
    const job = await createTestReservation(client._id, vehicle._id, {
      status: 'assigned', workerId: worker._id, paymentStatus: 'paid', paymentIntentId: `pi_rel_${++seq}`,
    });

    const res = await cancel(job._id);

    expect(res.status).toBe(200);
    expect((await Reservation.findById(job._id)).workerId).toBeNull();
  });

  it('compte 3 points pour un job accepté jamais fait', async () => {
    const { processExpiredJobs } = require('../services/expiredJobsService');
    await createTestReservation(client._id, vehicle._id, {
      status: 'assigned',
      workerId: worker._id,
      paymentStatus: 'paid',
      paymentIntentId: `pi_rel_${++seq}`,
      departureTime: new Date(Date.now() - 10 * 60 * 1000),
      deadlineTime: new Date(Date.now() - 40 * 60 * 1000),
    });

    await processExpiredJobs();
    // La penalite est enregistree sans bloquer la tache
    await new Promise((r) => setTimeout(r, 200));

    const wp = (await User.findById(worker._id)).workerProfile;
    expect(wp.cancellationHistory).toHaveLength(1);
    expect(wp.cancellationHistory[0]).toMatchObject({ kind: 'expired', points: 3 });
  });
});

describe('Contestation de carte perdue', () => {
  let app;
  let client;
  let vehicle;
  let worker;
  let admin;

  beforeAll(() => {
    app = express();
    app.use('/api/webhooks', require('../routes/webhooks'));
  });

  beforeEach(async () => {
    stripe.transfers.create.mockClear();
    stripe.transfers.create.mockImplementation(async (params) => ({ id: `tr_cb_${++seq}`, amount: params.amount }));
    client = await createTestUser({ email: email('cbc') });
    vehicle = await createTestVehicle(client._id);
    worker = await createTestWorker({ email: email('cbw') });
    admin = await createTestAdmin({ email: email('cba') });
  });

  const closeDispute = (paymentIntentId) => request(app)
    .post('/api/webhooks/stripe')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({
      type: 'charge.dispute.closed',
      data: { object: { id: 'dp_1', payment_intent: paymentIntentId, status: 'lost', amount: 2500, reason: 'fraudulent' } },
    }));

  it('bloque le versement et ouvre un dossier admin à l’ouverture de la contestation', async () => {
    const Dispute = require('../models/Dispute');
    const pi = `pi_cb_${++seq}`;
    const job = await createTestReservation(client._id, vehicle._id, {
      status: 'completed', workerId: worker._id, paymentStatus: 'paid', paymentIntentId: pi,
      payout: { status: 'pending' },
    });

    await request(app)
      .post('/api/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({
        type: 'charge.dispute.created',
        data: { object: { id: `dp_${seq}`, payment_intent: pi, status: 'needs_response', amount: 2500, reason: 'fraudulent' } },
      }));

    expect((await Reservation.findById(job._id)).payout.status).toBe('held');
    expect(await Dispute.countDocuments({ 'stripeDispute.disputeId': `dp_${seq}` })).toBe(1);
  });

  it('verse quand même le déneigeur pour un travail fait, et alerte un admin', async () => {
    const pi = `pi_cb_${++seq}`;
    const job = await createTestReservation(client._id, vehicle._id, {
      status: 'completed',
      workerId: worker._id,
      paymentStatus: 'paid',
      paymentIntentId: pi,
      totalPrice: 25,
      isDisputed: true,
      photos: [{ url: 'https://example.com/after.jpg', type: 'after' }],
      payout: { status: 'held', holdReason: 'dispute' },
    });

    const res = await closeDispute(pi);

    expect(res.status).toBe(200);
    const saved = await Reservation.findById(job._id);
    expect(saved.payout.status).toBe('paid');
    expect(stripe.transfers.create).toHaveBeenCalledTimes(1);
    expect(await Notification.countDocuments({ userId: admin._id, reservationId: job._id })).toBe(1);
  });
});
