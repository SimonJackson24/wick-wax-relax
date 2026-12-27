const request = require('supertest');
const { query } = require('../../config/database');
const jwt = require('jsonwebtoken');
const app = require('../../server');

// Roadmap 1.63 — Product Q&A. The PDP component (frontend/components/
// ProductQa.js) calls GET/POST /api/products/:id/questions; these routes
// must exist and behave: public read, authed ask, staff-only answer.
describe('Product Q&A Routes', () => {
  let productId;
  let userId;
  let token;

  const makeToken = (isAdmin = false) =>
    jwt.sign({ userId, isAdmin, email: 'qa-test@example.com' }, process.env.JWT_SECRET, { expiresIn: '1h' });

  beforeAll(async () => {
    // A test user to ask as.
    const userResult = await query(`
      INSERT INTO users (email, password_hash, first_name, last_name)
      VALUES ('qa-test@example.com', 'not-a-real-hash', 'QA', 'Tester')
      ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
      RETURNING id
    `);
    userId = userResult.rows[0].id;
    token = makeToken(false);

    // An ACTIVE product to ask about.
    const productResult = await query(`
      INSERT INTO products (name, scent_profile, base_price, status)
      VALUES ('QA Test Candle', '{}', 10.00, 'ACTIVE')
      RETURNING id
    `);
    productId = productResult.rows[0].id;
  });

  afterAll(async () => {
    await query('DELETE FROM product_questions WHERE product_id = ?', [productId]);
    await query('DELETE FROM products WHERE id = ?', [productId]);
    await query('DELETE FROM users WHERE id = ?', [userId]);
  });

  describe('GET /api/products/:id/questions', () => {
    it('returns an empty list for a product with no questions', async () => {
      const response = await request(app)
        .get(`/api/products/${productId}/questions`)
        .expect(200);
      expect(response.body.questions).toEqual([]);
    });

    it('rejects a non-UUID product id', async () => {
      await request(app)
        .get('/api/products/not-a-uuid/questions')
        .expect(400);
    });
  });

  describe('POST /api/products/:id/questions', () => {
    it('rejects unauthenticated questions with 401', async () => {
      await request(app)
        .post(`/api/products/${productId}/questions`)
        .send({ question: 'How long does it burn?' })
        .expect(401);
    });

    it('rejects questions shorter than 5 characters', async () => {
      await request(app)
        .post(`/api/products/${productId}/questions`)
        .set('Authorization', `Bearer ${token}`)
        .send({ question: 'hi' })
        .expect(400);
    });

    it('posts a question for a logged-in shopper and shows it publicly', async () => {
      const created = await request(app)
        .post(`/api/products/${productId}/questions`)
        .set('Authorization', `Bearer ${token}`)
        .send({ question: 'How long does the scent last?' })
        .expect(201);

      expect(created.body).toHaveProperty('id');
      expect(created.body.question).toBe('How long does the scent last?');
      expect(created.body.answers).toEqual([]);

      const listed = await request(app)
        .get(`/api/products/${productId}/questions`)
        .expect(200);
      expect(listed.body.questions).toHaveLength(1);
      expect(listed.body.questions[0].id).toBe(created.body.id);
    });
  });

  describe('POST /api/products/:id/questions/:questionId/answers', () => {
    let questionId;

    beforeEach(async () => {
      const created = await request(app)
        .post(`/api/products/${productId}/questions`)
        .set('Authorization', `Bearer ${token}`)
        .send({ question: 'Is this vegan?' })
        .expect(201);
      questionId = created.body.id;
    });

    it('rejects answers from non-staff with 403', async () => {
      await request(app)
        .post(`/api/products/${productId}/questions/${questionId}/answers`)
        .set('Authorization', `Bearer ${token}`)
        .send({ answer: 'Yes, 100% vegan.' })
        .expect(403);
    });

    it('accepts a staff answer and badges it as staff', async () => {
      const staffToken = makeToken(true);
      const response = await request(app)
        .post(`/api/products/${productId}/questions/${questionId}/answers`)
        .set('Authorization', `Bearer ${staffToken}`)
        .send({ answer: 'Yes, 100% vegan.' })
        .expect(201);

      expect(response.body.isStaff).toBe(true);
      expect(response.body.answer).toBe('Yes, 100% vegan.');

      const listed = await request(app)
        .get(`/api/products/${productId}/questions`)
        .expect(200);
      const question = listed.body.questions.find((q) => q.id === questionId);
      expect(question.answers).toHaveLength(1);
      expect(question.answers[0].isStaff).toBe(true);
    });
  });
});
