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

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin', require('../routes/admin'));
  app.use('/api/vehicles', require('../routes/vehicles'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@admin-rules.example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });
const hours = (h) => new Date(Date.now() + h * 60 * 60 * 1000);

describe('Admin', () => {
  let app;
  let admin;
  let client;
  let vehicle;

  beforeAll(() => {
    app = createApp();
  });

  beforeEach(async () => {
    stripe.refunds.create.mockReset();
    stripe.refunds.create.mockResolvedValue({ id: 're_admin', status: 'succeeded' });
    admin = await createTestAdmin({ email: email('admin') });
    client = await createTestUser({ email: email('client') });
    vehicle = await createTestVehicle(client._id);
  });

  describe('suspension', () => {
    it('se termine à sa date de fin', async () => {
      await User.findByIdAndUpdate(client._id, {
        isSuspended: true, isActive: false, suspendedUntil: hours(-1), suspensionReason: 'Test',
      });

      const res = await request(app).get('/api/vehicles').set(auth(client));
      expect(res.status).toBe(200);
      const saved = await User.findById(client._id);
      expect(saved.isSuspended).toBe(false);
      expect(saved.isActive).toBe(true);
    });

    it('bloque tant que la date n’est pas passée', async () => {
      await User.findByIdAndUpdate(client._id, { isSuspended: true, suspendedUntil: hours(24) });
      const res = await request(app).get('/api/vehicles').set(auth(client));
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('USER_SUSPENDED');
    });

    it('libère les travaux acceptés d’un déneigeur suspendu, sans points', async () => {
      const worker = await createTestWorker({ email: email('worker') });
      const later = await createTestReservation(client._id, vehicle._id, {
        status: 'assigned', workerId: worker._id, paymentStatus: 'paid', paymentIntentId: `pi_a${++seq}`,
        totalPrice: 30, departureTime: hours(4), deadlineTime: hours(3.5),
      });
      const tooLate = await createTestReservation(client._id, vehicle._id, {
        status: 'enRoute', workerId: worker._id, paymentStatus: 'paid', paymentIntentId: `pi_b${++seq}`,
        totalPrice: 30, departureTime: hours(0.2), deadlineTime: hours(-0.1),
      });
      await createTestReservation(client._id, vehicle._id, {
        status: 'inProgress', workerId: worker._id, paymentStatus: 'paid', paymentIntentId: `pi_c${++seq}`,
        totalPrice: 30, startedAt: new Date(),
      });

      const res = await request(app)
        .post(`/api/admin/users/${worker._id}/suspend`)
        .set(auth(admin))
        .send({ reason: 'Plaintes répétées', days: 7 });
      expect(res.status).toBe(200);
      expect(res.body.jobs).toMatchObject({ released: 2, started: 1 });

      const reopened = await Reservation.findById(later._id);
      expect(reopened.status).toBe('pending');
      expect(reopened.workerId).toBeNull();
      const cancelled = await Reservation.findById(tooLate._id);
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.paymentStatus).toBe('refunded');
      expect(stripe.refunds.create).toHaveBeenCalledTimes(1);

      const after = await User.findById(worker._id);
      expect(after.workerProfile.cancellationHistory || []).toHaveLength(0);
    });

    it('refuse de se suspendre soi-même ou de changer son propre rôle', async () => {
      const self = await request(app).post(`/api/admin/users/${admin._id}/suspend`).set(auth(admin)).send({ days: 3 });
      expect(self.status).toBe(400);
      const role = await request(app).patch(`/api/admin/users/${admin._id}`).set(auth(admin)).send({ role: 'client' });
      expect(role.status).toBe(400);
      expect((await User.findById(admin._id)).role).toBe('admin');
    });
  });

  describe('annonces', () => {
    it('envoie une vraie notification aux clients et déneigeurs non suspendus, pas aux admins', async () => {
      const worker = await createTestWorker({ email: email('worker') });
      const suspended = await createTestUser({ email: email('susp'), isSuspended: true, suspendedUntil: hours(24) });

      const spy = jest.spyOn(Notification, 'createNotification');
      const res = await request(app)
        .post('/api/admin/notifications/broadcast')
        .set(auth(admin))
        .send({ title: 'Tempête', message: 'Grosse bordée prévue demain.' });
      expect(res.status).toBe(200);

      const recipients = spy.mock.calls.map(([data]) => String(data.userId));
      expect(recipients).toEqual(expect.arrayContaining([String(client._id), String(worker._id)]));
      expect(recipients).not.toContain(String(admin._id));
      expect(recipients).not.toContain(String(suspended._id));
      spy.mockRestore();

      const bad = await request(app)
        .post('/api/admin/notifications/broadcast')
        .set(auth(admin))
        .send({ title: 'x', message: 'y', targetRole: 'admin' });
      expect(bad.status).toBe(400);
    });
  });

  describe('revenus', () => {
    it('compte ce qui est gardé : remboursements déduits, frais d’annulation inclus', async () => {
      await createTestReservation(client._id, vehicle._id, {
        status: 'completed', paymentStatus: 'paid', totalPrice: 40, completedAt: new Date(),
        payout: { status: 'paid', workerAmount: 30, platformFee: 10 },
      });
      await createTestReservation(client._id, vehicle._id, {
        status: 'completed', paymentStatus: 'partially_refunded', totalPrice: 40, refundAmount: 16, completedAt: new Date(),
        payout: { status: 'reversed', workerAmount: 30, reversedAmount: 12, platformFee: 10, stripeTransferId: 'tr_1' },
      });
      await createTestReservation(client._id, vehicle._id, {
        status: 'cancelled', paymentStatus: 'partially_refunded', totalPrice: 40, refundAmount: 20, cancelledAt: new Date(),
        cancellationFee: { amount: 20, percentage: 50, charged: true },
        payout: { status: 'paid', workerAmount: 15, platformFee: 5 },
      });
      await createTestReservation(client._id, vehicle._id, {
        status: 'completed', paymentStatus: 'refunded', totalPrice: 40, refundAmount: 40, completedAt: new Date(),
      });

      const res = await request(app).get('/api/admin/reports/revenue?period=month').set(auth(admin));
      expect(res.status).toBe(200);
      const total = res.body.report.reduce((sum, row) => sum + row.totalRevenue, 0);
      const workers = res.body.report.reduce((sum, row) => sum + row.workerPayouts, 0);
      expect(total).toBe(40 + 24 + 20);
      expect(workers).toBe(30 + 18 + 15);
    });
  });
});
