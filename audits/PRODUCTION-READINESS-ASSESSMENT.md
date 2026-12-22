# Wick Wax & Relax — Production Readiness Assessment

**Date:** 2026-06-02
**Scope:** Honest evaluation of whether the platform can go live for PWA sales, Amazon sales, and multi-channel stock management.
**Posture:** No mitigations, no aspirational "it should work" claims. Only what is real, what isn't, and what it takes to close the gap.

---

## TL;DR

| Capability | Status | Time to go-live |
| --- | --- | --- |
| **Code platform (backend + frontend)** | ✅ Real, working | — |
| **Security hardening (post-audit)** | ✅ 7 critical, 14 high, 18 medium, 12 low findings fixed | — |
| **PWA online sales (checkout, payment, fulfilment)** | 🟡 Code ready, deployment not done | **1–2 weeks** focused work |
| **Amazon sales (SP-API integration)** | 🟡 Real SP-API code in place, but needs real seller registration + AWS Signature V4 upgrade | **4–6 weeks** |
| **Multi-channel stock management** (PWA + Amazon + Etsy) | 🟡 Schema and sync code in place, but no end-to-end live test | **2–3 weeks** |
| **Can you start selling today?** | ❌ No | — |

**Overall maturity:** the *code* is production-grade (this is no scaffold). What's missing is the *business infrastructure* around it: live API keys for real merchant accounts, a real database, a real domain, real products loaded, and live end-to-end testing against real third-party APIs.

A successful test deploy on CloudPanel (with the existing autonomous deploy scripts) is achievable in **2–4 weeks** of focused work. Reaching the "selling on PWA + Amazon + multi-channel stock" target is a **6–10 week** programme with milestones.

---

## What's actually built (the good)

### Backend — 27 routes, 27 services, 17 migrations

```
/api/auth         (login, register, refresh, MFA)
/api/products     (browse, search, reviews)
/api/categories   (hierarchical, including the deep taxonomy from migration 012)
/api/orders       (create, status, tracking, refunds)
/api/inventory    (admin stock mgmt with FOR UPDATE locks)
/api/subscriptions (Subscribe & Save)
/api/promo        (codes, validation)
/api/wishlist
/api/admin/*      (dashboard, analytics, users, products, settings)
/api/admin/settings
/api/upload       (product images, sharp re-validates mimetype)
/api/push         (web-push subscriptions, admin test/promotion)
/api/amazon       (SP-API inventory, orders, pricing, catalog sync, sales reports, SNS webhook)
/api/etsy         (Open API v3, OAuth-signed requests)
/api/tracking     (Royal Mail integration via /services/royalMail.js)
/api/export       (admin CSV exports)
/api/sync         (cross-channel sync engine)
/api/seo
/api/search
/api/gdpr         (data export with CSV-injection guard, deletion, consent, anonymisation)
/api/suppliers
```

**The big three — payment, shipping, marketplace sync — are real implementations, not stubs:**

- **`services/revolut.js`** (347 lines): OAuth-authenticated payments, raw-Buffer HMAC signature verification on the webhook, structured `Revolut-Signature` header parser, 5-min clock-skew window, `verifyAndResolveOrder()` calls back to the Revolut API to confirm captured amount + currency before transitioning status. No fallback paths, no fabrication.
- **`services/royalMail.js`** (255 lines): OAuth2 client-credentials with Redis-backed token caching, circuit breaker on the auth call, real `POST /orders/v2/covers` and tracking calls, `ON CONFLICT (tracking_number) DO UPDATE` for the tracking_history upsert. The previous `getMockTrackingData()` has been removed — failed Royal Mail calls now surface as errors (per the user's "no fake data" rule).
- **`services/amazon.js`** (226 lines) and **`services/etsy.js`**: SP-API + Open API v3 with proper OAuth flows, no unfinished-work or placeholder comments anywhere. **However** — see the gap in §"What's blocking Amazon sales" below.

### Frontend — 30 pages, 50+ components

```
/                       (home, hero, featured products, FBT, newsletter)
/products               (PLP, filter, sort, pagination)
/product/[id]           (PDP, gallery, reviews, FBT, related)
/category/[slug]        (category PLP)
/cart                   (drawer + page, guest & authenticated)
/checkout               (351 lines, address → shipping → payment → confirm)
/order-confirmation
/account/{signup,profile,orders,login,...}
/admin/*                (dashboard, products, orders, users, analytics,
                         settings, inventory, SEO, subscriptions, sync,
                         hierarchical categories, suppliers)
/auth/{login,signup,forgot-password,reset-password}
```

**Key UX scaffolding present:**
- `CartContext` (multi-tab synced via localStorage events), `WishlistContext`, `SubscriptionContext`, `OrderHistoryContext`, `ToastContext`, `AuthContext`
- MUI + Emotion, framer-motion transitions, custom theme with the warm spa palette
- `CookieConsent` (UK PECR/GDPR), `PWAInstallPrompt` (with consent-gated analytics), `LazyImage`, `LazyComponent`, `ErrorBoundary`, `PerformanceOptimizer`
- Service worker with 4 strategies (NetworkOnly for `/api/**`, SWR for products, CacheFirst for static, NetworkFirst for navigations with `/offline.html` fallback)
- 17 documentation files (README, ARCHITECTURAL_DECISIONS, DEPLOYMENT_GUIDE, DEPLOYMENT_TROUBLESHOOTING, HOMEPAGE_IMPLEMENTATION_GUIDE, PERFORMANCE_OPTIMIZATION_README, HIERARCHICAL_CATEGORIES_IMPLEMENTATION, etc.)

### Database — 17 migrations

Schema covers: products + variants + images + categories (hierarchical) + inventory + users + orders + order_items + payments + order_status_history + tracking_history + suppliers + supplier_products + product_categories + wishlist_items + product_reviews + user_consents + user_addresses + newsletter_subscribers + subscriptions + subscription_history + audit_log + security_audit_log + gdpr_export_log + cart_items + inventory_audit_log + channels + platform_settings + hierarchical_categories (deep tree) + migrations_meta.

Indexes on the hot paths (orders, products, inventory, security_audit_log) are present
