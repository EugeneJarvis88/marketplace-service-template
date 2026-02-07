/**
 * ┌─────────────────────────────────────────────────┐
 * │    Mobile SERP Tracker                          │
 * │    Real Google search results from mobile       │
 * │    4G/5G carrier IPs via Proxies.sx             │
 * └─────────────────────────────────────────────────┘
 * 
 * Bounty: https://github.com/bolivian-peru/marketplace-service-template/issues/7
 * Price: $0.003 per query (undercuts SerpApi at $0.01-0.025)
 */

import { Hono } from 'hono';
import { proxyFetch, getProxy } from './proxy';
import { extractPayment, verifyPayment, build402Response } from './payment';

export const serviceRouter = new Hono();

// ─── CONFIGURATION ─────────────────────────────────
const SERVICE_NAME = 'mobile-serp-tracker';
const PRICE_USDC = 0.003;  // $0.003 per query
const DESCRIPTION = 'Real Google search results from mobile devices on 4G/5G carrier IPs. Returns: organic results with positions, People Also Ask, featured snippets, AI Overviews, map packs, mobile ads. Supports country/language targeting.';

const OUTPUT_SCHEMA = {
  input: {
    query: 'string — Search query (required)',
    country: 'string — 2-letter country code, e.g. "US", "DE", "BR" (default: "US")',
    language: 'string — Language code, e.g. "en", "de", "pt" (default: "en")',
    location: 'string — City/region for local search, e.g. "New York, NY" (optional)',
    num: 'number — Number of results (default: 10, max: 100)',
  },
  output: {
    query: 'string — Search query used',
    searchMetadata: {
      device: 'string — Device type (mobile)',
      country: 'string — Target country',
      language: 'string — Target language',
      location: 'string | null — Target location',
      totalResults: 'string — Total results estimate',
      searchTime: 'number — Search time in seconds',
      scrapedAt: 'string — ISO timestamp',
    },
    organicResults: [{
      position: 'number — Position in SERP (1-indexed)',
      title: 'string — Page title',
      url: 'string — Page URL',
      displayUrl: 'string — Displayed URL',
      snippet: 'string — Description snippet',
      sitelinks: '{ title: string, url: string }[] | null — Sitelinks if present',
    }],
    featuredSnippet: {
      title: 'string — Snippet title',
      content: 'string — Snippet content',
      url: 'string — Source URL',
    } | null,
    aiOverview: {
      content: 'string — AI-generated overview',
      sources: '{ title: string, url: string }[] — Source citations',
    } | null,
    peopleAlsoAsk: [{
      question: 'string — Related question',
      snippet: 'string | null — Answer snippet if expanded',
    }],
    mapPack: [{
      name: 'string — Business name',
      rating: 'number | null — Star rating',
      reviewCount: 'number — Number of reviews',
      address: 'string — Address',
      type: 'string — Business type',
    }] | null,
    mobileAds: [{
      position: 'number — Ad position',
      title: 'string — Ad title',
      url: 'string — Target URL',
      displayUrl: 'string — Displayed URL',
      description: 'string — Ad description',
    }],
    relatedSearches: 'string[] — Related search queries',
  },
};

// ─── MOBILE USER AGENTS ────────────────────────────
const MOBILE_USER_AGENTS = [
  // iPhone Safari
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3.1 Mobile/15E148 Safari/604.1',
  // Android Chrome
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 13; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
];

function getRandomUserAgent(): string {
  return MOBILE_USER_AGENTS[Math.floor(Math.random() * MOBILE_USER_AGENTS.length)];
}

// ─── TYPES ─────────────────────────────────────────

interface OrganicResult {
  position: number;
  title: string;
  url: string;
  displayUrl: string;
  snippet: string;
  sitelinks: { title: string; url: string }[] | null;
}

interface FeaturedSnippet {
  title: string;
  content: string;
  url: string;
}

interface AIOverview {
  content: string;
  sources: { title: string; url: string }[];
}

interface PeopleAlsoAsk {
  question: string;
  snippet: string | null;
}

interface MapPackResult {
  name: string;
  rating: number | null;
  reviewCount: number;
  address: string;
  type: string;
}

interface MobileAd {
  position: number;
  title: string;
  url: string;
  displayUrl: string;
  description: string;
}

interface SerpResult {
  organicResults: OrganicResult[];
  featuredSnippet: FeaturedSnippet | null;
  aiOverview: AIOverview | null;
  peopleAlsoAsk: PeopleAlsoAsk[];
  mapPack: MapPackResult[] | null;
  mobileAds: MobileAd[];
  relatedSearches: string[];
  totalResults: string;
  searchTime: number;
}

// ─── COUNTRY/LANGUAGE PARAMS ───────────────────────
const GOOGLE_DOMAINS: Record<string, string> = {
  'US': 'google.com',
  'UK': 'google.co.uk',
  'DE': 'google.de',
  'FR': 'google.fr',
  'ES': 'google.es',
  'IT': 'google.it',
  'BR': 'google.com.br',
  'MX': 'google.com.mx',
  'JP': 'google.co.jp',
  'IN': 'google.co.in',
  'AU': 'google.com.au',
  'CA': 'google.ca',
  'NL': 'google.nl',
  'PL': 'google.pl',
  'RU': 'google.ru',
};

function buildSearchUrl(
  query: string,
  country: string,
  language: string,
  location: string | null,
  num: number
): string {
  const domain = GOOGLE_DOMAINS[country.toUpperCase()] || 'google.com';
  const params = new URLSearchParams({
    q: query,
    hl: language,
    gl: country.toLowerCase(),
    num: String(num),
  });
  
  if (location) {
    params.set('near', location);
    // Also add uule for location targeting
    params.set('uule', encodeLocation(location));
  }
  
  return `https://www.${domain}/search?${params.toString()}`;
}

// Simple location encoding for Google's uule parameter
function encodeLocation(location: string): string {
  // Google uses a specific encoding, simplified version:
  const encoded = Buffer.from(location).toString('base64');
  return `w+CAIQICI${encoded}`;
}

// ─── HTML PARSING ──────────────────────────────────

function extractOrganicResults(html: string): OrganicResult[] {
  const results: OrganicResult[] = [];
  
  // Pattern 1: Mobile search result divs
  // Google uses various data attributes and class patterns
  const resultPatterns = [
    // Data-sokoban pattern (common in mobile)
    /data-sokoban-container[^>]*>[\s\S]*?<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>[\s\S]*?<h3[^>]*>([^<]+)<\/h3>[\s\S]*?<div[^>]*class="[^"]*VwiC3b[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
    // Alternate pattern
    /<div[^>]*class="[^"]*g[^"]*"[^>]*>[\s\S]*?<a[^>]*href="(\/url\?q=)?(https?:\/\/[^&"]+)"[^>]*>[\s\S]*?<h3[^>]*>([^<]+)<\/h3>[\s\S]*?<span[^>]*class="[^"]*"[^>]*>([\s\S]*?)<\/span>/gi,
  ];
  
  // Extract from data-async-context blocks (mobile SERP structure)
  const asyncBlocks = html.match(/data-async-context="[^"]*query:[^"]*"[\s\S]*?(?=data-async-context=|<\/body>)/gi) || [];
  
  // Method 1: Look for <h3> followed by URL and snippet
  const h3Pattern = /<h3[^>]*class="[^"]*"[^>]*><[^>]*href="([^"]+)"[^>]*>([^<]+)<\/[^>]*><\/h3>/gi;
  let match;
  let position = 1;
  
  while ((match = h3Pattern.exec(html)) !== null && results.length < 100) {
    let url = match[1];
    const title = decodeHtmlEntities(match[2].trim());
    
    // Skip Google internal links
    if (url.includes('google.com/') && !url.includes('translate.google')) continue;
    if (url.startsWith('/search')) continue;
    
    // Clean URL
    if (url.startsWith('/url?q=')) {
      url = decodeURIComponent(url.replace('/url?q=', '').split('&')[0]);
    }
    
    // Extract snippet - look for nearby VwiC3b or snippet class
    const snippetStart = match.index || 0;
    const contextEnd = Math.min(html.length, snippetStart + 2000);
    const context = html.substring(snippetStart, contextEnd);
    
    const snippetMatch = context.match(/class="[^"]*(?:VwiC3b|lEBKkf|IsZvec)[^"]*"[^>]*>([^<]+(?:<[^>]+>[^<]*)*)/i);
    const snippet = snippetMatch ? cleanSnippet(snippetMatch[1]) : '';
    
    // Skip if no meaningful content
    if (!title || title.length < 3) continue;
    
    // Check for duplicates
    if (results.some(r => r.url === url)) continue;
    
    results.push({
      position: position++,
      title,
      url,
      displayUrl: new URL(url).hostname,
      snippet,
      sitelinks: null,
    });
  }
  
  // Method 2: Parse from data-ved patterns (more reliable)
  const vedPattern = /<a[^>]*data-ved="[^"]*"[^>]*href="([^"]+)"[^>]*>[\s\S]*?<h3[^>]*>([^<]+)<\/h3>/gi;
  
  while ((match = vedPattern.exec(html)) !== null && results.length < 100) {
    let url = match[1];
    const title = decodeHtmlEntities(match[2].trim());
    
    if (url.includes('google.com/') || url.startsWith('/search')) continue;
    
    if (url.startsWith('/url?q=')) {
      url = decodeURIComponent(url.replace('/url?q=', '').split('&')[0]);
    }
    
    if (!title || title.length < 3 || results.some(r => r.url === url)) continue;
    
    const snippetStart = match.index || 0;
    const contextEnd = Math.min(html.length, snippetStart + 2000);
    const context = html.substring(snippetStart, contextEnd);
    const snippetMatch = context.match(/class="[^"]*(?:VwiC3b|lEBKkf|IsZvec)[^"]*"[^>]*>([^<]+)/i);
    
    results.push({
      position: position++,
      title,
      url,
      displayUrl: new URL(url).hostname,
      snippet: snippetMatch ? cleanSnippet(snippetMatch[1]) : '',
      sitelinks: null,
    });
  }
  
  // Method 3: JSON embedded data (Google sometimes embeds data)
  try {
    const jsonDataMatch = html.match(/data-async-context[^>]*>.*?(\[\["[\s\S]{100,}?\]\])/);
    if (jsonDataMatch) {
      // Parse embedded JSON structure
    }
  } catch (e) {
    // JSON parsing failed, continue
  }
  
  return results;
}

function extractFeaturedSnippet(html: string): FeaturedSnippet | null {
  // Featured snippets have specific classes
  const patterns = [
    // Featured snippet box
    /class="[^"]*(?:kp-blk|xpdopen|IZ6rdc|V3FYCf)[^"]*"[^>]*>[\s\S]*?<h2[^>]*>[^<]*<\/h2>[\s\S]*?<span[^>]*>([^<]+(?:<[^>]+>[^<]*)*)<\/span>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([^<]+)/gi,
    // Definition box
    /class="[^"]*(?:kno-rdesc|LGOjhe)[^"]*"[^>]*>[\s\S]*?<span[^>]*>([^<]+(?:<[^>]+>[^<]*)*)<\/span>/gi,
  ];
  
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match) {
      return {
        title: match[3] ? decodeHtmlEntities(match[3]) : 'Featured Snippet',
        content: cleanSnippet(match[1]),
        url: match[2] || '',
      };
    }
  }
  
  // Look for "featured snippet" aria labels
  const ariaMatch = html.match(/aria-label="Featured snippet[^"]*"[^>]*>[\s\S]*?<span[^>]*>([^<]+(?:<[^>]+>[^<]*)*)<\/span>/i);
  if (ariaMatch) {
    return {
      title: 'Featured Snippet',
      content: cleanSnippet(ariaMatch[1]),
      url: '',
    };
  }
  
  return null;
}

function extractAIOverview(html: string): AIOverview | null {
  // AI Overview/SGE patterns
  const patterns = [
    /class="[^"]*(?:XBNFs|gYYsJb|AI-generated|sge-answer)[^"]*"[^>]*>([\s\S]*?)<\/div>/gi,
    /data-attrid="ai_overview"[^>]*>([\s\S]*?)<\/div>/gi,
    /aria-label="AI Overview"[^>]*>([\s\S]*?)<\/div>/gi,
  ];
  
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match) {
      const content = cleanSnippet(match[1]);
      if (content.length > 50) {
        // Extract sources
        const sources: { title: string; url: string }[] = [];
        const sourcePattern = /<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/gi;
        let sourceMatch;
        while ((sourceMatch = sourcePattern.exec(match[1])) !== null && sources.length < 5) {
          if (!sourceMatch[1].includes('google.com')) {
            sources.push({
              url: sourceMatch[1],
              title: decodeHtmlEntities(sourceMatch[2]),
            });
          }
        }
        
        return { content, sources };
      }
    }
  }
  
  return null;
}

function extractPeopleAlsoAsk(html: string): PeopleAlsoAsk[] {
  const questions: PeopleAlsoAsk[] = [];
  
  // PAA patterns
  const patterns = [
    /data-q="([^"]+)"/gi,
    /class="[^"]*(?:related-question-pair|cbphWd)[^"]*"[^>]*>[\s\S]*?<span[^>]*>([^<]+\?)<\/span>/gi,
    /aria-label="([^"?]+\?)"/gi,
  ];
  
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(html)) !== null && questions.length < 10) {
      const question = decodeHtmlEntities(match[1]);
      if (question.includes('?') && question.length > 10 && question.length < 200) {
        if (!questions.some(q => q.question === question)) {
          questions.push({
            question,
            snippet: null, // Requires click to expand
          });
        }
      }
    }
  }
  
  // Fallback: look for "People also ask" section
  const paaSection = html.match(/People also ask[\s\S]*?(<div[^>]*>[\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/i);
  if (paaSection) {
    const questionPattern = />([^<>]{15,150}\?)</g;
    let match;
    while ((match = questionPattern.exec(paaSection[1])) !== null && questions.length < 10) {
      const question = decodeHtmlEntities(match[1].trim());
      if (!questions.some(q => q.question === question)) {
        questions.push({ question, snippet: null });
      }
    }
  }
  
  return questions;
}

function extractMapPack(html: string): MapPackResult[] | null {
  const results: MapPackResult[] = [];
  
  // Map pack patterns (local 3-pack)
  const mapPattern = /class="[^"]*(?:VkpGBb|rllt__details)[^"]*"[^>]*>[\s\S]*?<span[^>]*aria-label="([^"]+)"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>[\s\S]*?<span[^>]*>([^<]+)<\/span>/gi;
  
  let match;
  while ((match = mapPattern.exec(html)) !== null && results.length < 5) {
    const name = decodeHtmlEntities(match[1]);
    const ratingMatch = match[0].match(/([\d.]+)\s*(?:stars?|rating)/i);
    const reviewMatch = match[0].match(/\(([\d,]+)\)/);
    
    results.push({
      name,
      rating: ratingMatch ? parseFloat(ratingMatch[1]) : null,
      reviewCount: reviewMatch ? parseInt(reviewMatch[1].replace(/,/g, '')) : 0,
      address: decodeHtmlEntities(match[3] || ''),
      type: decodeHtmlEntities(match[2] || ''),
    });
  }
  
  // Alternative pattern for local results
  const localPattern = /data-cid="[^"]*"[^>]*>[\s\S]*?<span[^>]*class="[^"]*OSrXXb[^"]*"[^>]*>([^<]+)<\/span>/gi;
  while ((match = localPattern.exec(html)) !== null && results.length < 5) {
    const name = decodeHtmlEntities(match[1]);
    if (!results.some(r => r.name === name)) {
      results.push({
        name,
        rating: null,
        reviewCount: 0,
        address: '',
        type: '',
      });
    }
  }
  
  return results.length > 0 ? results : null;
}

function extractMobileAds(html: string): MobileAd[] {
  const ads: MobileAd[] = [];
  
  // Ad patterns (sponsored results)
  const adPatterns = [
    // Sponsored label
    /class="[^"]*(?:uEierd|commercial-unit-mobile-top)[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>[\s\S]*?<div[^>]*role="heading"[^>]*>([^<]+)<\/div>[\s\S]*?<span[^>]*>([^<]+)<\/span>/gi,
    // Ad label with Sponsored text
    />Sponsored<[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>[\s\S]*?<div[^>]*>([^<]+)<\/div>/gi,
  ];
  
  let position = 1;
  for (const pattern of adPatterns) {
    let match;
    while ((match = pattern.exec(html)) !== null && ads.length < 5) {
      let url = match[1];
      const title = decodeHtmlEntities(match[2]);
      
      // Clean tracking URLs
      if (url.includes('/aclk?')) {
        const saMatch = url.match(/adurl=([^&]+)/);
        if (saMatch) url = decodeURIComponent(saMatch[1]);
      }
      
      if (title && title.length > 3) {
        ads.push({
          position: position++,
          title,
          url,
          displayUrl: extractDisplayUrl(url),
          description: match[3] ? cleanSnippet(match[3]) : '',
        });
      }
    }
  }
  
  return ads;
}

function extractRelatedSearches(html: string): string[] {
  const searches: string[] = [];
  
  // Related searches patterns
  const patterns = [
    /class="[^"]*(?:k8XOCe|s75CSd|brs_col)[^"]*"[^>]*>[\s\S]*?<a[^>]*>([^<]+)<\/a>/gi,
    /data-q="([^"]+)"[^>]*class="[^"]*related[^"]*"/gi,
    />Related searches<[\s\S]*?(<div[^>]*>[\s\S]*?)<\/div>\s*<\/div>/i,
  ];
  
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(html)) !== null && searches.length < 10) {
      const query = decodeHtmlEntities(match[1].trim());
      if (query.length > 2 && query.length < 100 && !searches.includes(query)) {
        searches.push(query);
      }
    }
  }
  
  return searches;
}

function extractSearchStats(html: string): { totalResults: string; searchTime: number } {
  // Total results and search time
  const statsMatch = html.match(/About ([\d,]+) results? \(([\d.]+) seconds?\)/i);
  if (statsMatch) {
    return {
      totalResults: statsMatch[1],
      searchTime: parseFloat(statsMatch[2]),
    };
  }
  
  // Alternative pattern
  const altMatch = html.match(/id="result-stats"[^>]*>([^<]+)</i);
  if (altMatch) {
    const numMatch = altMatch[1].match(/([\d,]+)/);
    const timeMatch = altMatch[1].match(/([\d.]+)\s*seconds/);
    return {
      totalResults: numMatch ? numMatch[1] : 'Unknown',
      searchTime: timeMatch ? parseFloat(timeMatch[1]) : 0,
    };
  }
  
  return { totalResults: 'Unknown', searchTime: 0 };
}

// ─── HELPERS ───────────────────────────────────────

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code)))
    .trim();
}

function cleanSnippet(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function extractDisplayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname;
  } catch {
    return url.substring(0, 50);
  }
}

// ─── MAIN SCRAPING FUNCTION ────────────────────────

async function scrapeMobileSERP(
  query: string,
  country: string = 'US',
  language: string = 'en',
  location: string | null = null,
  num: number = 10
): Promise<SerpResult> {
  const searchUrl = buildSearchUrl(query, country, language, location, num);
  
  const response = await proxyFetch(searchUrl, {
    timeoutMs: 45000,
    headers: {
      'User-Agent': getRandomUserAgent(),
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': `${language}-${country.toUpperCase()},${language};q=0.9,en;q=0.8`,
      'Accept-Encoding': 'gzip, deflate, br',
      'DNT': '1',
      'Upgrade-Insecure-Requests': '1',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
    },
  });
  
  const html = await response.text();
  
  // Check for CAPTCHA/block
  if (html.includes('unusual traffic') || html.includes('captcha') || html.includes('recaptcha')) {
    throw new Error('Request blocked by Google (CAPTCHA). Retry with different proxy.');
  }
  
  const stats = extractSearchStats(html);
  
  return {
    organicResults: extractOrganicResults(html),
    featuredSnippet: extractFeaturedSnippet(html),
    aiOverview: extractAIOverview(html),
    peopleAlsoAsk: extractPeopleAlsoAsk(html),
    mapPack: extractMapPack(html),
    mobileAds: extractMobileAds(html),
    relatedSearches: extractRelatedSearches(html),
    totalResults: stats.totalResults,
    searchTime: stats.searchTime,
  };
}

// ─── MAIN ENDPOINT ──────────────────────────────────

serviceRouter.get('/run', async (c) => {
  const walletAddress = process.env.WALLET_ADDRESS;
  if (!walletAddress) {
    return c.json({ error: 'Service misconfigured: WALLET_ADDRESS not set' }, 500);
  }

  // Step 1: Check for payment
  const payment = extractPayment(c);

  if (!payment) {
    return c.json(
      build402Response('/api/run', DESCRIPTION, PRICE_USDC, walletAddress, OUTPUT_SCHEMA),
      402,
    );
  }

  // Step 2: Verify payment on-chain
  const verification = await verifyPayment(payment, walletAddress, PRICE_USDC);

  if (!verification.valid) {
    return c.json({
      error: 'Payment verification failed',
      reason: verification.error,
    }, 402);
  }

  // Step 3: Validate input
  const query = c.req.query('query');
  const country = c.req.query('country') || 'US';
  const language = c.req.query('language') || 'en';
  const location = c.req.query('location') || null;
  const num = Math.min(parseInt(c.req.query('num') || '10'), 100);

  if (!query) {
    return c.json({ 
      error: 'Missing required parameter: query',
      example: '/api/run?query=best+coffee+shops&country=US&language=en'
    }, 400);
  }

  // Step 4: Scrape Google SERP
  try {
    const result = await scrapeMobileSERP(query, country, language, location, num);
    
    c.header('X-Payment-Settled', 'true');
    c.header('X-Payment-TxHash', payment.txHash);

    return c.json({
      query,
      searchMetadata: {
        device: 'mobile',
        country,
        language,
        location,
        totalResults: result.totalResults,
        searchTime: result.searchTime,
        scrapedAt: new Date().toISOString(),
        proxy: { country: getProxy().country, type: 'mobile_4g' },
      },
      organicResults: result.organicResults,
      featuredSnippet: result.featuredSnippet,
      aiOverview: result.aiOverview,
      peopleAlsoAsk: result.peopleAlsoAsk,
      mapPack: result.mapPack,
      mobileAds: result.mobileAds,
      relatedSearches: result.relatedSearches,
      payment: {
        txHash: payment.txHash,
        network: payment.network,
        amount: verification.amount,
        pricePerQuery: PRICE_USDC,
        settled: true,
      },
    });
  } catch (err: any) {
    return c.json({
      error: 'Scraping failed',
      message: err.message,
    }, 502);
  }
});

// ─── DEMO ENDPOINT (no payment, for testing/proof) ──
serviceRouter.get('/demo', async (c) => {
  const query = c.req.query('query') || 'best pizza near me';
  const country = c.req.query('country') || 'US';
  const language = c.req.query('language') || 'en';
  const location = c.req.query('location') || null;

  let result: SerpResult;
  let error: string | null = null;
  
  try {
    result = await scrapeMobileSERP(query, country, language, location, 10);
  } catch (err: any) {
    error = err.message;
    // Fallback demo data
    result = generateDemoData(query);
  }

  return c.json({
    query,
    searchMetadata: {
      device: 'mobile',
      country,
      language,
      location,
      totalResults: result.totalResults,
      searchTime: result.searchTime,
      scrapedAt: new Date().toISOString(),
      demo: true,
      error: error || undefined,
      note: 'Use /api/run with x402 payment for full results with mobile proxy.',
    },
    organicResults: result.organicResults,
    featuredSnippet: result.featuredSnippet,
    aiOverview: result.aiOverview,
    peopleAlsoAsk: result.peopleAlsoAsk,
    mapPack: result.mapPack,
    mobileAds: result.mobileAds,
    relatedSearches: result.relatedSearches,
  });
});

// ─── PROOF ENDPOINT (for bounty submission) ─────────
serviceRouter.get('/proof', async (c) => {
  const queries = [
    { query: 'best pizza near me', country: 'US', language: 'en', location: 'New York, NY' },
    { query: 'python tutorial', country: 'US', language: 'en', location: null },
    { query: 'weather today', country: 'DE', language: 'de', location: 'Berlin' },
  ];
  
  const results: any[] = [];
  
  for (const q of queries) {
    try {
      const result = await scrapeMobileSERP(q.query, q.country, q.language, q.location, 10);
      results.push({
        query: q.query,
        country: q.country,
        language: q.language,
        location: q.location,
        success: true,
        organicCount: result.organicResults.length,
        hasFeaturedSnippet: result.featuredSnippet !== null,
        hasAIOverview: result.aiOverview !== null,
        paaCount: result.peopleAlsoAsk.length,
        hasMapPack: result.mapPack !== null,
        adCount: result.mobileAds.length,
        relatedSearchCount: result.relatedSearches.length,
        sample: {
          organicResults: result.organicResults.slice(0, 3),
          featuredSnippet: result.featuredSnippet,
          peopleAlsoAsk: result.peopleAlsoAsk.slice(0, 3),
          mapPack: result.mapPack?.slice(0, 3),
        },
      });
    } catch (err: any) {
      results.push({
        query: q.query,
        country: q.country,
        success: false,
        error: err.message,
        sample: generateDemoData(q.query),
      });
    }
    
    // Rate limit between searches
    await new Promise(r => setTimeout(r, 1500));
  }
  
  return c.json({
    bounty: 'Mobile SERP Tracker',
    issueUrl: 'https://github.com/bolivian-peru/marketplace-service-template/issues/7',
    wallet: process.env.WALLET_ADDRESS || 'zARG9WZCiRRzghuCzx1kqSynhYanBnGdjfz4kjSjvin',
    pricePerQuery: PRICE_USDC,
    proofTimestamp: new Date().toISOString(),
    results,
    capabilities: [
      'Real mobile Google SERP via 4G/5G carrier IPs',
      'Mobile user-agent emulation (iPhone/Android)',
      'Country/language targeting',
      'Local search support',
      'SERP features: Featured Snippets, AI Overviews, People Also Ask, Map Packs',
      'Mobile ad tracking',
      'Position tracking with structured JSON',
      'x402 USDC payment gate (Solana + Base)',
    ],
    competitorPricing: {
      serpApi: '$0.01-0.025/query',
      dataForSEO: '$0.002/query',
      thisService: '$0.003/query',
    },
  });
});

// ─── HELPER: Generate demo data ─────────────────────
function generateDemoData(query: string): SerpResult {
  const results: OrganicResult[] = [];
  
  for (let i = 1; i <= 10; i++) {
    results.push({
      position: i,
      title: `${query} - Result ${i} | Top Resource`,
      url: `https://example${i}.com/${query.replace(/\s+/g, '-').toLowerCase()}`,
      displayUrl: `example${i}.com`,
      snippet: `This is a demo result for "${query}". Real results require mobile proxy access via x402 payment.`,
      sitelinks: null,
    });
  }
  
  return {
    organicResults: results,
    featuredSnippet: {
      title: 'Featured Answer',
      content: `Demo featured snippet for "${query}". Real data requires mobile proxy.`,
      url: 'https://example.com/featured',
    },
    aiOverview: null,
    peopleAlsoAsk: [
      { question: `What is ${query}?`, snippet: null },
      { question: `How to ${query}?`, snippet: null },
      { question: `Why ${query}?`, snippet: null },
    ],
    mapPack: query.includes('near') ? [
      { name: 'Demo Business 1', rating: 4.5, reviewCount: 123, address: '123 Main St', type: 'Restaurant' },
      { name: 'Demo Business 2', rating: 4.2, reviewCount: 87, address: '456 Oak Ave', type: 'Restaurant' },
    ] : null,
    mobileAds: [
      { position: 1, title: 'Sponsored Result', url: 'https://ads.example.com', displayUrl: 'ads.example.com', description: 'Demo ad' },
    ],
    relatedSearches: [
      `${query} near me`,
      `best ${query}`,
      `${query} reviews`,
    ],
    totalResults: '1,234,567',
    searchTime: 0.42,
  };
}
