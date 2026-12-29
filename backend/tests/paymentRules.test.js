const request = require('supertest');
const express = require('express');
const Reservation = require('../models/Reservation');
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
const { refundOrphanPayments } = require('../services/orphanPaymentService');
const { handleStripeWebhook } = require('../routes/webhooks');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin', require('../routes/admin'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@pay.example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });
const minutesAgo = (m) => Math.floor((Date.now() - m * 60 * 1000) / 1000);

/** Envoie un evenement au webhook (sans secret en test : pas de signature). */
const sendWebhook = async (type, object) => {
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis() };
  await handleStripeWebhook({ headers: {}, body: JSON.stringify({ type, data: { object } }) }, res);
  return res;
};

describe('Paiements', () => {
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
    stripe.refunds.create.mockResolvedValue({ id: 're_pay', status: 'succeeded' });
    stripe.paymentIntents.list.mockReset();
    stripe.transfers.createReversal.mockClear();
    client = await createTestUser({ email: email('client') });
    worker = await createTestWorker({ email: email('worker') });
    admin = await createTestAdmin({ email: email('admin') });
    vehicle = await createTestVehicle(client._id);
  });

  describe('paiement sans réservation', () => {
    const intent = (overrides = {}) => ({
      id: `pi_orphan_${++seq}`,
      status: 'succeeded',
      amount_received: 4000,
      created: minutesAgo(60),
      metadata: { userId: client._id.toString(), reservationId: 'temp' },
      latest_charge: { refunded: false, amount_refunded: 0 },
      ...overrides,
    });

    it('rembourse le client et le prévient', async () => {
      const orphan = intent();
      stripe.paymentIntents.list.mockResolvedValue({ data: [orphan], has_more: false });

      const result = await refundOrphanPayments();

      expect(result.refunded).toEqual([orphan.id]);
      expect(stripe.refunds.create).toHaveBeenCalledWith(
        expect.objectContaining({ payment_intent: orphan.id }),
        { idempotencyKey: `orphan_refund_${orphan.id}` },
      );
      const note = await Notification.findOne({ userId: client._id, type: 'refundProcessed' });
      expect(note.message).toMatch(/40\.00 \$/);
    });

    it('ne touche ni aux paiements utilisés, ni aux pourboires, ni aux remboursés', async () => {
      const used = intent();
      await createTestReservation(client._id, vehicle._id, { paymentIntentId: used.id, paymentStatus: 'paid' });
      stripe.paymentIntents.list.mockResolvedValue({
        data: [
          used,
          intent({ metadata: { userId: client._id.toString(), type: 'tip', reservationId: 'x' } }),
          intent({ latest_charge: { refunded: true, amount_refunded: 4000 } }),
          intent({ status: 'requires_payment_method' }),
        ],
        has_more: false,
      });

      const result = await refundOrphanPayments();

      expect(result.refunded).toEqual([]);
      expect(stripe.refunds.create).not.toHaveBeenCalled();
    });

    it('cherche seulement les paiements assez anciens pour ne plus servir', async () => {
      stripe.paymentIntents.list.mockResolvedValue({ data: [], has_more: false });
      await refundOrphanPayments();
      const { created } = stripe.paymentIntents.list.mock.calls[0][0];
      expect(created.lte).toBeLessThanOrEqual(minutesAgo(40));
    });
  });

  describe('remboursement par un admin', () => {
    const refund = (job, amount) => request(app)
      .post(`/api/admin/reservations/${job._id}/refund`)
      .set(auth(admin))
      .send({ amount, reason: 'Remboursement à refaire' });

    it('ne rembourse pas les frais retenus après une annulation, ni la compensation du déneigeur', async () => {
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'cancelled',
        workerId: worker._id,
        paymentStatus: 'pending_refund',
        paymentIntentId: `pi_cancel_${++seq}`,
        totalPrice: 40,
        cancellationFee: { amount: 20, percentage: 50, charged: true },
        payout: { status: 'paid', workerAmount: 15, stripeTransferId: 'tr_comp' },
      });

      expect((await refund(job, 40)).status).toBe(400);

      const res = await refund(job, 20);
      expect(res.status).toBe(200);
      expect(res.body.workerShareRecovered).toBe(0);
      expect(stripe.transfers.createReversal).not.toHaveBeenCalled();
      const saved = await Reservation.findById(job._id);
      expect(saved.paymentStatus).toBe('partially_refunded');
      expect(saved.refundAmount).toBe(20);
    });

    it('calcule le statut sur le total remboursé', async () => {
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'completed',
        paymentStatus: 'paid',
        paymentIntentId: `pi_two_${++seq}`,
        totalPrice: 40,
      });
      await refund(job, 15);
      expect((await refund(job, 25)).status).toBe(200);
      const saved = await Reservation.findById(job._id);
      expect(saved.refundAmount).toBe(40);
      expect(saved.paymentStatus).toBe('refunded');
    });

    it('un double clic ne rembourse qu’une fois', async () => {
      stripe.refunds.create.mockImplementation(
        () => new Promise((r) => setTimeout(() => r({ id: 're_slow', status: 'succeeded' }), 150)));
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'completed',
        paymentStatus: 'paid',
        paymentIntentId: `pi_double_${++seq}`,
        totalPrice: 40,
      });

      const [a, b] = await Promise.all([refund(job, 10), refund(job, 10)]);

      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
      expect((await Reservation.findById(job._id)).refundAmount).toBe(10);
    });
  });

  describe('webhooks de paiement', () => {
    it('ignore un paiement fait avant la création de la réservation', async () => {
      const res = await sendWebhook('payment_intent.succeeded', {
        id: 'pi_temp', metadata: { reservationId: 'temp', userId: client._id.toString() },
      });
      expect(res.json).toHaveBeenCalledWith({ received: true });
    });

    it('un événement en retard ne remet pas « payé » sur une réservation remboursée', async () => {
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'cancelled',
        paymentStatus: 'refunded',
        paymentIntentId: 'pi_late_event',
        totalPrice: 40,
      });
      await sendWebhook('payment_intent.succeeded', { id: 'pi_late_event', metadata: { reservationId: job._id.toString() } });
      expect((await Reservation.findById(job._id)).paymentStatus).toBe('refunded');
    });

    it('alerte les admins quand un pourboire est contesté auprès de la banque', async () => {
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'completed', workerId: worker._id, paymentStatus: 'paid', paymentIntentId: 'pi_job_tip',
        totalPrice: 40, tipAmount: 5, tipPaymentIntentId: 'pi_tip_cb', tipPayout: { status: 'paid' },
      });
      await sendWebhook('charge.dispute.created', {
        id: 'dp_tip', payment_intent: 'pi_tip_cb', amount: 500, reason: 'fraudulent', status: 'needs_response',
      });
      const alert = await Notification.findOne({ userId: admin._id, title: 'Contestation de pourboire ouverte' });
      expect(alert.message).toMatch(/5\.00 \$/);
      expect(alert.message).toMatch(/déjà été versé/);
      // La reservation elle-meme n'est pas marquee contestee
      expect((await Reservation.findById(job._id)).isDisputed).not.toBe(true);
    });

    it('un essai raté n’efface pas un paiement réussi', async () => {
      const job = await createTestReservation(client._id, vehicle._id, {
        paymentStatus: 'paid', paymentIntentId: 'pi_ok', totalPrice: 40,
      });
      await sendWebhook('payment_intent.payment_failed', { id: 'pi_other', metadata: { reservationId: job._id.toString() } });
      expect((await Reservation.findById(job._id)).paymentStatus).toBe('paid');
    });
  });
});
