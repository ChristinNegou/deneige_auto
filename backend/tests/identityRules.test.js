const request = require('supertest');
const express = require('express');
const User = require('../models/User');
const { createTestWorker, createTestAdmin, generateAuthToken } = require('./helpers');

jest.mock('stripe');
jest.mock('axios', () => ({ get: jest.fn() }));
const axios = require('axios');
jest.mock('../config/cloudinary', () => ({
  ...jest.requireActual('../config/cloudinary'),
  documentUrl: (doc) => doc?.url || null,
}));
jest.mock('../services/claudeModel', () => ({
  createMessage: jest.fn(),
  textOf: (response) => response.text,
  getModel: () => 'test-model',
}));
const { createMessage } = require('../services/claudeModel');
const service = require('../services/identityVerificationService');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', require('../routes/auth'));
  app.use('/api/admin', require('../routes/admin'));
  return app;
};

let seq = 0;
const email = (p) => `${p}${++seq}@identity-rules.example.com`;
const auth = (user) => ({ Authorization: `Bearer ${generateAuthToken(user)}` });
const inDays = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

/** Reponse de l'IA (JSON) avec des valeurs par defaut "tout va bien". */
const aiSays = (overrides = {}) => createMessage.mockResolvedValueOnce({
  text: JSON.stringify({
    documentType: 'permis_conduire',
    documentAuthenticity: { score: 95, isValid: true, issues: [] },
    extractedInfo: { fullName: 'Marie Tremblay', expiryDate: inDays(900) },
    nameMatch: { matches: true },
    faceMatch: { score: 95, samePerson: true, confidence: 'high' },
    liveness: { score: 95, isRealPerson: true, issues: [] },
    overallScore: 92,
    recommendation: 'approve',
    summary: 'Pièce valide, même personne.',
    ...overrides,
  }),
});

describe('Vérification d’identité', () => {
  let app;
  let worker;
  const OLD = { ...process.env };

  beforeAll(() => {
    app = createApp();
  });

  beforeEach(async () => {
    process.env.IDENTITY_VERIFICATION_ENABLED = 'true';
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    createMessage.mockReset();
    // resetMocks (jest.config) efface les reponses simulees avant chaque test
    axios.get.mockResolvedValue({ data: Buffer.from('img'), headers: { 'content-type': 'image/jpeg' } });
    worker = await createTestWorker({ email: email('worker'), firstName: 'Marie', lastName: 'Tremblay' });
    await User.findByIdAndUpdate(worker._id, {
      'workerProfile.identityVerification': {
        status: 'pending',
        submittedAt: new Date(),
        attemptsCount: 1,
        documents: {
          idFront: { url: 'https://res.cloudinary.com/test/id.jpg' },
          selfie: { url: 'https://res.cloudinary.com/test/selfie.jpg' },
        },
      },
    });
  });

  afterAll(() => {
    process.env = OLD;
  });

  const verificationOf = async () => (await User.findById(worker._id)).workerProfile.identityVerification;

  it('approuve seule un dossier sûr, au plus tard jusqu’à l’expiration de la pièce', async () => {
    aiSays({ extractedInfo: { fullName: 'Marie Tremblay', expiryDate: inDays(60) } });
    await service.analyzeIdentityDocuments(worker._id);

    const v = await verificationOf();
    expect(v.status).toBe('approved');
    const days = (new Date(v.expiresAt) - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(59);
    expect(days).toBeLessThan(62);
  });

  it('ne refuse jamais seule : un refus de l’IA va en révision', async () => {
    aiSays({ recommendation: 'reject', overallScore: 20, summary: 'Visages différents.' });
    await service.analyzeIdentityDocuments(worker._id);

    const v = await verificationOf();
    expect(v.status).toBe('pending');
    expect(v.aiAnalysis.recommendation).toBe('reject');
  });

  it('envoie en révision un nom différent du compte, ou une pièce expirée', async () => {
    aiSays({ nameMatch: { matches: false }, extractedInfo: { fullName: 'Julie Roy', expiryDate: inDays(900) } });
    await service.analyzeIdentityDocuments(worker._id);
    let v = await verificationOf();
    expect(v.status).toBe('pending');
    expect(v.aiAnalysis).toMatchObject({ nameMatches: false, accountName: 'Marie Tremblay' });

    aiSays({ extractedInfo: { fullName: 'Marie Tremblay', expiryDate: inDays(-10) } });
    await service.analyzeIdentityDocuments(worker._id);
    v = await verificationOf();
    expect(v.status).toBe('pending');
    expect(v.aiAnalysis.documentExpired).toBe(true);

    // Le nom du compte est donne a l'IA
    const prompt = createMessage.mock.calls[0][1].messages[0].content.at(-1).text;
    expect(prompt).toContain('Marie Tremblay');
  });

  it('n’écrase pas une décision de l’admin prise pendant l’analyse', async () => {
    createMessage.mockImplementationOnce(async () => {
      // L'admin refuse pendant que l'IA travaille
      await User.findByIdAndUpdate(worker._id, { 'workerProfile.identityVerification.status': 'rejected' });
      return { text: JSON.stringify({ recommendation: 'approve', overallScore: 95, nameMatch: { matches: true }, extractedInfo: { expiryDate: inDays(900) } }) };
    });

    const result = await service.analyzeIdentityDocuments(worker._id);
    expect(result.status).toBe('unchanged');
    expect((await verificationOf()).status).toBe('rejected');
  });

  it('bloque le changement de nom d’un déneigeur vérifié', async () => {
    await User.findByIdAndUpdate(worker._id, { 'workerProfile.identityVerification.status': 'approved' });

    const res = await request(app).put('/api/auth/update-profile').set(auth(worker)).send({ firstName: 'Julie' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('NAME_LOCKED');

    const same = await request(app).put('/api/auth/update-profile').set(auth(worker)).send({ firstName: 'Marie', lastName: 'Tremblay' });
    expect(same.status).toBe(200);
  });

  it('l’admin qui approuve limite la vérification à l’expiration de la pièce', async () => {
    const admin = await createTestAdmin({ email: email('admin') });
    await User.findByIdAndUpdate(worker._id, {
      'workerProfile.identityVerification.aiAnalysis': { extractedData: { expiryDate: inDays(30) } },
    });

    const res = await request(app)
      .post(`/api/admin/verifications/${worker._id}/decision`)
      .set(auth(admin))
      .send({ decision: 'approved' });
    expect(res.status).toBe(200);
    const days = (new Date((await verificationOf()).expiresAt) - Date.now()) / 86400000;
    expect(days).toBeLessThan(32);
  });
});
