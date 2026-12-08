const request = require('supertest');
const express = require('express');
const User = require('../models/User');
const Reservation = require('../models/Reservation');
const {
  createTestUser,
  createTestWorker,
  createTestVehicle,
  createTestReservation,
  generateAuthToken,
} = require('./helpers');

jest.mock('stripe');
jest.mock('../services/firebaseService', () => ({
  sendPushNotification: jest.fn().mockResolvedValue({ success: true }),
  sendMulticastNotification: jest.fn().mockResolvedValue({ success: true }),
}));
const stripe = require('stripe')();
const { sendPushNotification } = require('../services/firebaseService');
const { cancelExpiredJob, sendDeadlineReminders } = require('../services/expiredJobsService');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/reservations', require('../routes/reservations'));
  app.use('/api/notifications', require('../routes/notifications'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@notif.example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });
const settle = () => new Promise((r) => setTimeout(r, 200));
const pushedTo = (token) => sendPushNotification.mock.calls.filter((c) => c[0] === token);

describe('Notifications', () => {
  let app;
  let client;
  let worker;
  let vehicle;

  beforeAll(() => {
    app = createApp();
  });

  beforeEach(async () => {
    sendPushNotification.mockClear();
    stripe.refunds.create.mockResolvedValue({ id: 're_n', status: 'succeeded' });
    client = await createTestUser({ email: email('client'), fcmToken: `tok_client_${++seq}` });
    worker = await createTestWorker({ email: email('worker'), fcmToken: `tok_worker_${++seq}` });
    vehicle = await createTestVehicle(client._id);
  });

  it('prévient le déneigeur en push quand le client annule', async () => {
    const job = await createTestReservation(client._id, vehicle._id, {
      status: 'enRoute', workerId: worker._id, paymentStatus: 'paid',
      paymentIntentId: `pi_n_${++seq}`, totalPrice: 40,
    });

    await request(app).patch(`/api/reservations/${job._id}/cancel-by-client`).set(auth(client)).send({});

    expect(pushedTo(worker.fcmToken)).toHaveLength(1);
    expect(pushedTo(worker.fcmToken)[0][1]).toMatch(/annulée par le client/);
  });

  it('un téléphone n’est rattaché qu’à un seul compte', async () => {
    const other = await createTestUser({ email: email('other') });

    const res = await request(app)
      .post('/api/notifications/register-token')
      .set(auth(other))
      .send({ fcmToken: client.fcmToken });

    expect(res.status).toBe(200);
    expect((await User.findById(client._id)).fcmToken).toBeNull();
    expect((await User.findById(other._id)).fcmToken).toBe(client.fcmToken);
  });

  describe('réglage « notifications push désactivées »', () => {
    it('est respecté à l’expiration automatique', async () => {
      await User.findByIdAndUpdate(client._id, { 'notificationSettings.pushEnabled': false });
      const job = await createTestReservation(client._id, vehicle._id, {
        status: 'pending', workerId: null, paymentStatus: 'paid',
        paymentIntentId: `pi_exp_${++seq}`, totalPrice: 40,
        deadlineTime: new Date(Date.now() - 60 * 1000),
      });
      const loaded = await Reservation.findById(job._id).populate('userId').populate('vehicle');

      await cancelExpiredJob(loaded);
      await settle();

      expect(pushedTo(client.fcmToken)).toHaveLength(0);
    });

    it('est respecté pour le rappel d’heure limite, envoyé sinon', async () => {
      const soon = new Date(Date.now() + 10 * 60 * 1000);
      await createTestReservation(client._id, vehicle._id, {
        status: 'assigned', workerId: worker._id, paymentStatus: 'paid', deadlineTime: soon,
      });
      await sendDeadlineReminders();
      expect(pushedTo(worker.fcmToken)).toHaveLength(1);

      sendPushNotification.mockClear();
      await User.findByIdAndUpdate(worker._id, { 'notificationSettings.pushEnabled': false });
      await createTestReservation(client._id, vehicle._id, {
        status: 'assigned', workerId: worker._id, paymentStatus: 'paid', deadlineTime: soon,
      });
      await sendDeadlineReminders();
      expect(pushedTo(worker.fcmToken)).toHaveLength(0);
    });
  });
});
