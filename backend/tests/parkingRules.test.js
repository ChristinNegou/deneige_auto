const request = require('supertest');
const express = require('express');
const Reservation = require('../models/Reservation');
const {
  createTestUser,
  createTestVehicle,
  createTestReservation,
  generateAuthToken,
  generateObjectId,
} = require('./helpers');
const { parseParkingLocation } = require('../utils/parkingLocation');

jest.mock('stripe');
const stripe = require('stripe')();

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/reservations', require('../routes/reservations'));
  return app;
};

describe('Emplacement du véhicule', () => {
  describe('lecture des formats de l’app', () => {
    it('accepte un numéro ou une description, nettoyés', () => {
      expect(parseParkingLocation({ parkingSpotId: 'manual- A12 ' })).toEqual({ parkingSpotNumber: 'A12', customLocation: null });
      expect(parseParkingLocation({ parkingSpotId: 'custom-Devant le garage' })).toEqual({ parkingSpotNumber: null, customLocation: 'Devant le garage' });
      expect(parseParkingLocation({ parkingSpotId: 'manual', parkingSpotNumber: 'B3' })).toEqual({ parkingSpotNumber: 'B3', customLocation: null });
      expect(parseParkingLocation({ customLocation: 'Rue Principale' })).toEqual({ parkingSpotNumber: null, customLocation: 'Rue Principale' });
      expect(parseParkingLocation({})).toBeNull();
    });

    it('refuse une place du catalogue, un emplacement vide ou trop long', () => {
      expect(parseParkingLocation({ parkingSpotId: generateObjectId().toString() }).error.code).toBe('PARKING_SPOT_UNSUPPORTED');
      expect(parseParkingLocation({ parkingSpotId: 'manual-  ' }).error.code).toBe('LOCATION_REQUIRED');
      expect(parseParkingLocation({ parkingSpotId: `manual-${'9'.repeat(21)}` }).error.code).toBe('LOCATION_TOO_LONG');
      expect(parseParkingLocation({ parkingSpotId: `custom-${'x'.repeat(201)}` }).error.code).toBe('LOCATION_TOO_LONG');
      expect(parseParkingLocation({ parkingSpotNumber: { $gt: '' } }).error.code).toBe('INVALID_LOCATION');
    });
  });

  describe('routes', () => {
    let app;
    let client;
    let vehicle;
    let auth;

    beforeAll(() => {
      app = createApp();
    });

    beforeEach(async () => {
      client = await createTestUser();
      vehicle = await createTestVehicle(client._id);
      auth = { Authorization: `Bearer ${generateAuthToken(client)}` };
      stripe.paymentIntents.retrieve.mockResolvedValue({
        id: 'pi_parking', status: 'succeeded', amount_received: 3000,
        metadata: { userId: client._id.toString() },
      });
      stripe.refunds.create.mockResolvedValue({ id: 're_parking', status: 'succeeded' });
    });

    const book = (place) => request(app).post('/api/reservations').set(auth).send({
      paymentIntentId: 'pi_parking',
      vehicleId: vehicle._id.toString(),
      departureTime: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
      totalPrice: 30,
      paymentMethod: 'card',
      latitude: 45.5017,
      longitude: -73.5673,
      ...place,
    });

    it('enregistre le numéro de place tapé', async () => {
      const res = await book({ parkingSpotId: 'manual-a12' });
      expect(res.status).toBe(201);
      const saved = await Reservation.findOne({ paymentIntentId: 'pi_parking' });
      expect(saved.parkingSpotNumber).toBe('A12');
      expect(saved.parkingSpot).toBeNull();
    });

    it('refuse une place du catalogue ou un numéro vide, et rembourse', async () => {
      const catalog = await book({ parkingSpotId: generateObjectId().toString() });
      expect(catalog.status).toBe(400);
      expect(catalog.body.code).toBe('PARKING_SPOT_UNSUPPORTED');
      expect(catalog.body.refunded).toBe(true);

      const empty = await book({ parkingSpotId: 'manual-' });
      expect(empty.status).toBe(400);
      expect(empty.body.code).toBe('LOCATION_REQUIRED');
      expect(await Reservation.countDocuments({ paymentIntentId: 'pi_parking' })).toBe(0);
    });

    it('modification : change le numéro, refuse le catalogue et les formats inconnus', async () => {
      const reservation = await createTestReservation(client._id, vehicle._id, {
        status: 'pending', parkingSpotNumber: 'A1', customLocation: null,
        departureTime: new Date(Date.now() + 5 * 60 * 60 * 1000),
        deadlineTime: new Date(Date.now() + 4.5 * 60 * 60 * 1000),
      });
      const edit = (body) => request(app).put(`/api/reservations/${reservation._id}`).set(auth).send(body);

      const ok = await edit({ parkingSpotId: 'manual-B7' });
      expect(ok.status).toBe(200);
      expect((await Reservation.findById(reservation._id)).parkingSpotNumber).toBe('B7');

      const catalog = await edit({ parkingSpotId: generateObjectId().toString() });
      expect(catalog.status).toBe(400);
      expect(catalog.body.code).toBe('PARKING_SPOT_UNSUPPORTED');

      const unknown = await edit({ parkingSpotId: 'abc' });
      expect(unknown.status).toBe(400);
      expect((await Reservation.findById(reservation._id)).parkingSpotNumber).toBe('B7');
    });
  });
});
