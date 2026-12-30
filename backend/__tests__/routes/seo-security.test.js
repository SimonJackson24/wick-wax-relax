const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const seoRouter = require('../../routes/seo');
const seoService = require('../../services/seoService');

// Mount the SEO router directly (without the server's adminMfaGate/CSRF
// layers) so these tests exercise the router's own validation and auth.
// None of the tested handlers touch the database.
const app = express();
app.use(express.json());
app.use('/api/seo', seoRouter);

describe('SEO route input validation', () => {
  let adminAuth;
  let originalSettings;

  beforeAll(() => {
    // Signed with the test JWT_SECRET configured by jest.setup.js.
    adminAuth = 'Bearer ' + jwt.sign(
      { userId: 1, email: 'admin@test.com', isAdmin: true },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '15m' }
    );
    originalSettings = {
      siteName: seoService.siteName,
      siteDescription: seoService.siteDescription,
      baseUrl: seoService.baseUrl
    };
  });

  afterEach(() => {
    // PUT /settings mutates the service singleton — restore it.
    Object.assign(seoService, originalSettings);
  });

  describe('GET /meta/:pageType', () => {
    test('rejects a pageType outside the whitelist (validated on params)', async () => {
      // Before the fix the isIn check ran on the query string, so any
      // unvalidated page type reached seoService on this route.
      const response = await request(app)
        .get('/api/seo/meta/evil-page')
        .expect(400);

      expect(response.body).toHaveProperty('errors');
    });

    test('accepts a whitelisted pageType', async () => {
      await request(app)
        .get('/api/seo/meta/home')
        .expect(200);
    });
  });

  describe('POST /analyze', () => {
    test('rejects a missing or non-URL body url', async () => {
      await request(app)
        .post('/api/seo/analyze')
        .set('Authorization', adminAuth)
        .send({ url: 'not a url' })
        .expect(400);
    });

    test('rejects a URL pointing at a private/internal host', async () => {
      for (const url of [
        'http://127.0.0.1/admin',
        'http://10.0.0.1/internal',
        'http://192.168.1.1/router',
        'http://169.254.169.254/latest/meta-data/',
        'http://localhost:3000/x'
      ]) {
        await request(app)
          .post('/api/seo/analyze')
          .set('Authorization', adminAuth)
          .send({ url })
          .expect(400);
      }
    });

    test('accepts a public URL', async () => {
      await request(app)
        .post('/api/seo/analyze')
        .set('Authorization', adminAuth)
        .send({ url: 'https://example.com/page' })
        .expect(200);
    });
  });

  describe('POST /duplicate-check', () => {
    test('rejects non-string body content', async () => {
      await request(app)
        .post('/api/seo/duplicate-check')
        .set('Authorization', adminAuth)
        .send({ content: 123 })
        .expect(400);
    });

    test('rejects an out-of-range threshold', async () => {
      await request(app)
        .post('/api/seo/duplicate-check')
        .set('Authorization', adminAuth)
        .send({ content: 'some text', threshold: 5 })
        .expect(400);
    });

    test('accepts valid body values', async () => {
      await request(app)
        .post('/api/seo/duplicate-check')
        .set('Authorization', adminAuth)
        .send({ content: 'some original text', threshold: 0.5 })
        .expect(200);
    });
  });

  describe('POST /generate-slug', () => {
    test('rejects non-string body text', async () => {
      await request(app)
        .post('/api/seo/generate-slug')
        .send({ text: 123 })
        .expect(400);
    });

    test('rejects oversized body text', async () => {
      await request(app)
        .post('/api/seo/generate-slug')
        .send({ text: 'a'.repeat(201) })
        .expect(400);
    });

    test('accepts valid body text', async () => {
      const response = await request(app)
        .post('/api/seo/generate-slug')
        .send({ text: 'Hello World' })
        .expect(200);

      expect(response.body).toHaveProperty('slug', 'hello-world');
    });
  });

  describe('POST /recommendations', () => {
    test('rejects non-string content.title (type confusion)', async () => {
      await request(app)
        .post('/api/seo/recommendations')
        .set('Authorization', adminAuth)
        .send({ content: { title: 123 } })
        .expect(400);
    });

    test('rejects non-array content.keywords', async () => {
      await request(app)
        .post('/api/seo/recommendations')
        .set('Authorization', adminAuth)
        .send({ content: { keywords: 'not-an-array' } })
        .expect(400);
    });

    test('accepts valid content', async () => {
      await request(app)
        .post('/api/seo/recommendations')
        .set('Authorization', adminAuth)
        .send({
          content: {
            title: 'x'.repeat(70),
            description: 'y'.repeat(170),
            content: 'z'.repeat(400),
            keywords: ['candles'],
            image: '/images/hero.svg'
          }
        })
        .expect(200);
    });
  });

  describe('POST /bulk-analysis', () => {
    test('rejects non-array urls', async () => {
      await request(app)
        .post('/api/seo/bulk-analysis')
        .set('Authorization', adminAuth)
        .send({ urls: 'https://example.com' })
        .expect(400);
    });

    test('rejects private/internal URLs in the array', async () => {
      await request(app)
        .post('/api/seo/bulk-analysis')
        .set('Authorization', adminAuth)
        .send({ urls: ['http://192.168.1.1/admin'] })
        .expect(400);
    });

    test('accepts valid public URLs', async () => {
      await request(app)
        .post('/api/seo/bulk-analysis')
        .set('Authorization', adminAuth)
        .send({ urls: ['https://example.com/a', 'https://example.com/b'] })
        .expect(200);
    });
  });

  describe('PUT /settings', () => {
    test('rejects non-string siteName', async () => {
      await request(app)
        .put('/api/seo/settings')
        .set('Authorization', adminAuth)
        .send({ siteName: 123 })
        .expect(400);
    });

    test('rejects oversized siteName', async () => {
      await request(app)
        .put('/api/seo/settings')
        .set('Authorization', adminAuth)
        .send({ siteName: 'x'.repeat(101) })
        .expect(400);
    });

    test('rejects a non-URL baseUrl', async () => {
      await request(app)
        .put('/api/seo/settings')
        .set('Authorization', adminAuth)
        .send({ baseUrl: 'not a url' })
        .expect(400);
    });

    test('accepts valid settings', async () => {
      await request(app)
        .put('/api/seo/settings')
        .set('Authorization', adminAuth)
        .send({ siteName: 'Valid Name', baseUrl: 'https://example.com' })
        .expect(200);
    });
  });
});
