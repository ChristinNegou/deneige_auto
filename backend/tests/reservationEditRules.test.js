const request = require('supertest');
const express = require('express');
const Reservation = require('../models/Reservation');
const Vehicle = require('../models/Vehicle');
const {
  createTestUser,
  createTestVehicle,
  createTestReservation,
  generateAuthToken,
} = require('./helpers');

jest.mock('stripe');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/reservations', require('../routes/reservations'));
  return app;
};

const hours = (h) => new Date(Date.now() + h * 3600 * 1000);

describe('Modification d’une réservation payée', () => {
  let app;
  let client;
  let vehicle;
  let reservation;
  let auth;

  beforeAll(() => {
    app = createApp();
  });

  beforeEach(async () => {
    client = await createTestUser();
    vehicle = await createTestVehicle(client._id);
    auth = { Authorization: `Bearer ${generateAuthToken(client)}` };
    reservation = await createTestReservation(client._id, vehicle._id, {
      status: 'pending', paymentStatus: 'paid', serviceOptions: ['windowScraping'],
      departureTime: hours(6), deadlineTime: hours(5.5),
    });
  });

  const edit = (body) => request(app).put(`/api/reservations/${reservation._id}`).set(auth).send(body);

  it('refuse de changer les options (prix payé)', async () => {
    const res = await edit({ serviceOptions: ['windowScraping', 'doorDeicing'] });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('PRICE_CHANGE_NOT_ALLOWED');
    expect((await Reservation.findById(reservation._id)).serviceOptions).toEqual(['windowScraping']);
  });

  it('accepte de changer l’heure sans toucher aux options', async () => {
    const res = await edit({ departureTime: hours(8).toISOString(), serviceOptions: ['windowScraping'] });
    expect(res.status).toBe(200);
  });

  it('refuse une heure qui chevauche une autre réservation du même véhicule', async () => {
    await createTestReservation(client._id, vehicle._id, {
      status: 'pending', paymentStatus: 'paid', departureTime: hours(12), deadlineTime: hours(11.5),
    });
    const res = await edit({ departureTime: hours(11).toISOString() });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('VEHICLE_ALREADY_BOOKED');
  });

  it('refuse un véhicule supprimé et une adresse invalide', async () => {
    const removed = await createTestVehicle(client._id, { licensePlate: 'ZZZ999' });
    await Vehicle.findByIdAndUpdate(removed._id, { isActive: false });
    const gone = await edit({ vehicleId: removed._id.toString() });
    expect(gone.status).toBe(400);
    expect(gone.body.code).toBe('VEHICLE_NOT_FOUND');

    const nowhere = await edit({ latitude: 0, longitude: 0, address: 'x' });
    expect(nowhere.status).toBe(400);
    expect(nowhere.body.code).toBe('INVALID_LOCATION');

    const moved = await edit({ latitude: 46.81, longitude: -71.21, address: 'Québec' });
    expect(moved.status).toBe(200);
    const saved = await Reservation.findById(reservation._id);
    expect(saved.location.coordinates).toEqual([-71.21, 46.81]);
  });
});
