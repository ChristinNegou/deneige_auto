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

    // Laval, a environ 12 km de l'adresse d'origine (Montreal)
    const moved = await edit({ latitude: 45.57, longitude: -73.69, address: 'Laval' });
    expect(moved.status).toBe(200);
    const saved = await Reservation.findById(reservation._id);
    expect(saved.location.coordinates).toEqual([-73.69, 45.57]);
  });

  it('refuse une adresse à plus de 20 km de l’adresse d’origine', async () => {
    // Ville de Quebec : environ 230 km de Montreal
    const res = await edit({ latitude: 46.81, longitude: -71.21, address: 'Québec' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('ADDRESS_TOO_FAR');
    expect(res.body.maxDistanceKm).toBe(20);
    const saved = await Reservation.findById(reservation._id);
    expect(saved.location.coordinates).toEqual([-73.5673, 45.5017]);
  });

  it('mesure toujours depuis l’adresse d’origine (pas de déplacements successifs)', async () => {
    // ~15 km a l'est, accepte
    const first = await edit({ latitude: 45.5017, longitude: -73.3753, address: 'Longueuil' });
    expect(first.status).toBe(200);
    // ~15 km plus loin encore : 30 km de l'origine, refuse
    const second = await edit({ latitude: 45.5017, longitude: -73.1833, address: 'Plus loin' });
    expect(second.status).toBe(400);
    expect(second.body.code).toBe('ADDRESS_TOO_FAR');
  });

  it('refuse une adresse proche mais dans une autre province (taxes payées)', async () => {
    const gatineau = await createTestReservation(client._id, vehicle._id, {
      status: 'pending', paymentStatus: 'paid',
      departureTime: hours(20), deadlineTime: hours(19.5),
      location: { type: 'Point', coordinates: [-75.7013, 45.4765], address: '25 Rue Laurier, Gatineau, Québec J8X 4C8' },
      pricing: { provinceCode: 'QC', taxRate: 0.14975, taxAmount: 3, serviceFee: 1, insuranceFee: 0.5, subtotal: 15 },
    });
    const res = await request(app).put(`/api/reservations/${gatineau._id}`).set(auth)
      .send({ latitude: 45.4215, longitude: -75.6972, address: '111 Wellington St, Ottawa, Ontario K1A 0A9' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PROVINCE_CHANGE_NOT_ALLOWED');
  });
});
