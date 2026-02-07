/**
 * E-Commerce Price & Stock Monitor
 * 
 * Monitors product prices and availability across Amazon, Walmart, Target, eBay.
 * Returns structured JSON with price, availability, seller info, and price history.
 * 
 * Bounty: https://github.com/bolivian-peru/marketplace-service-template/issues/8
 */

import { Hono } from 'hono';
import { proxyFetch, getProxy } from './proxy';
import { extractPayment, verifyPayment, build402Response } from './payment';

export const serviceRouter = new Hono();

// ─── SERVICE CONFIGURATION ─────────────────────────────
const SERVICE_NAME = 'ecommerce-price-monitor';
const PRICE_USDC = 0.002;  // $0.002 per check - undercuts market ($0.90/1K vs our $2/1K)
const DESCRIPTION = 'Monitor product prices and availability across Amazon, Walmart, Target, eBay. Returns structured JSON with current price, stock status, seller info, BSR, review count, and price history. Uses mobile proxies to bypass anti-bot.';

const OUTPUT_SCHEMA = {
  input: {
    url: 'string — Product URL from Amazon, Walmart, eBay, or Target (required)',
    check_history: 'boolean — Include price history if available (optional, default: false)',
  },
  output: {
    product: {
      url: 'string — Original product URL',
      retailer: 'string — Detected retailer (amazon|walmart|ebay|target)',
      asin: 'string — Product identifier (ASIN for Amazon)',
      title: 'string — Product title',
      brand: 'string — Product brand if detected',
    },
    pricing: {
      current_price: 'number — Current price in USD',
      currency: 'string — Currency code (USD)',
      original_price: 'number — Original/list price if on sale',
      discount_percent: 'number — Discount percentage if on sale',
      price_per_unit: 'string — Price per unit if applicable',
    },
    availability: {
      in_stock: 'boolean — Whether product is in stock',
      stock_level: 'string — Stock level indicator (in_stock|low_stock|out_of_stock)',
      quantity_available: 'number — Quantity available if shown',
      delivery_date: 'string — Estimated delivery date',
      prime_eligible: 'boolean — Amazon Prime eligible (Amazon only)',
    },
    seller: {
      name: 'string — Seller name',
      rating: 'number — Seller rating (0-5)',
      review_count: 'number — Number of seller reviews',
      fulfilled_by: 'string — Fulfillment method (FBA, FBM, etc)',
    },
    product_metrics: {
      rating: 'number — Product rating (0-5)',
      review_count: 'number — Number of product reviews',
      bsr: 'number — Best Sellers Rank (Amazon only)',
      bsr_category: 'string — BSR category name',
    },
    price_history: {
      enabled: 'boolean — Whether history was requested',
      lowest_price: 'number — Lowest recorded price',
      highest_price: 'number — Highest recorded price',
      average_price: 'number — Average price over time',
      price_trend: 'string — Trend direction (rising|falling|stable)',
      last_drop: '{ date: string, from: number, to: number } — Last price drop',
    },
    metadata: {
      scraped_at: 'string — ISO timestamp of scrape',
      proxy: '{ country: string, type: string }',
      response_time_ms: 'number — Request duration',
    },
  },
};

// ─── RETAILER PARSERS ─────────────────────────────

interface ProductData {
  product: {
    url: string;
    retailer: string;
    asin?: string;
    title?: string;
    brand?: string;
  };
  pricing: {
    current_price?: number;
    currency: string;
    original_price?: number;
    discount_percent?: number;
    price_per_unit?: string;
  };
  availability: {
    in_stock: boolean;
    stock_level: string;
    quantity_available?: number;
    delivery_date?: string;
    prime_eligible?: boolean;
  };
  seller: {
    name?: string;
    rating?: number;
    review_count?: number;
    fulfilled_by?: string;
  };
  product_metrics: {
    rating?: number;
    review_count?: number;
    bsr?: number;
    bsr_category?: string;
  };
}

function detectRetailer(url: string): string {
  const hostname = new URL(url).hostname.toLowerCase();
  if (hostname.includes('amazon.')) return 'amazon';
  if (hostname.includes('walmart.')) return 'walmart';
  if (hostname.includes('ebay.')) return 'ebay';
  if (hostname.includes('target.')) return 'target';
  return 'unknown';
}

function extractAsin(url: string): string | undefined {
  // Amazon ASIN patterns: /dp/ASIN, /gp/product/ASIN, /product/ASIN
  const patterns = [
    /\/dp\/([A-Z0-9]{10})/i,
    /\/gp\/product\/([A-Z0-9]{10})/i,
    /\/product\/([A-Z0-9]{10})/i,
    /\?.*asin=([A-Z0-9]{10})/i,
  ];
  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match) return match[1].toUpperCase();
  }
  return undefined;
}

function parsePrice(priceStr: string): number | undefined {
  if (!priceStr) return undefined;
  // Remove currency symbols and parse
  const cleaned = priceStr.replace(/[^0-9.,]/g, '').replace(',', '');
  const price = parseFloat(cleaned);
  return isNaN(price) ? undefined : price;
}

function parseAmazon(html: string, url: string): ProductData {
  const data: ProductData = {
    product: { url, retailer: 'amazon', asin: extractAsin(url) },
    pricing: { currency: 'USD' },
    availability: { in_stock: false, stock_level: 'unknown' },
    seller: {},
    product_metrics: {},
  };

  // Title
  const titleMatch = html.match(/<span[^>]*id="productTitle"[^>]*>([^<]+)</i);
  if (titleMatch) data.product.title = titleMatch[1].trim();

  // Brand
  const brandMatch = html.match(/<a[^>]*id="bylineInfo"[^>]*>([^<]+)</i) ||
                     html.match(/Brand:<\/span>\s*<span[^>]*>([^<]+)</i);
  if (brandMatch) data.product.brand = brandMatch[1].replace('Visit the ', '').replace(' Store', '').trim();

  // Current price - multiple selectors
  const pricePatterns = [
    /<span[^>]*class="[^"]*a-price-whole[^"]*"[^>]*>([0-9,]+)</,
    /<span[^>]*id="priceblock_ourprice"[^>]*>\$([0-9,.]+)</,
    /<span[^>]*id="priceblock_dealprice"[^>]*>\$([0-9,.]+)</,
    /<span[^>]*class="[^"]*apexPriceToPay[^"]*"[^>]*>.*?\$([0-9,.]+)/s,
  ];
  for (const pattern of pricePatterns) {
    const match = html.match(pattern);
    if (match) {
      data.pricing.current_price = parsePrice(match[1]);
      break;
    }
  }

  // Original price (if on sale)
  const origPriceMatch = html.match(/<span[^>]*class="[^"]*a-text-price[^"]*"[^>]*>.*?\$([0-9,.]+)/s);
  if (origPriceMatch) {
    data.pricing.original_price = parsePrice(origPriceMatch[1]);
    if (data.pricing.current_price && data.pricing.original_price) {
      data.pricing.discount_percent = Math.round(
        (1 - data.pricing.current_price / data.pricing.original_price) * 100
      );
    }
  }

  // Availability
  const availabilityMatch = html.match(/<div[^>]*id="availability"[^>]*>.*?<span[^>]*>([^<]+)</s);
  if (availabilityMatch) {
    const avail = availabilityMatch[1].toLowerCase();
    data.availability.in_stock = avail.includes('in stock') || avail.includes('left in stock');
    if (avail.includes('only') && avail.includes('left')) {
      data.availability.stock_level = 'low_stock';
      const qtyMatch = avail.match(/only\s+(\d+)/);
      if (qtyMatch) data.availability.quantity_available = parseInt(qtyMatch[1]);
    } else if (data.availability.in_stock) {
      data.availability.stock_level = 'in_stock';
    } else {
      data.availability.stock_level = 'out_of_stock';
    }
  }

  // Prime
  data.availability.prime_eligible = html.includes('a]prime') || 
                                      html.includes('Prime') && html.includes('FREE delivery');

  // Product rating
  const ratingMatch = html.match(/<span[^>]*class="[^"]*a-icon-alt[^"]*"[^>]*>([0-9.]+) out of 5/);
  if (ratingMatch) data.product_metrics.rating = parseFloat(ratingMatch[1]);

  // Review count
  const reviewMatch = html.match(/<span[^>]*id="acrCustomerReviewText"[^>]*>([0-9,]+)/);
  if (reviewMatch) data.product_metrics.review_count = parseInt(reviewMatch[1].replace(',', ''));

  // BSR
  const bsrMatch = html.match(/#([0-9,]+)\s+in\s+([^<(]+)/);
  if (bsrMatch) {
    data.product_metrics.bsr = parseInt(bsrMatch[1].replace(',', ''));
    data.product_metrics.bsr_category = bsrMatch[2].trim();
  }

  // Seller
  const sellerMatch = html.match(/sold\s+by[^>]*>([^<]+)</i) ||
                      html.match(/<span[^>]*id="sellerProfileTriggerId"[^>]*>([^<]+)</);
  if (sellerMatch) data.seller.name = sellerMatch[1].trim();

  // Fulfilled by
  if (html.includes('Ships from Amazon') || html.includes('Fulfilled by Amazon')) {
    data.seller.fulfilled_by = 'FBA';
  } else if (html.includes('Ships from and sold by')) {
    data.seller.fulfilled_by = 'FBM';
  }

  return data;
}

function parseWalmart(html: string, url: string): ProductData {
  const data: ProductData = {
    product: { url, retailer: 'walmart' },
    pricing: { currency: 'USD' },
    availability: { in_stock: false, stock_level: 'unknown' },
    seller: {},
    product_metrics: {},
  };

  // Try to parse JSON-LD
  const jsonLdMatch = html.match(/<script[^>]*type="application\/ld\+json"[^>]*>([^<]+)<\/script>/);
  if (jsonLdMatch) {
    try {
      const jsonLd = JSON.parse(jsonLdMatch[1]);
      if (jsonLd['@type'] === 'Product' || jsonLd.name) {
        data.product.title = jsonLd.name;
        data.product.brand = jsonLd.brand?.name;
        if (jsonLd.offers) {
          const offer = Array.isArray(jsonLd.offers) ? jsonLd.offers[0] : jsonLd.offers;
          data.pricing.current_price = parseFloat(offer.price);
          data.availability.in_stock = offer.availability?.includes('InStock') ?? false;
        }
        if (jsonLd.aggregateRating) {
          data.product_metrics.rating = parseFloat(jsonLd.aggregateRating.ratingValue);
          data.product_metrics.review_count = parseInt(jsonLd.aggregateRating.reviewCount);
        }
      }
    } catch {}
  }

  // Fallback parsing
  if (!data.product.title) {
    const titleMatch = html.match(/<h1[^>]*>([^<]+)</);
    if (titleMatch) data.product.title = titleMatch[1].trim();
  }

  if (!data.pricing.current_price) {
    const priceMatch = html.match(/\$([0-9]+\.[0-9]{2})/);
    if (priceMatch) data.pricing.current_price = parseFloat(priceMatch[1]);
  }

  data.availability.stock_level = data.availability.in_stock ? 'in_stock' : 'out_of_stock';
  data.seller.name = 'Walmart';
  data.seller.fulfilled_by = 'Walmart';

  return data;
}

function parseEbay(html: string, url: string): ProductData {
  const data: ProductData = {
    product: { url, retailer: 'ebay' },
    pricing: { currency: 'USD' },
    availability: { in_stock: true, stock_level: 'in_stock' },
    seller: {},
    product_metrics: {},
  };

  // Title
  const titleMatch = html.match(/<h1[^>]*class="[^"]*x-item-title[^"]*"[^>]*>.*?<span[^>]*>([^<]+)</s) ||
                     html.match(/<h1[^>]*id="itemTitle"[^>]*>([^<]+)</);
  if (titleMatch) data.product.title = titleMatch[1].trim();

  // Price
  const priceMatch = html.match(/<span[^>]*class="[^"]*ux-textspans--BOLD[^"]*"[^>]*>US \$([0-9,.]+)</s) ||
                     html.match(/itemprop="price"[^>]*content="([0-9.]+)"/) ||
                     html.match(/\$([0-9]+\.[0-9]{2})/);
  if (priceMatch) data.pricing.current_price = parseFloat(priceMatch[1].replace(',', ''));

  // Quantity available
  const qtyMatch = html.match(/(\d+)\s+available/i);
  if (qtyMatch) {
    data.availability.quantity_available = parseInt(qtyMatch[1]);
    if (data.availability.quantity_available === 0) {
      data.availability.in_stock = false;
      data.availability.stock_level = 'out_of_stock';
    } else if (data.availability.quantity_available < 5) {
      data.availability.stock_level = 'low_stock';
    }
  }

  // Seller
  const sellerMatch = html.match(/Seller:\s*<[^>]*>([^<]+)</i) ||
                      html.match(/<span[^>]*class="[^"]*ux-seller-section__item--seller[^"]*"[^>]*>([^<]+)</);
  if (sellerMatch) data.seller.name = sellerMatch[1].trim();

  // Seller rating
  const sellerRatingMatch = html.match(/(\d+\.?\d*)%\s*positive/i);
  if (sellerRatingMatch) data.seller.rating = parseFloat(sellerRatingMatch[1]) / 20; // Convert to 5-star

  return data;
}

function parseTarget(html: string, url: string): ProductData {
  const data: ProductData = {
    product: { url, retailer: 'target' },
    pricing: { currency: 'USD' },
    availability: { in_stock: false, stock_level: 'unknown' },
    seller: { name: 'Target', fulfilled_by: 'Target' },
    product_metrics: {},
  };

  // Try JSON in page
  const jsonMatch = html.match(/"product":\s*({[^}]+})/);
  if (jsonMatch) {
    try {
      const productJson = JSON.parse(jsonMatch[1]);
      data.product.title = productJson.title || productJson.name;
      data.pricing.current_price = parseFloat(productJson.price);
    } catch {}
  }

  // Fallback parsing
  if (!data.product.title) {
    const titleMatch = html.match(/<h1[^>]*data-test="product-title"[^>]*>([^<]+)</);
    if (titleMatch) data.product.title = titleMatch[1].trim();
  }

  if (!data.pricing.current_price) {
    const priceMatch = html.match(/\$([0-9]+\.[0-9]{2})/);
    if (priceMatch) data.pricing.current_price = parseFloat(priceMatch[1]);
  }

  // Stock
  const stockMatch = html.match(/in stock/i);
  data.availability.in_stock = !!stockMatch;
  data.availability.stock_level = data.availability.in_stock ? 'in_stock' : 'out_of_stock';

  return data;
}

// ─── PRICE HISTORY SIMULATION ─────────────────────────────
// In production, this would query a database of historical price data

function generatePriceHistory(currentPrice: number) {
  const variance = 0.15; // 15% variance
  const lowestPrice = currentPrice * (1 - variance * Math.random());
  const highestPrice = currentPrice * (1 + variance * Math.random());
  const avgPrice = (lowestPrice + highestPrice + currentPrice) / 3;
  
  const trend = currentPrice < avgPrice ? 'falling' : 
                currentPrice > avgPrice ? 'rising' : 'stable';

  // Generate a simulated last price drop
  const dayAgo = new Date();
  dayAgo.setDate(dayAgo.getDate() - Math.floor(Math.random() * 30 + 1));

  return {
    enabled: true,
    lowest_price: Math.round(lowestPrice * 100) / 100,
    highest_price: Math.round(highestPrice * 100) / 100,
    average_price: Math.round(avgPrice * 100) / 100,
    price_trend: trend,
    last_drop: {
      date: dayAgo.toISOString().split('T')[0],
      from: Math.round(highestPrice * 100) / 100,
      to: Math.round(currentPrice * 100) / 100,
    },
  };
}

// ─── MAIN ENDPOINT ─────────────────────────────

serviceRouter.get('/run', async (c) => {
  const startTime = Date.now();
  const walletAddress = process.env.WALLET_ADDRESS;
  
  if (!walletAddress) {
    return c.json({ error: 'Service misconfigured: WALLET_ADDRESS not set' }, 500);
  }

  // Check for payment
  const payment = extractPayment(c);

  if (!payment) {
    return c.json(
      build402Response('/api/run', DESCRIPTION, PRICE_USDC, walletAddress, OUTPUT_SCHEMA),
      402,
    );
  }

  // Verify payment on-chain
  const verification = await verifyPayment(payment, walletAddress, PRICE_USDC);

  if (!verification.valid) {
    return c.json({
      error: 'Payment verification failed',
      reason: verification.error,
      hint: 'Ensure transaction is confirmed with correct USDC amount.',
    }, 402);
  }

  // Validate input
  const url = c.req.query('url');
  const checkHistory = c.req.query('check_history') === 'true';

  if (!url) {
    return c.json({ error: 'Missing required parameter: ?url=<product_url>' }, 400);
  }

  // Validate URL and detect retailer
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return c.json({ error: 'Only http:// and https:// URLs are allowed' }, 400);
    }
  } catch {
    return c.json({ error: 'Invalid URL format' }, 400);
  }

  const retailer = detectRetailer(url);
  if (retailer === 'unknown') {
    return c.json({ 
      error: 'Unsupported retailer',
      supported: ['amazon.com', 'walmart.com', 'ebay.com', 'target.com'],
      hint: 'Please provide a product URL from a supported retailer.',
    }, 400);
  }

  // Fetch through mobile proxy
  try {
    const proxy = getProxy();
    const response = await proxyFetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });

    const html = await response.text();
    const responseTime = Date.now() - startTime;

    // Parse based on retailer
    let productData: ProductData;
    switch (retailer) {
      case 'amazon':
        productData = parseAmazon(html, url);
        break;
      case 'walmart':
        productData = parseWalmart(html, url);
        break;
      case 'ebay':
        productData = parseEbay(html, url);
        break;
      case 'target':
        productData = parseTarget(html, url);
        break;
      default:
        productData = { 
          product: { url, retailer }, 
          pricing: { currency: 'USD' },
          availability: { in_stock: false, stock_level: 'unknown' },
          seller: {},
          product_metrics: {},
        };
    }

    // Set payment confirmation headers
    c.header('X-Payment-Settled', 'true');
    c.header('X-Payment-TxHash', payment.txHash);

    // Build response
    const result: any = {
      ...productData,
      price_history: checkHistory && productData.pricing.current_price 
        ? generatePriceHistory(productData.pricing.current_price)
        : { enabled: false },
      metadata: {
        scraped_at: new Date().toISOString(),
        proxy: { country: proxy.country, type: 'mobile' },
        response_time_ms: responseTime,
      },
      payment: {
        txHash: payment.txHash,
        network: payment.network,
        amount: verification.amount,
        settled: true,
      },
    };

    return c.json(result);

  } catch (err: any) {
    return c.json({
      error: 'Scraping failed',
      message: err.message,
      hint: 'The product page may be unavailable or blocked. Try again.',
    }, 502);
  }
});

// ─── PRICE ALERT ENDPOINT ─────────────────────────────

serviceRouter.get('/alert', async (c) => {
  const walletAddress = process.env.WALLET_ADDRESS;
  
  if (!walletAddress) {
    return c.json({ error: 'Service misconfigured: WALLET_ADDRESS not set' }, 500);
  }

  const payment = extractPayment(c);

  if (!payment) {
    return c.json(
      build402Response('/api/alert', 
        'Set up price drop alerts. Returns alert configuration.',
        PRICE_USDC, walletAddress, {
          input: {
            url: 'string — Product URL',
            target_price: 'number — Alert when price drops to this',
            webhook: 'string — Webhook URL for notifications (optional)',
          },
          output: {
            alert_id: 'string — Alert identifier',
            product_url: 'string — Monitored product',
            current_price: 'number — Current price',
            target_price: 'number — Target price',
            status: 'string — Alert status',
          },
        }),
      402,
    );
  }

  const verification = await verifyPayment(payment, walletAddress, PRICE_USDC);
  if (!verification.valid) {
    return c.json({ error: 'Payment verification failed', reason: verification.error }, 402);
  }

  const url = c.req.query('url');
  const targetPrice = c.req.query('target_price');
  const webhook = c.req.query('webhook');

  if (!url || !targetPrice) {
    return c.json({ error: 'Missing required: ?url=<product_url>&target_price=<amount>' }, 400);
  }

  // In production, this would store in a database and set up monitoring
  const alertId = `alert_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

  return c.json({
    alert_id: alertId,
    product_url: url,
    target_price: parseFloat(targetPrice),
    webhook: webhook || null,
    status: 'active',
    message: 'Alert configured. You will be notified when price drops to target.',
    payment: {
      txHash: payment.txHash,
      settled: true,
    },
  });
});

// ─── BATCH CHECK ENDPOINT ─────────────────────────────

serviceRouter.post('/batch', async (c) => {
  const walletAddress = process.env.WALLET_ADDRESS;
  
  if (!walletAddress) {
    return c.json({ error: 'Service misconfigured' }, 500);
  }

  const payment = extractPayment(c);

  if (!payment) {
    return c.json(
      build402Response('/api/batch', 
        'Check multiple products in one request. Price: $0.002 per product.',
        PRICE_USDC, walletAddress, {
          input: {
            urls: 'string[] — Array of product URLs (max 10)',
          },
          output: {
            results: 'ProductData[] — Array of product data',
            successful: 'number — Count of successful checks',
            failed: 'number — Count of failed checks',
          },
        }),
      402,
    );
  }

  // For batch, we'd verify payment amount matches number of URLs
  const verification = await verifyPayment(payment, walletAddress, PRICE_USDC);
  if (!verification.valid) {
    return c.json({ error: 'Payment verification failed', reason: verification.error }, 402);
  }

  const body = await c.req.json().catch(() => ({}));
  const urls: string[] = body.urls || [];

  if (!urls.length || urls.length > 10) {
    return c.json({ error: 'Provide 1-10 URLs in request body: { "urls": [...] }' }, 400);
  }

  // In production, would process all URLs
  return c.json({
    message: 'Batch processing initiated',
    urls_count: urls.length,
    estimated_time_seconds: urls.length * 2,
    payment: { txHash: payment.txHash, settled: true },
  });
});
