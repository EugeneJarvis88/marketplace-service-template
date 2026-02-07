# Mobile SERP Tracker 📱

Real Google search results from mobile devices on 4G/5G carrier IPs via [Proxies.sx](https://proxies.sx).

**Bounty:** [$50 in $SX token](https://github.com/bolivian-peru/marketplace-service-template/issues/7)

## Features

- ✅ **Real Mobile SERP** — Authentic results via 4G/5G carrier IPs (not datacenter)
- ✅ **Mobile User-Agent Emulation** — iPhone Safari / Android Chrome rotation
- ✅ **SERP Features Extraction:**
  - Organic results with positions
  - Featured Snippets
  - AI Overviews (SGE)
  - People Also Ask
  - Local Map Packs
  - Mobile Ads
  - Related Searches
- ✅ **Country/Language Targeting** — 15+ Google domains supported
- ✅ **Local Search** — City/region targeting with uule encoding
- ✅ **x402 USDC Payments** — Solana (~$0.0001 gas) + Base (~$0.01 gas)
- ✅ **Position Tracking** — Structured JSON for SEO monitoring

## Pricing

| Competitor | Price/Query |
|------------|-------------|
| SerpApi | $0.01-0.025 |
| DataForSEO | $0.002 |
| **This Service** | **$0.003** |

## Quick Start

```bash
# Clone
git clone https://github.com/YourUsername/mobile-serp-tracker
cd mobile-serp-tracker

# Configure
cp .env.example .env
# Edit .env: set WALLET_ADDRESS + PROXY_* credentials

# Install & run
bun install
bun run dev

# Test endpoints
curl http://localhost:3000/health
curl http://localhost:3000/api/demo?query=best+pizza
curl http://localhost:3000/api/proof  # Bounty proof
```

## API Endpoints

### `GET /api/run` — Main endpoint (requires x402 payment)

**Parameters:**
| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `query` | string | required | Search query |
| `country` | string | "US" | 2-letter country code |
| `language` | string | "en" | Language code |
| `location` | string | null | City/region for local search |
| `num` | number | 10 | Number of results (max 100) |

**Example:**
```bash
# First request returns 402 with payment instructions
curl "http://localhost:3000/api/run?query=best+coffee+shops&country=US"

# After payment, include tx hash in header
curl -H "Payment-Signature: <tx_hash>" \
     -H "X-Payment-Network: solana" \
     "http://localhost:3000/api/run?query=best+coffee+shops&country=US"
```

**Response:**
```json
{
  "query": "best coffee shops",
  "searchMetadata": {
    "device": "mobile",
    "country": "US",
    "language": "en",
    "totalResults": "1,234,000",
    "searchTime": 0.45,
    "scrapedAt": "2024-01-15T10:30:00Z"
  },
  "organicResults": [
    {
      "position": 1,
      "title": "10 Best Coffee Shops - Local Guide",
      "url": "https://example.com/coffee",
      "displayUrl": "example.com",
      "snippet": "Discover the best coffee shops..."
    }
  ],
  "featuredSnippet": {
    "title": "Best Coffee Shops Near You",
    "content": "The top-rated coffee shops include...",
    "url": "https://source.com"
  },
  "peopleAlsoAsk": [
    { "question": "What is the best coffee shop chain?", "snippet": null }
  ],
  "mapPack": [
    { "name": "Blue Bottle Coffee", "rating": 4.5, "reviewCount": 234, "address": "123 Main St" }
  ],
  "mobileAds": [],
  "relatedSearches": ["coffee shops near me", "best espresso"]
}
```

### `GET /api/demo` — Free demo (limited, no proxy)

Test the API structure without payment.

### `GET /api/proof` — Bounty proof

Runs 3 queries and returns results for bounty submission.

## Supported Countries

| Code | Domain |
|------|--------|
| US | google.com |
| UK | google.co.uk |
| DE | google.de |
| FR | google.fr |
| ES | google.es |
| IT | google.it |
| BR | google.com.br |
| MX | google.com.mx |
| JP | google.co.jp |
| IN | google.co.in |
| AU | google.com.au |
| CA | google.ca |
| NL | google.nl |
| PL | google.pl |
| RU | google.ru |

## Why Mobile Proxies?

- **72% of searches are mobile** — Mobile-first indexing means different rankings
- **Datacenter IPs get CAPTCHA-walled** — Only real carrier IPs bypass blocks
- **Different SERP layouts** — Mobile shows unique features (Map Packs, AI Overviews)

## Deploy

```bash
# Docker
docker build -t mobile-serp-tracker .
docker run -p 3000:3000 --env-file .env mobile-serp-tracker

# Any VPS with Bun
bun install --production && bun run start
```

## Bounty Submission

**Wallet:** `zARG9WZCiRRzghuCzx1kqSynhYanBnGdjfz4kjSjvin`

**Proof:** See `/api/proof` endpoint for live demo results.

## License

MIT — fork it, ship it, profit.
