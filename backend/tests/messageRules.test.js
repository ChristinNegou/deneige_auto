const request = require('supertest');
const express = require('express');
const Message = require('../models/Message');
const Reservation = require('../models/Reservation');
const {
  createTestUser,
  createTestWorker,
  createTestVehicle,
  createTestReservation,
  generateAuthToken,
} = require('./helpers');

jest.mock('stripe');

// Socket.IO factice : on note a qui chaque evenement est envoye
const emitted = [];
const fakeIo = {
  to(rooms) {
    const targets = [].concat(rooms);
    const chain = {
      to(more) { targets.push(...[].concat(more)); return chain; },
      emit(event, payload) { emitted.push({ event, targets: [...targets], payload }); },
    };
    return chain;
  },
  in(room) {
    return { socketsLeave: (left) => emitted.push({ event: 'leave', targets: [room], left }) };
  },
};

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.set('io', fakeIo);
  app.use('/api/messages', require('../routes/messages'));
  app.use('/api/reservations', require('../routes/reservations'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@messages-rules.example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });

describe('Messages', () => {
  let app;
  let client;
  let worker;
  let vehicle;

  beforeAll(() => {
    app = createApp();
  });

  beforeEach(async () => {
    emitted.length = 0;
    client = await createTestUser({ email: email('client') });
    worker = await createTestWorker({ email: email('worker') });
    vehicle = await createTestVehicle(client._id);
  });

  const send = (user, reservation, body) => request(app)
    .post(`/api/messages/${reservation._id}`)
    .set(auth(user))
    .send(body);

  it('envoie le message en temps réel aux deux parties seulement', async () => {
    const job = await createTestReservation(client._id, vehicle._id, { status: 'assigned', workerId: worker._id, assignedAt: new Date() });

    const res = await send(client, job, { content: 'La voiture est derrière le bâtiment.' });
    expect(res.status).toBe(201);

    const events = emitted.filter((e) => e.event === 'message:new');
    expect(events).toHaveLength(1);
    expect(events[0].targets.sort()).toEqual([`user:${client._id}`, `user:${worker._id}`].sort());
    expect(events[0].payload.reservationId).toBe(String(job._id));
  });

  it('n’accepte que du texte', async () => {
    const job = await createTestReservation(client._id, vehicle._id, { status: 'assigned', workerId: worker._id, assignedAt: new Date() });

    const image = await send(client, job, { messageType: 'image', imageUrl: 'https://evil.test/x.jpg' });
    expect(image.status).toBe(400);
    const location = await send(client, job, { messageType: 'location', location: { latitude: 'x' } });
    expect(location.status).toBe(400);
    expect(await Message.countDocuments({ reservationId: job._id })).toBe(0);
  });

  it('après un désistement : l’ancien déneigeur sort du chat, le nouveau ne voit pas l’ancien échange', async () => {
    const assignedAt = new Date(Date.now() - 60 * 60 * 1000);
    const job = await createTestReservation(client._id, vehicle._id, {
      status: 'assigned', workerId: worker._id, assignedAt, paymentStatus: 'paid',
      deadlineTime: new Date(Date.now() + 3 * 60 * 60 * 1000),
    });
    await send(client, job, { content: 'Code de la porte : 1234' });

    const cancel = await request(app)
      .patch(`/api/reservations/${job._id}/cancel-by-worker`)
      .set(auth(worker))
      .send({ reasonCode: 'vehicle_breakdown', reason: 'Panne' });
    expect(cancel.status).toBe(200);
    expect(emitted.some((e) => e.event === 'leave' && e.targets[0] === `user:${worker._id}`
      && e.left === `reservation:${job._id}`)).toBe(true);

    // Un autre deneigeur reprend la reservation
    const next = await createTestWorker({ email: email('next') });
    await Reservation.findByIdAndUpdate(job._id, { status: 'assigned', workerId: next._id, assignedAt: new Date() });

    const forNext = await request(app).get(`/api/messages/${job._id}`).set(auth(next));
    expect(forNext.status).toBe(200);
    expect(forNext.body.messages).toHaveLength(0);
    const unread = await request(app).get(`/api/messages/${job._id}/unread`).set(auth(next));
    expect(unread.body.unreadCount).toBe(0);

    // Le client garde tout son historique ; l'ancien deneigeur n'a plus acces
    const forClient = await request(app).get(`/api/messages/${job._id}`).set(auth(client));
    expect(forClient.body.messages).toHaveLength(1);
    const forOld = await request(app).get(`/api/messages/${job._id}`).set(auth(worker));
    expect(forOld.status).toBe(403);
  });

  it('renvoie la photo de l’expéditeur', async () => {
    const job = await createTestReservation(client._id, vehicle._id, { status: 'assigned', workerId: worker._id, assignedAt: new Date() });
    await client.updateOne({ photoUrl: 'https://res.cloudinary.com/test/image/upload/a.jpg' });

    const res = await send(client, job, { content: 'Bonjour !' });
    expect(res.body.message.senderId.photoUrl).toBe('https://res.cloudinary.com/test/image/upload/a.jpg');
  });
});
