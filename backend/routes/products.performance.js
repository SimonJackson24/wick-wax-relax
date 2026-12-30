const express = require('express');
const { query } = require('../config/database');
const { body, param, validationResult } = require('express-validator');
const { cacheMiddleware, cacheKeys, invalidateCache } = require('../middleware/cache');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const databaseOptimizationService = require('../services/databaseOptimizationService');

const router = express.Router();

// Get all products with variants - WITH CACHE
router.get('/', cacheMiddleware(1800, cacheKeys.products), async (req, res) => {
  try {
    const { category, limit = 20, offset = 0 } = req.query;

    // Use optimized query with caching
    const result = await databaseOptimizationService.getProductsWithVariants({
      categoryId: category,
      limit: parseInt(limit),
      offset: parseInt(offset)
    });

    res.json(result);
  } catch (error) {
    console.error('Error fetching products:', error);
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});

// Get single product by ID - WITH CACHE
router.get('/:id', [
  param('id').isUUID()
], cacheMiddleware(3600, cacheKeys.productDetail), async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;

    const product = await query(`
      SELECT
        id,
        name,
        description,
        scent_profile,
        base_price,
        created_at
      FROM products
      WHERE id = ?
    `, [id]);

    if (product.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }

    // Get variants for the product
    const variants = await query(`
      SELECT
        id,
        sku,
        name,
        price,
        inventory_quantity,
        attributes
      FROM product_variants
      WHERE product_id = ?
    `, [id]);

    const result = { ...product.rows[0], variants: variants.rows };

    res.json(result);
  } catch (error) {
    console.error('Error fetching product:', error);
    res.status(500).json({ error: 'Failed to fetch product' });
  }
});

// Get products by category - WITH CACHE
router.get('/category/:categorySlug', cacheMiddleware(1800, (req) => `products:category:${req.params.categorySlug}`), async (req, res) => {
  try {
    const { categorySlug } = req.params;

    const products = await query(`
      SELECT
        p.id,
        p.name,
        p.description,
        p.scent_profile,
        p.base_price,
        p.created_at
      FROM products p
      INNER JOIN product_categories pc ON p.id = pc.product_id
      INNER JOIN categories c ON pc.category_id = c.id
      WHERE c.slug = ?
      ORDER BY p.created_at DESC
    `, [categorySlug]);

    // Get variants for each product
    for (let product of products.rows) {
      const variants = await query(`
        SELECT
          id,
          sku,
          name,
          price,
          inventory_quantity,
          attributes
        FROM product_variants
        WHERE product_id = ?
      `, [product.id]);

      product.variants = variants.rows;
    }

    res.json(products.rows);
  } catch (error) {
    console.error('Error fetching products by category:', error);
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});

// Get all categories - WITH CACHE
router.get('/categories/all', cacheMiddleware(3600, cacheKeys.categories), async (req, res) => {
  try {
    const result = await query(`
      SELECT
        id,
        name,
        slug,
        description,
        parent_id,
        display_order
      FROM categories
      ORDER BY display_order, name
    `);

    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching categories:', error);
    res.status(500).json({ error: 'Failed to fetch categories' });
  }
});

// Create product - INVALIDATE CACHE
// SECURITY: mutating route — admin-only (same gate as categories.js).
router.post('/', authenticateToken, requireAdmin, async (req, res) => {
  try {
    // Product creation logic here...

    // Invalidate related caches
    await invalidateCache.product('new-product-id');

    res.status(201).json({ message: 'Product created successfully' });
  } catch (error) {
    console.error('Error creating product:', error);
    res.status(500).json({ error: 'Failed to create product' });
  }
});

// Update product - INVALIDATE CACHE
// SECURITY: mutating route — admin-only (same gate as categories.js).
router.put('/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    // Product update logic here...

    // Invalidate related caches
    await invalidateCache.product(id);

    res.json({ message: 'Product updated successfully' });
  } catch (error) {
    console.error('Error updating product:', error);
    res.status(500).json({ error: 'Failed to update product' });
  }
});

module.exports = router;