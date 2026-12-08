const request = require('supertest');
const express = require('express');
const Reservation = require('../models/Reservation');
const Vehicle = require('../models/Vehicle');
const User = require('../models/User');
const {
  createTestUser,
  createTestWorker,
  createTestVehicle,
  createTestReservation,
  generateAuthToken,
} = require('./helpers');

jest.mock('stripe');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', require('../routes/auth'));
  app.use('/api/vehicles', require('../routes/vehicles'));
  app.use('/api/reservations', require('../routes/reservations'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@client-rules.example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });
const vehicleBody = (overrides = {}) => ({
  make: 'Honda', model: 'Civic', year: 2020, color: 'Bleu', licensePlate: 'XYZ 789', type: 'sedan', ...overrides,
});

describe('Clients', () => {
  let app;
  let client;

  beforeAll(() => {
    app = createApp();
  });

  beforeEach(async () => {
    client = await createTestUser({ email: email('client'), phoneNumber: `+1514555${String(1000 + seq).slice(-4)}` });
  });

  describe('suppression du compte', () => {
    const remove = (user) => request(app).delete('/api/auth/account').set(auth(user)).send({ password: 'Test123456!' });

    it('refuse tant qu’une réservation est en cours', async () => {
      const vehicle = await createTestVehicle(client._id);
      await createTestReservation(client._id, vehicle._id, { status: 'pending' });

      const res = await remove(client);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ACTIVE_RESERVATIONS');
      expect(await User.exists({ _id: client._id })).toBeTruthy();
      expect(await Vehicle.countDocuments({ userId: client._id })).toBe(1);
    });

    it('refuse pour un déneigeur qui a un travail accepté', async () => {
      const worker = await createTestWorker({ email: email('worker'), phoneNumber: '+15145550999' });
      const vehicle = await createTestVehicle(client._id);
      await createTestReservation(client._id, vehicle._id, { status: 'assigned', workerId: worker._id });

      const res = await remove(worker);
      expect(res.status).toBe(409);
    });

    it('refuse tant qu’un remboursement est dû, puis accepte quand tout est réglé', async () => {
      const vehicle = await createTestVehicle(client._id);
      const job = await createTestReservation(client._id, vehicle._id, { status: 'cancelled', paymentStatus: 'pending_refund' });

      const blocked = await remove(client);
      expect(blocked.body.code).toBe('PENDING_REFUND');

      await Reservation.findByIdAndUpdate(job._id, { paymentStatus: 'refunded' });
      const ok = await remove(client);
      expect(ok.status).toBe(200);
      expect(await User.exists({ _id: client._id })).toBeNull();
    });
  });

  describe('véhicules', () => {
    it('laisse rajouter un véhicule supprimé, ou une plaque d’un autre compte', async () => {
      const first = await request(app).post('/api/vehicles').set(auth(client)).send(vehicleBody());
      expect(first.status).toBe(201);

      // Meme plaque, ecrite autrement : deja dans sa liste
      const dup = await request(app).post('/api/vehicles').set(auth(client)).send(vehicleBody({ licensePlate: 'xyz-789' }));
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('PLATE_ALREADY_ADDED');

      await request(app).delete(`/api/vehicles/${first.body.vehicle._id}`).set(auth(client));
      const again = await request(app).post('/api/vehicles').set(auth(client)).send(vehicleBody());
      expect(again.status).toBe(201);

      const other = await createTestUser({ email: email('other'), phoneNumber: '+15145550888' });
      const theirs = await request(app).post('/api/vehicles').set(auth(other)).send(vehicleBody());
      expect(theirs.status).toBe(201);
    });

    it('ne change ni le propriétaire ni la suppression, et garde un seul véhicule par défaut', async () => {
      const other = await createTestUser({ email: email('other'), phoneNumber: '+15145550777' });
      const a = await createTestVehicle(client._id, { licensePlate: 'AAA111', isDefault: true });
      const b = await createTestVehicle(client._id, { licensePlate: 'BBB222' });

      const res = await request(app)
        .put(`/api/vehicles/${b._id}`)
        .set(auth(client))
        .send({ color: 'Rouge', userId: other._id.toString(), isActive: false, isDefault: true });
      expect(res.status).toBe(200);

      const savedB = await Vehicle.findById(b._id);
      expect(savedB.color).toBe('Rouge');
      expect(String(savedB.userId)).toBe(String(client._id));
      expect(savedB.isActive).toBe(true);
      expect(savedB.isDefault).toBe(true);
      expect((await Vehicle.findById(a._id)).isDefault).toBe(false);
    });

    it('ne laisse pas réserver un véhicule supprimé', async () => {
      const vehicle = await createTestVehicle(client._id, { isActive: false });
      const res = await request(app)
        .post('/api/reservations')
        .set(auth(client))
        .send({
          vehicleId: vehicle._id.toString(),
          departureTime: new Date(Date.now() + 3 * 3600000).toISOString(),
          totalPrice: 30, paymentMethod: 'card', paymentIntentId: 'pi_x', latitude: 45.5, longitude: -73.5,
          customLocation: '1 Rue Test',
        });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VEHICLE_NOT_FOUND');
    });
  });

  describe('profil', () => {
    it('exige le code SMS pour un nouveau numéro, pas pour le même', async () => {
      const changed = await request(app)
        .put('/api/auth/update-profile')
        .set(auth(client))
        .send({ firstName: 'Léa', phoneNumber: '+15149998888' });
      expect(changed.status).toBe(400);
      expect(changed.body.code).toBe('PHONE_VERIFICATION_REQUIRED');

      const same = await request(app)
        .put('/api/auth/update-profile')
        .set(auth(client))
        .send({ firstName: 'Léa', phoneNumber: client.phoneNumber.replace('+1', '') });
      expect(same.status).toBe(200);
      expect(same.body.user.firstName).toBe('Léa');
    });
  });

  describe('réservations vues par le client', () => {
    it('cache les données internes et le téléphone du déneigeur une fois le travail fini', async () => {
      const worker = await createTestWorker({ email: email('worker'), phoneNumber: '+15145550666' });
      const vehicle = await createTestVehicle(client._id);
      const done = await createTestReservation(client._id, vehicle._id, {
        status: 'completed', workerId: worker._id, completedAt: new Date(),
        payout: { status: 'paid', workerAmount: 22.5, platformFee: 7.5, stripeTransferId: 'tr_secret' },
      });
      const active = await createTestReservation(client._id, vehicle._id, {
        status: 'assigned', workerId: worker._id, departureTime: new Date(Date.now() + 5 * 3600000),
      });

      const detail = await request(app).get(`/api/reservations/${done._id}`).set(auth(client));
      expect(detail.status).toBe(200);
      expect(detail.body.reservation.payout).toBeUndefined();
      expect(detail.body.reservation.dispatch).toBeUndefined();
      expect(detail.body.reservation.workerId.firstName).toBeDefined();
      expect(detail.body.reservation.workerId.phoneNumber).toBeUndefined();

      const list = await request(app).get('/api/reservations').set(auth(client));
      const activeItem = list.body.reservations.find((r) => String(r._id) === String(active._id));
      expect(activeItem.workerId.phoneNumber).toBe(worker.phoneNumber);
      expect(list.body.reservations.every((r) => r.payout === undefined)).toBe(true);
    });
  });

  describe('notes', () => {
    it('compte une note une seule fois et recalcule la moyenne sur toutes les notes', async () => {
      const worker = await createTestWorker({ email: email('worker'), phoneNumber: '+15145550555' });
      await User.findByIdAndUpdate(worker._id, { 'workerProfile.averageRating': 4.3, 'workerProfile.totalRatingsCount': 7 });
      const vehicle = await createTestVehicle(client._id);
      await createTestReservation(client._id, vehicle._id, { status: 'completed', workerId: worker._id, completedAt: new Date(), rating: 4 });
      const job = await createTestReservation(client._id, vehicle._id, { status: 'completed', workerId: worker._id, completedAt: new Date() });

      const rate = () => request(app).post(`/api/reservations/${job._id}/rate`).set(auth(client)).send({ rating: 5 });
      const [a, b] = await Promise.all([rate(), rate()]);
      expect([a.status, b.status].sort()).toEqual([200, 400]);

      const saved = await User.findById(worker._id);
      expect(saved.workerProfile.totalRatingsCount).toBe(2);
      expect(saved.workerProfile.averageRating).toBe(4.5);
    });
  });
});
