// W2 Link Maker — standalone server (backend for the phone apps)
//
// What this is: a small self-hosted server, same idea as nfc-card-manager,
// that lets W2 Collective staff turn any business's website into a
// published "tap tree" page (a Linktree-style profile: logo, links,
// socials, photos, hours) and build menus for them — all from a phone app,
// no browser needed day-to-day.
//
// Zero npm dependencies on purpose — only Node's built-in modules — so it
// installs and deploys exactly like nfc-card-manager did (see its README
// for the beginner deployment walkthrough; the steps are identical here).

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const PORT = process.env.PORT || 3001;
const DATA_FILE = path.join(__dirname, 'data.json');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR);

// ---------------------------------------------------------------------------
// Data store
// ---------------------------------------------------------------------------

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, s, 64).toString('hex');
  return { salt: s, hash };
}
function verifyPassword(password, salt, hash) {
  const check = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(check, 'hex'), Buffer.from(hash, 'hex'));
}
function randomId(len = 8) {
  return crypto.randomBytes(len).toString('hex');
}

function slugify(name) {
  const base = (name || 'business')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'business';
  return base;
}

function createInitialStaff(data) {
  const password = crypto.randomBytes(6).toString('base64url');
  const { salt, hash } = hashPassword(password);
  data.users.push({ id: randomId(), email: 'staff', name: 'W2 Collective Staff', salt, hash });
  console.log('');
  console.log('===================================================');
  console.log('Created your staff login:');
  console.log('  email/username: staff');
  console.log(`  password: ${password}`);
  console.log('Write this down now. Log in and you can add more');
  console.log('staff accounts later if you add that screen.');
  console.log('===================================================');
  console.log('');
}

function loadData() {
  let data;
  if (!fs.existsSync(DATA_FILE)) {
    data = { users: [], profiles: [], menus: [], leadSearches: [] };
  } else {
    data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  }
  if (!data.users) data.users = [];
  if (!data.profiles) data.profiles = [];
  if (!data.menus) data.menus = [];
  if (!data.leadSearches) data.leadSearches = [];
  if (data.users.length === 0) {
    createInitialStaff(data);
  }
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  return data;
}
function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

let db = loadData();

// Bearer tokens — simple in-memory map, same pattern as nfc-card-manager's
// session cookies but token-based since this is consumed by native apps
// rather than a browser. Tokens never expire (small internal tool; restart
// the server to invalidate all of them).
const tokens = new Map(); // token -> userId

function userFromToken(req) {
  const auth = req.headers['authorization'] || '';
  const m = auth.match(/^Bearer (.+)$/);
  if (!m) return null;
  const userId = tokens.get(m[1]);
  if (!userId) return null;
  return db.users.find((u) => u.id === userId) || null;
}

// ---------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function decodeHtmlEntities(str) {
  return String(str ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}
function absolutize(base, maybeRelative) {
  try { return new URL(maybeRelative, base).toString(); } catch { return ''; }
}

// ---------------------------------------------------------------------------
// Website scraping — real, honest regex-based HTML parsing (no headless
// browser, so JS-only single-page-app sites won't scrape well; static and
// server-rendered sites work fine, which covers the large majority of small
// business websites).
// ---------------------------------------------------------------------------

function fetchHtml(targetUrl, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(targetUrl); } catch (e) { return reject(new Error('That does not look like a valid URL.')); }
    const lib = parsed.protocol === 'http:' ? http : https;
    const req = lib.get(parsed, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; W2LinkMakerBot/1.0)' },
      timeout: 12000,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
        const nextUrl = new URL(res.headers.location, parsed).toString();
        res.resume();
        resolve(fetchHtml(nextUrl, redirectsLeft - 1));
        return;
      }
      if (res.statusCode >= 400) {
        res.resume();
        reject(new Error(`That site returned an error (HTTP ${res.statusCode}).`));
        return;
      }
      let data = '';
      let size = 0;
      const MAX = 3 * 1024 * 1024;
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        size += Buffer.byteLength(chunk);
        if (size > MAX) { req.destroy(); return; }
        data += chunk;
      });
      res.on('end', () => resolve({ html: data, finalUrl: parsed.toString() }));
    });
    req.on('timeout', () => req.destroy(new Error('Timed out reaching that site.')));
    req.on('error', (e) => reject(e));
  });
}

function extractField(html, regexes) {
  for (const re of Array.isArray(regexes) ? regexes : [regexes]) {
    const m = html.match(re);
    if (m && m[1]) return decodeHtmlEntities(m[1].trim());
  }
  return '';
}

const SOCIAL_PATTERNS = {
  instagram: /instagram\.com\//i,
  facebook: /facebook\.com\//i,
  twitter: /(twitter\.com|x\.com)\//i,
  linkedin: /linkedin\.com\//i,
  tiktok: /tiktok\.com\//i,
  youtube: /youtube\.com\//i,
  pinterest: /pinterest\.com\//i,
  threads: /threads\.net\//i,
  snapchat: /snapchat\.com\//i,
  telegram: /t\.me\//i,
  messenger: /m\.me\//i,
  whatsapp: /wa\.me\//i,
};

function scrapeHtml(html, pageUrl) {
  const title = extractField(html, /<title[^>]*>([^<]*)<\/title>/i);
  const metaDesc = extractField(html, [
    /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i,
    /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i,
  ]);
  const ogTitle = extractField(html, [
    /<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']*)["']/i,
    /<meta[^>]+content=["']([^"']*)["'][^>]*property=["']og:title["']/i,
  ]);
  const ogDesc = extractField(html, [
    /<meta[^>]+property=["']og:description["'][^>]*content=["']([^"']*)["']/i,
    /<meta[^>]+content=["']([^"']*)["'][^>]*property=["']og:description["']/i,
  ]);
  const ogImageRaw = extractField(html, [
    /<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']*)["']/i,
    /<meta[^>]+content=["']([^"']*)["'][^>]*property=["']og:image["']/i,
  ]);
  const ogSiteName = extractField(html, /<meta[^>]+property=["']og:site_name["'][^>]*content=["']([^"']*)["']/i);

  let ldName = '', ldPhone = '', ldEmail = '', ldAddress = '';
  let sameAs = [];
  const ldBlocks = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const block of ldBlocks) {
    try {
      const parsed = JSON.parse(block[1].trim());
      const items = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const type = String(item['@type'] || '');
        if (/local business|organization|restaurant|store|cafe/i.test(type)) {
          ldName = ldName || item.name || '';
          ldPhone = ldPhone || item.telephone || '';
          ldEmail = ldEmail || item.email || '';
          if (item.address && typeof item.address === 'object') {
            const a = item.address;
            ldAddress = ldAddress || [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode, a.addressCountry].filter(Boolean).join(', ');
          }
          if (Array.isArray(item.sameAs)) sameAs = sameAs.concat(item.sameAs);
        }
      }
    } catch (e) { /* malformed JSON-LD, skip it */ }
  }

  const hrefs = [...html.matchAll(/href=["']([^"']+)["']/gi)].map((m) => m[1]);
  const telHref = hrefs.find((h) => h.toLowerCase().startsWith('tel:'));
  const mailHref = hrefs.find((h) => h.toLowerCase().startsWith('mailto:'));
  const phone = ldPhone || (telHref ? decodeURIComponent(telHref.replace(/^tel:/i, '')).trim() : '');
  const email = ldEmail || (mailHref ? mailHref.replace(/^mailto:/i, '').split('?')[0].trim() : '');

  const socials = {};
  for (const [key, re] of Object.entries(SOCIAL_PATTERNS)) {
    const found = hrefs.find((h) => re.test(h)) || sameAs.find((h) => re.test(h));
    if (found) socials[key] = found;
  }

  const imgSrcs = [...html.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)]
    .map((m) => absolutize(pageUrl, m[1]))
    .filter(Boolean);
  const photos = [...new Set(imgSrcs)].slice(0, 16);
  const ogImage = ogImageRaw ? absolutize(pageUrl, ogImageRaw) : '';
  const logoCandidate = photos.find((u) => /logo/i.test(u)) || ogImage || photos[0] || '';

  return {
    name: ldName || ogTitle || ogSiteName || title || '',
    tagline: ogDesc ? ogDesc.slice(0, 120) : '',
    about: metaDesc || ogDesc || '',
    logoUrl: logoCandidate,
    backdropUrl: ogImage || photos[0] || '',
    phone,
    email,
    address: ldAddress,
    website: pageUrl,
    socials,
    photos,
  };
}

// ---------------------------------------------------------------------------
// Leads Generator — find real businesses in an area and pull whatever
// contact info they've made public on their own website (a generic email
// like info@, or a named person on a Team/About page). This does NOT look
// up private personal inboxes anywhere, and it can only find an email if
// the business itself has published it — there is no way around that, and
// no legitimate tool can promise otherwise.
//
// Business discovery uses OpenStreetMap (Nominatim for geocoding the area,
// Overpass API for the actual business search) — both are free, public,
// no-API-key-required data sources, which keeps this feature zero-cost and
// zero-dependency like the rest of the server. Coverage depends on how
// complete OpenStreetMap's data is for that area; it's very good in most
// UK towns and cities but can be patchy in rural areas.
// ---------------------------------------------------------------------------

function geocodeArea(area) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'nominatim.openstreetmap.org',
      path: `/search?q=${encodeURIComponent(area)}&format=json&limit=1`,
      headers: { 'User-Agent': 'W2LinkMakerLeadsBot/1.0 (contact: daniel@thew2collective.co.uk)' },
      timeout: 15000,
    };
    const req = https.get(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const arr = JSON.parse(data);
          if (!arr.length) return reject(new Error('Could not find that area — try a more specific place name, like "Bolton, UK" or a postcode.'));
          resolve({ lat: parseFloat(arr[0].lat), lon: parseFloat(arr[0].lon), displayName: arr[0].display_name });
        } catch (e) { reject(new Error('Could not read that area right now — try again in a moment.')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timed out finding that area.')));
    req.on('error', (e) => reject(e));
  });
}

function buildOverpassQuery(lat, lon, radiusM) {
  const around = `around:${radiusM},${lat},${lon}`;
  return `[out:json][timeout:30];(
    node["shop"](${around});
    way["shop"](${around});
    node["office"](${around});
    way["office"](${around});
    node["amenity"~"restaurant|cafe|bar|pub|fast_food|dentist|pharmacy|bank|clinic|veterinary"](${around});
    way["amenity"~"restaurant|cafe|bar|pub|fast_food|dentist|pharmacy|bank|clinic|veterinary"](${around});
    node["tourism"~"hotel|guest_house"](${around});
    way["tourism"~"hotel|guest_house"](${around});
    node["leisure"~"fitness_centre|sports_centre"](${around});
    way["leisure"~"fitness_centre|sports_centre"](${around});
    node["craft"](${around});
    way["craft"](${around});
  );out center tags 300;`;
}

function overpassSearch(lat, lon, radiusM) {
  return new Promise((resolve, reject) => {
    const query = buildOverpassQuery(lat, lon, radiusM);
    const postData = 'data=' + encodeURIComponent(query);
    const options = {
      hostname: 'overpass-api.de',
      path: '/api/interpreter',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(postData),
        'User-Agent': 'W2LinkMakerLeadsBot/1.0 (contact: daniel@thew2collective.co.uk)',
      },
      timeout: 30000,
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve(json.elements || []);
        } catch (e) { reject(new Error('Could not read results back from the map data source — try again in a moment.')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timed out searching that area.')));
    req.on('error', (e) => reject(e));
    req.write(postData);
    req.end();
  });
}

const CATEGORY_SYNONYMS = {
  restaurant: ['restaurant', 'dining'],
  cafe: ['cafe', 'coffee'],
  bar: ['bar', 'pub'],
  salon: ['hairdresser', 'salon', 'beauty', 'barber'],
  gym: ['fitness', 'gym', 'sports_centre'],
  dentist: ['dentist', 'dental'],
  hotel: ['hotel', 'guest_house'],
  solicitor: ['lawyer', 'solicitor', 'legal'],
  accountant: ['accountant', 'accounting'],
  estateagent: ['estate_agent', 'estate agent', 'realtor'],
  garage: ['car_repair', 'garage', 'mechanic'],
  shop: ['shop'],
  retail: ['shop'],
  office: ['office'],
};

function matchesCategory(tagValue, name, category) {
  const cat = category.toLowerCase().trim();
  if (!cat) return true;
  const hay = `${tagValue} ${name}`.toLowerCase();
  if (hay.includes(cat)) return true;
  for (const [key, words] of Object.entries(CATEGORY_SYNONYMS)) {
    if ((cat.includes(key) || key.includes(cat)) && words.some((w) => hay.includes(w))) return true;
  }
  return false;
}

function elementToRawLead(el) {
  const tags = el.tags || {};
  const name = tags.name || '';
  if (!name) return null;
  const addressParts = [tags['addr:housenumber'], tags['addr:street'], tags['addr:city'] || tags['addr:town'], tags['addr:postcode']].filter(Boolean);
  const website = tags.website || tags['contact:website'] || '';
  const phone = tags.phone || tags['contact:phone'] || '';
  const email = tags.email || tags['contact:email'] || '';
  const category = tags.shop || tags.office || tags.amenity || tags.tourism || tags.leisure || tags.craft || '';
  const lat = el.lat || (el.center && el.center.lat) || null;
  const lon = el.lon || (el.center && el.center.lon) || null;
  return {
    id: randomId(8), name, address: addressParts.join(', '), phone, website, category, lat, lon,
    emails: email ? [{ address: email, label: 'From map data', priority: 2 }] : [],
    bestEmail: email || '', logoUrl: '', socials: {}, source: 'osm', enriched: false,
    status: 'new', notes: '', tier: 'cold', lastEmailedAt: null, convertedProfileId: null,
  };
}

// Emails that show up in HTML but aren't real contact addresses — tracking
// pixels, placeholder/example addresses, framework/CDN artefacts, etc.
const JUNK_EMAIL_PATTERN = /sentry\.io|wixpress\.com|godaddy\.com|example\.(com|org)|domain\.com|yourdomain|schema\.org|w3\.org|cloudflare|googleapis|gstatic|\.(png|jpe?g|gif|svg|webp)$/i;
const ROLE_PREFIXES = /^(info|contact|hello|hi|enquiries?|sales|admin|office|support|bookings?|reservations?|team|mail|help)@/i;
const DECISION_KEYWORDS = /(owner|founder|director|proprietor|managing director|ceo|managing partner|partner|principal)/i;

function findEmailsWithContext(html) {
  const results = [];
  const re = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const addr = m[0].replace(/\.+$/, '');
    if (JUNK_EMAIL_PATTERN.test(addr)) continue;
    const start = Math.max(0, m.index - 150);
    const context = html.slice(start, m.index + 150).replace(/<[^>]+>/g, ' ');
    results.push({ address: addr, context });
  }
  return results;
}

function labelEmail(address, context) {
  if (ROLE_PREFIXES.test(address)) return { label: 'General inquiries', priority: 1 };
  if (context && DECISION_KEYWORDS.test(context)) return { label: 'Likely decision-maker', priority: 3 };
  if (/^[a-z]+[._][a-z]+@/i.test(address) || /^[a-z]{2,}@/i.test(address)) return { label: 'Named contact', priority: 2 };
  return { label: 'Other', priority: 1 };
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Visits a business's homepage plus a couple of same-domain contact/about
// pages (still no JS execution — same honest limitation as /api/scrape) and
// pulls together every publicly-published email it can find.
async function enrichLeadFromWebsite(website) {
  let base = String(website).trim();
  if (!/^https?:\/\//i.test(base)) base = 'https://' + base;
  const emailMap = new Map();
  const visited = new Set();
  let pagesFetched = 0;
  let homeResult = null;

  async function fetchAndScan(u) {
    if (pagesFetched >= 4 || visited.has(u)) return null;
    visited.add(u);
    pagesFetched++;
    try {
      const result = await fetchHtml(u);
      const found = findEmailsWithContext(result.html);
      for (const f of found) {
        const key = f.address.toLowerCase();
        const { label, priority } = labelEmail(f.address, f.context);
        const existing = emailMap.get(key);
        if (!existing || priority > existing.priority) emailMap.set(key, { address: f.address, label, priority });
      }
      return result;
    } catch (e) {
      return null;
    }
  }

  homeResult = await fetchAndScan(base);
  if (!homeResult) return { reachable: false, emails: [], bestEmail: '', logoUrl: '', socials: {}, address: '', phone: '', name: '' };

  const scraped = scrapeHtml(homeResult.html, homeResult.finalUrl);

  const hrefs = [...homeResult.html.matchAll(/href=["']([^"']+)["']/gi)].map((mm) => mm[1]);
  const contactKeywords = /contact|about|team|our-team|staff|people|meet/i;
  let homeHost = '';
  try { homeHost = new URL(homeResult.finalUrl).hostname; } catch (e) { /* ignore */ }
  const sameDomainLinks = hrefs
    .filter((h) => contactKeywords.test(h))
    .map((h) => absolutize(homeResult.finalUrl, h))
    .filter((u) => { try { return new URL(u).hostname === homeHost; } catch { return false; } });
  const uniqueLinks = [...new Set(sameDomainLinks)].slice(0, 3);

  for (const link of uniqueLinks) {
    await fetchAndScan(link);
  }

  const emails = [...emailMap.values()].sort((a, b) => b.priority - a.priority);
  return {
    reachable: true,
    emails,
    bestEmail: emails.length ? emails[0].address : '',
    logoUrl: scraped.logoUrl || '',
    socials: scraped.socials || {},
    address: scraped.address || '',
    phone: scraped.phone || '',
    name: scraped.name || '',
  };
}

// ---------------------------------------------------------------------------
// Optional: Companies House director lookup + best-guess email patterns.
//
// Being straight about this: there is no way to "scrape up" a private inbox
// that a business hasn't put on their own website somewhere — that isn't a
// limitation of this code, it's just true of any honest tool. What real
// tools in this space (Hunter.io, RocketReach, Apollo, etc.) actually do
// beyond scraping is: look up a company's real director/officer names from
// a public register, then GUESS a likely email from their name + the
// company's domain using common naming patterns (firstname.lastname@,
// firstname@, etc.) — a guess, not a confirmed address. This does the same
// thing using Companies House (UK government open data, free), and labels
// every guessed address as unverified so nobody mistakes it for something
// that was actually found written down somewhere.
//
// This only covers UK-registered limited companies — sole traders and
// partnerships (a lot of small cafes/salons/etc.) have no Companies House
// record, so this step will find nothing for them, which is expected.
//
// Requires a free API key from Companies House's developer site (see the
// README). Without one, this step is skipped entirely and the rest of the
// Leads Generator works exactly as before.
// ---------------------------------------------------------------------------

function companiesHouseGet(pathAndQuery) {
  return new Promise((resolve, reject) => {
    const apiKey = process.env.COMPANIES_HOUSE_API_KEY;
    if (!apiKey) return reject(new Error('no-api-key'));
    const auth = Buffer.from(`${apiKey}:`).toString('base64');
    const options = {
      hostname: 'api.company-information.service.gov.uk',
      path: pathAndQuery,
      headers: { Authorization: `Basic ${auth}`, 'User-Agent': 'W2LinkMakerLeadsBot/1.0' },
      timeout: 15000,
    };
    const req = https.get(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(data || '{}') }); }
        catch (e) { reject(new Error('Could not read Companies House response.')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timed out contacting Companies House.')));
    req.on('error', (e) => reject(e));
  });
}

// Companies House officer names usually come back as "SURNAME, Forename
// Middlenames" — occasionally just a plain "Forename Surname" instead.
function parseOfficerName(raw) {
  const parts = String(raw || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 2) {
    return { first: parts[1].split(/\s+/)[0], last: parts[0] };
  }
  const words = String(raw || '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return { first: words[0], last: words[words.length - 1] };
  return null;
}

function cleanNamePart(s) {
  return String(s || '').toLowerCase().replace(/[^a-z]/g, '');
}

// Companies House often returns surnames in ALL CAPS ("SMITH") — this is
// just for the human-readable label text, not the guessed email address.
function titleCaseName(s) {
  return String(s || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

// Picks the single most common professional email pattern
// (firstname.lastname@domain) rather than flooding results with every
// possible permutation — it's a guess either way, one clearly-labelled
// guess is more useful than five that look like real options.
function guessEmailForName(name, domain) {
  const first = cleanNamePart(name.first);
  const last = cleanNamePart(name.last);
  if (!first || !last || !domain) return null;
  return `${first}.${last}@${domain}`;
}

async function findCompanyDirectors(businessName, address) {
  try {
    const searchResp = await companiesHouseGet(`/search/companies?q=${encodeURIComponent(businessName)}&items_per_page=5`);
    if (searchResp.status !== 200 || !Array.isArray(searchResp.json.items) || !searchResp.json.items.length) return [];
    const addressWords = String(address || '').toLowerCase().split(/[,\s]+/).filter((w) => w.length > 3);
    let best = searchResp.json.items[0];
    for (const item of searchResp.json.items) {
      const itemAddress = String(item.address_snippet || '').toLowerCase();
      if (itemAddress && addressWords.some((w) => itemAddress.includes(w))) { best = item; break; }
    }
    if (!best.company_number) return [];
    const officersResp = await companiesHouseGet(`/company/${best.company_number}/officers?items_per_page=10`);
    if (officersResp.status !== 200 || !Array.isArray(officersResp.json.items)) return [];
    return officersResp.json.items
      .filter((o) => !o.resigned_on && /director/i.test(o.officer_role || ''))
      .map((o) => ({ raw: o.name, role: o.officer_role }))
      .slice(0, 5);
  } catch (e) {
    return [];
  }
}

async function addGuessedDirectorEmails(lead) {
  const officers = await findCompanyDirectors(lead.name, lead.address);
  if (!officers.length) return;
  let domain = '';
  if (lead.website) {
    try { domain = new URL(/^https?:\/\//i.test(lead.website) ? lead.website : 'https://' + lead.website).hostname.replace(/^www\./, ''); }
    catch (e) { /* couldn't parse a domain to guess against */ }
  }
  if (!domain) return;
  const existingLower = new Set(lead.emails.map((e) => e.address.toLowerCase()));
  for (const officer of officers) {
    const parsed = parseOfficerName(officer.raw);
    if (!parsed) continue;
    const guess = guessEmailForName(parsed, domain);
    if (!guess || existingLower.has(guess.toLowerCase())) continue;
    lead.emails.push({ address: guess, label: `Guessed for ${titleCaseName(parsed.first)} ${titleCaseName(parsed.last)} (${officer.role}) — unverified`, priority: 0 });
    existingLower.add(guess.toLowerCase());
  }
  lead.emails.sort((a, b) => b.priority - a.priority);
  if (!lead.bestEmail && lead.emails.length) lead.bestEmail = lead.emails[0].address;
}

// Hot = a real, found email tied to a named person (worth calling first).
// Warm = some contact info exists (a general inbox, a guessed director
// email, or just a phone number) but nothing as strong as a real name.
// Cold = genuinely nothing found — no email, no phone.
const TIER_ORDER = { hot: 2, warm: 1, cold: 0 };
function computeLeadTier(lead) {
  if ((lead.emails || []).some((e) => e.priority >= 2)) return 'hot';
  if ((lead.emails || []).length || lead.phone) return 'warm';
  return 'cold';
}

function csvField(v) {
  const s = String(v ?? '');
  if (/[",\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function leadsToCsv(search) {
  const header = ['Name', 'Category', 'Address', 'Phone', 'Website', 'Tier', 'Best Email', 'Email Label', 'All Emails', 'Status', 'Notes', 'Last Emailed', 'Converted To Profile', 'Instagram', 'Facebook', 'LinkedIn'];
  const rows = [header.join(',')];
  for (const l of search.leads) {
    const bestLabel = (l.emails && l.emails[0] && l.emails[0].label) || '';
    const allEmails = (l.emails || []).map((e) => e.address).join('; ');
    const socials = l.socials || {};
    rows.push([
      csvField(l.name), csvField(l.category), csvField(l.address), csvField(l.phone),
      csvField(l.website), csvField(l.tier || computeLeadTier(l)), csvField(l.bestEmail), csvField(bestLabel), csvField(allEmails),
      csvField(l.status || 'new'), csvField(l.notes || ''),
      csvField(l.lastEmailedAt || ''), csvField(l.convertedProfileId ? 'Yes' : ''),
      csvField(socials.instagram || ''), csvField(socials.facebook || ''), csvField(socials.linkedin || ''),
    ].join(','));
  }
  return rows.join('\n');
}

// ---------------------------------------------------------------------------
// Request helpers
// ---------------------------------------------------------------------------

function readBody(req, cb) {
  let body = '';
  let size = 0;
  const MAX = 15 * 1024 * 1024; // 15MB cap (uploaded images are base64, ~33% bigger than original)
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX) { req.destroy(); return; }
    body += chunk;
  });
  req.on('end', () => {
    try { cb(null, body ? JSON.parse(body) : {}); }
    catch (e) { cb(e); }
  });
}
function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}
function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}
function requireAuth(req, res) {
  const user = userFromToken(req);
  if (!user) { sendJSON(res, 401, { error: 'Not logged in' }); return null; }
  return user;
}

// ---------------------------------------------------------------------------
// Public "tap tree" page rendering
// ---------------------------------------------------------------------------

const SOCIAL_LABELS = {
  instagram: 'Instagram', facebook: 'Facebook', twitter: 'X / Twitter', linkedin: 'LinkedIn',
  tiktok: 'TikTok', youtube: 'YouTube', pinterest: 'Pinterest', threads: 'Threads',
  snapchat: 'Snapchat', telegram: 'Telegram', messenger: 'Messenger', whatsapp: 'WhatsApp',
};

function renderPublicPage(profile, menu) {
  const bg = profile.bgColor || '#F5F2EC';
  const accent = profile.accentColor || '#3ED9C4';
  const socialLinks = Object.entries(profile.socials || {})
    .filter(([, url]) => url)
    .map(([key, url]) => `<a class="pill" href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(SOCIAL_LABELS[key] || key)}</a>`)
    .join('');
  const customLinks = (profile.customLinks || [])
    .map((l) => `<a class="linkbtn" href="${escapeHtml(l.url)}" target="_blank" rel="noopener">${escapeHtml(l.label)}</a>`)
    .join('');
  const photos = (profile.photos || [])
    .map((src) => `<img src="${escapeHtml(src)}" loading="lazy">`)
    .join('');
  const hoursRows = (profile.hours || [])
    .map((h) => `<tr><td>${escapeHtml(h.day)}</td><td>${h.closed ? 'Closed' : `${escapeHtml(h.open || '')} – ${escapeHtml(h.close || '')}`}</td></tr>`)
    .join('');
  const menuLink = menu && menu.items && menu.items.length
    ? `<a class="linkbtn" href="/p/${escapeHtml(profile.slug)}/menu">View Menu</a>`
    : '';

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(profile.name || 'Business profile')}</title>
<style>
  * { box-sizing: border-box; }
  body { margin:0; font-family: -apple-system, system-ui, sans-serif; background:${bg}; color:#222; }
  .backdrop { width:100%; height:220px; object-fit:cover; }
  .wrap { max-width:520px; margin:0 auto; padding:0 20px 60px; text-align:center; }
  .logo { width:88px; height:88px; border-radius:50%; object-fit:cover; margin-top:-44px; border:4px solid ${bg}; background:#fff; }
  h1 { margin:14px 0 4px; font-size:1.5rem; }
  .tagline { color:#555; margin:0 0 14px; }
  .about { color:#444; line-height:1.5; margin-bottom:20px; }
  .pills { display:flex; flex-wrap:wrap; gap:8px; justify-content:center; margin-bottom:20px; }
  .pill { background:#fff; border-radius:999px; padding:6px 14px; font-size:0.85rem; text-decoration:none; color:#222; border:1px solid #ddd; }
  .linkbtn { display:block; background:${accent}; color:#fff; text-decoration:none; font-weight:600; padding:14px; border-radius:12px; margin-bottom:10px; }
  .contact { color:#444; font-size:0.9rem; margin-bottom:20px; line-height:1.6; }
  .photos { display:grid; grid-template-columns:repeat(3,1fr); gap:6px; margin:20px 0; }
  .photos img { width:100%; height:100px; object-fit:cover; border-radius:8px; }
  table { width:100%; border-collapse:collapse; margin-top:10px; }
  td { padding:6px 4px; border-bottom:1px solid #ddd; font-size:0.9rem; text-align:left; }
</style></head>
<body>
  ${profile.backdropUrl ? `<img class="backdrop" src="${escapeHtml(profile.backdropUrl)}">` : ''}
  <div class="wrap">
    ${profile.logoUrl ? `<img class="logo" src="${escapeHtml(profile.logoUrl)}">` : ''}
    <h1>${escapeHtml(profile.name)}</h1>
    ${profile.tagline ? `<p class="tagline">${escapeHtml(profile.tagline)}</p>` : ''}
    ${profile.about ? `<p class="about">${escapeHtml(profile.about)}</p>` : ''}
    ${socialLinks ? `<div class="pills">${socialLinks}</div>` : ''}
    ${menuLink}
    ${customLinks}
    <div class="contact">
      ${profile.phone ? `${escapeHtml(profile.phone)}<br>` : ''}
      ${profile.email ? `${escapeHtml(profile.email)}<br>` : ''}
      ${profile.address ? `${escapeHtml(profile.address)}<br>` : ''}
      ${profile.website ? `<a href="${escapeHtml(profile.website)}" target="_blank" rel="noopener">${escapeHtml(profile.website)}</a>` : ''}
    </div>
    ${photos ? `<div class="photos">${photos}</div>` : ''}
    ${hoursRows ? `<table>${hoursRows}</table>` : ''}
  </div>
</body></html>`;
}

function renderMenuPage(profile, menu) {
  const byCategory = {};
  for (const item of (menu.items || [])) {
    const cat = item.category || 'Menu';
    (byCategory[cat] = byCategory[cat] || []).push(item);
  }
  const sections = Object.entries(byCategory).map(([cat, items]) => `
    <h2>${escapeHtml(cat)}</h2>
    ${items.map((it) => `
      <div class="item">
        ${it.imageUrl ? `<img src="${escapeHtml(it.imageUrl)}">` : ''}
        <div>
          <div class="name">${escapeHtml(it.name)} ${it.price ? `<span class="price">${escapeHtml(it.price)}</span>` : ''}</div>
          ${it.description ? `<div class="desc">${escapeHtml(it.description)}</div>` : ''}
        </div>
      </div>`).join('')}
  `).join('');

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(profile.name)} — Menu</title>
<style>
  body { margin:0; font-family:-apple-system, system-ui, sans-serif; background:${profile.bgColor || '#F5F2EC'}; color:#222; }
  .wrap { max-width:560px; margin:0 auto; padding:24px 20px 60px; }
  a.back { color:${profile.accentColor || '#3ED9C4'}; text-decoration:none; font-weight:600; }
  h1 { margin:14px 0 20px; }
  h2 { margin-top:28px; border-bottom:2px solid ${profile.accentColor || '#3ED9C4'}; padding-bottom:4px; }
  .item { display:flex; gap:12px; padding:10px 0; border-bottom:1px solid #e5e0d8; }
  .item img { width:64px; height:64px; object-fit:cover; border-radius:8px; flex-shrink:0; }
  .name { font-weight:600; }
  .price { float:right; color:#555; }
  .desc { color:#555; font-size:0.9rem; margin-top:2px; }
</style></head>
<body><div class="wrap">
  <a class="back" href="/p/${escapeHtml(profile.slug)}">&larr; Back to profile</a>
  <h1>${escapeHtml(profile.name)} — Menu</h1>
  ${sections || '<p>No menu items yet.</p>'}
</div></body></html>`;
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

function profileSummary(p) {
  return { id: p.id, name: p.name, slug: p.slug, published: !!p.published, logoUrl: p.logoUrl, updatedAt: p.updatedAt };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  const method = req.method;

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    return res.end();
  }

  // ---- Static uploaded images ----
  const uploadMatch = p.match(/^\/uploads\/([a-zA-Z0-9_.-]+)$/);
  if (uploadMatch && method === 'GET') {
    const filePath = path.join(UPLOADS_DIR, uploadMatch[1]);
    if (!filePath.startsWith(UPLOADS_DIR) || !fs.existsSync(filePath)) {
      res.writeHead(404); return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' }[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    return fs.createReadStream(filePath).pipe(res);
  }

  // ---- Public tap-tree pages (no auth) ----
  const menuPageMatch = p.match(/^\/p\/([a-zA-Z0-9-]+)\/menu$/);
  if (menuPageMatch && method === 'GET') {
    const profile = db.profiles.find((x) => x.slug === menuPageMatch[1] && x.published);
    if (!profile) return sendHtml(res, 404, '<h1>Not found</h1>');
    const menu = db.menus.find((m) => m.profileId === profile.id) || { items: [] };
    return sendHtml(res, 200, renderMenuPage(profile, menu));
  }
  const pagePageMatch = p.match(/^\/p\/([a-zA-Z0-9-]+)$/);
  if (pagePageMatch && method === 'GET') {
    const profile = db.profiles.find((x) => x.slug === pagePageMatch[1] && x.published);
    if (!profile) return sendHtml(res, 404, '<h1>Not found — this page may not be published yet.</h1>');
    const menu = db.menus.find((m) => m.profileId === profile.id) || { items: [] };
    return sendHtml(res, 200, renderPublicPage(profile, menu));
  }

  if (p === '/' && method === 'GET') {
    return sendHtml(res, 200, '<h1>W2 Link Maker server is running.</h1><p>Use the phone app to log in and manage profiles.</p>');
  }

  // ---- Auth ----
  if (p === '/api/login' && method === 'POST') {
    return readBody(req, (err, body) => {
      if (err) return sendJSON(res, 400, { error: 'Bad request' });
      const email = String(body.email || body.username || '').toLowerCase();
      const user = db.users.find((u) => u.email.toLowerCase() === email);
      if (!user || !verifyPassword(body.password || '', user.salt, user.hash)) {
        return sendJSON(res, 401, { error: 'Incorrect email or password' });
      }
      const token = randomId(24);
      tokens.set(token, user.id);
      return sendJSON(res, 200, { token, name: user.name });
    });
  }

  // ---- Scrape ----
  if (p === '/api/scrape' && method === 'POST') {
    const user = requireAuth(req, res); if (!user) return;
    return readBody(req, async (err, body) => {
      if (err || !body.url) return sendJSON(res, 400, { error: 'Missing url' });
      let target = String(body.url).trim();
      if (!/^https?:\/\//i.test(target)) target = 'https://' + target;
      try {
        const { html, finalUrl } = await fetchHtml(target);
        const scraped = scrapeHtml(html, finalUrl);
        return sendJSON(res, 200, scraped);
      } catch (e) {
        return sendJSON(res, 502, { error: e.message || 'Could not fetch that site' });
      }
    });
  }

  // ---- Upload ----
  if (p === '/api/upload' && method === 'POST') {
    const user = requireAuth(req, res); if (!user) return;
    return readBody(req, (err, body) => {
      if (err || !body.dataBase64) return sendJSON(res, 400, { error: 'Missing image data' });
      const ext = (body.filename && path.extname(body.filename)) || '.jpg';
      const safeExt = /^\.(jpg|jpeg|png|gif|webp)$/i.test(ext) ? ext : '.jpg';
      const filename = `${randomId(10)}${safeExt}`;
      try {
        const buf = Buffer.from(body.dataBase64, 'base64');
        fs.writeFileSync(path.join(UPLOADS_DIR, filename), buf);
        return sendJSON(res, 200, { url: `/uploads/${filename}` });
      } catch (e) {
        return sendJSON(res, 400, { error: 'Could not save that image' });
      }
    });
  }

  // ---- Profiles list / create ----
  if (p === '/api/profiles' && method === 'GET') {
    const user = requireAuth(req, res); if (!user) return;
    return sendJSON(res, 200, { profiles: db.profiles.slice().reverse().map(profileSummary) });
  }
  if (p === '/api/profiles' && method === 'POST') {
    const user = requireAuth(req, res); if (!user) return;
    return readBody(req, (err, body) => {
      const now = new Date().toISOString();
      const profile = Object.assign({
        id: randomId(), slug: null, published: false,
        name: '', tagline: '', about: '',
        logoUrl: '', backdropUrl: '',
        bgColor: '#F5F2EC', accentColor: '#3ED9C4',
        phone: '', email: '', address: '', website: '',
        socials: {}, customLinks: [], photos: [], hours: [],
        createdAt: now, updatedAt: now,
      }, body || {});
      db.profiles.push(profile);
      saveData(db);
      return sendJSON(res, 200, profile);
    });
  }

  // ---- Profile detail / update / delete ----
  const profileIdMatch = p.match(/^\/api\/profiles\/([a-zA-Z0-9]+)$/);
  if (profileIdMatch && method === 'GET') {
    const user = requireAuth(req, res); if (!user) return;
    const profile = db.profiles.find((x) => x.id === profileIdMatch[1]);
    if (!profile) return sendJSON(res, 404, { error: 'Not found' });
    const menu = db.menus.find((m) => m.profileId === profile.id) || { profileId: profile.id, items: [] };
    return sendJSON(res, 200, { profile, menu });
  }
  if (profileIdMatch && method === 'PUT') {
    const user = requireAuth(req, res); if (!user) return;
    return readBody(req, (err, body) => {
      const profile = db.profiles.find((x) => x.id === profileIdMatch[1]);
      if (!profile) return sendJSON(res, 404, { error: 'Not found' });
      Object.assign(profile, body, { id: profile.id, updatedAt: new Date().toISOString() });
      saveData(db);
      return sendJSON(res, 200, profile);
    });
  }
  if (profileIdMatch && method === 'DELETE') {
    const user = requireAuth(req, res); if (!user) return;
    db.profiles = db.profiles.filter((x) => x.id !== profileIdMatch[1]);
    db.menus = db.menus.filter((m) => m.profileId !== profileIdMatch[1]);
    saveData(db);
    return sendJSON(res, 200, { ok: true });
  }

  // ---- Publish / unpublish ----
  const publishMatch = p.match(/^\/api\/profiles\/([a-zA-Z0-9]+)\/publish$/);
  if (publishMatch && method === 'POST') {
    const user = requireAuth(req, res); if (!user) return;
    const profile = db.profiles.find((x) => x.id === publishMatch[1]);
    if (!profile) return sendJSON(res, 404, { error: 'Not found' });
    if (!profile.slug) {
      let slug = slugify(profile.name);
      while (db.profiles.some((x) => x.slug === slug && x.id !== profile.id)) {
        slug = `${slugify(profile.name)}-${randomId(2)}`;
      }
      profile.slug = slug;
    }
    profile.published = true;
    profile.updatedAt = new Date().toISOString();
    saveData(db);
    return sendJSON(res, 200, { slug: profile.slug, path: `/p/${profile.slug}` });
  }
  const unpublishMatch = p.match(/^\/api\/profiles\/([a-zA-Z0-9]+)\/unpublish$/);
  if (unpublishMatch && method === 'POST') {
    const user = requireAuth(req, res); if (!user) return;
    const profile = db.profiles.find((x) => x.id === unpublishMatch[1]);
    if (!profile) return sendJSON(res, 404, { error: 'Not found' });
    profile.published = false;
    saveData(db);
    return sendJSON(res, 200, { ok: true });
  }

  // ---- Menu ----
  const menuMatch = p.match(/^\/api\/profiles\/([a-zA-Z0-9]+)\/menu$/);
  if (menuMatch && (method === 'GET')) {
    const user = requireAuth(req, res); if (!user) return;
    const menu = db.menus.find((m) => m.profileId === menuMatch[1]) || { profileId: menuMatch[1], items: [] };
    return sendJSON(res, 200, menu);
  }
  if (menuMatch && method === 'PUT') {
    const user = requireAuth(req, res); if (!user) return;
    return readBody(req, (err, body) => {
      let menu = db.menus.find((m) => m.profileId === menuMatch[1]);
      if (!menu) {
        menu = { id: randomId(), profileId: menuMatch[1], name: '', items: [] };
        db.menus.push(menu);
      }
      menu.name = body.name || menu.name;
      menu.items = (body.items || []).map((it) => Object.assign({ id: it.id || randomId(6) }, it));
      saveData(db);
      return sendJSON(res, 200, menu);
    });
  }

  // ---- Leads Generator ----
  if (p === '/api/leads/search' && method === 'POST') {
    const user = requireAuth(req, res); if (!user) return;
    return readBody(req, async (err, body) => {
      if (err || !body.area) return sendJSON(res, 400, { error: 'Missing area' });
      const area = String(body.area).trim();
      const category = String(body.category || '').trim();
      const radiusKm = Math.min(Math.max(parseFloat(body.radiusKm) || 5, 0.5), 25);
      const maxResults = Math.min(Math.max(parseInt(body.maxResults, 10) || 15, 1), 30);
      try {
        const { lat, lon, displayName } = await geocodeArea(area);
        const elements = await overpassSearch(lat, lon, Math.round(radiusKm * 1000));
        let rawLeads = elements.map(elementToRawLead).filter(Boolean);
        if (category) rawLeads = rawLeads.filter((l) => matchesCategory(l.category, l.name, category));
        const seenKey = new Set();
        rawLeads = rawLeads.filter((l) => {
          const key = (l.name + '|' + l.address).toLowerCase();
          if (seenKey.has(key)) return false;
          seenKey.add(key);
          return true;
        });
        rawLeads = rawLeads.slice(0, maxResults);

        await mapWithConcurrency(rawLeads, 4, async (lead) => {
          if (!lead.website) return;
          try {
            const enrichment = await enrichLeadFromWebsite(lead.website);
            if (enrichment.emails.length) lead.emails = enrichment.emails;
            if (enrichment.bestEmail) lead.bestEmail = enrichment.bestEmail;
            if (enrichment.logoUrl) lead.logoUrl = enrichment.logoUrl;
            if (Object.keys(enrichment.socials || {}).length) lead.socials = enrichment.socials;
            if (!lead.address && enrichment.address) lead.address = enrichment.address;
            if (!lead.phone && enrichment.phone) lead.phone = enrichment.phone;
            lead.enriched = true;
          } catch (e) { /* that site couldn't be reached — leave the lead as-is */ }
        });

        if (process.env.COMPANIES_HOUSE_API_KEY) {
          await mapWithConcurrency(rawLeads, 2, async (lead) => {
            try { await addGuessedDirectorEmails(lead); }
            catch (e) { /* Companies House lookup failed for this one — skip it */ }
          });
        }

        for (const lead of rawLeads) lead.tier = computeLeadTier(lead);
        rawLeads.sort((a, b) => TIER_ORDER[b.tier] - TIER_ORDER[a.tier]);

        const search = {
          id: randomId(8), area, displayName, category, radiusKm, maxResults,
          createdAt: new Date().toISOString(), leads: rawLeads,
        };
        db.leadSearches.unshift(search);
        saveData(db);
        return sendJSON(res, 200, search);
      } catch (e) {
        return sendJSON(res, 502, { error: e.message || 'Could not search that area' });
      }
    });
  }
  if (p === '/api/leads' && method === 'GET') {
    const user = requireAuth(req, res); if (!user) return;
    return sendJSON(res, 200, {
      searches: db.leadSearches.map((s) => ({
        id: s.id, area: s.area, displayName: s.displayName, category: s.category,
        radiusKm: s.radiusKm, count: s.leads.length, createdAt: s.createdAt,
        hotCount: s.leads.filter((l) => (l.tier || computeLeadTier(l)) === 'hot').length,
      })),
    });
  }
  // ---- Add a lead by hand (for a business the map data missed) ----
  const leadAddMatch = p.match(/^\/api\/leads\/([a-zA-Z0-9]+)\/leads$/);
  if (leadAddMatch && method === 'POST') {
    const user = requireAuth(req, res); if (!user) return;
    return readBody(req, async (err, body) => {
      const search = db.leadSearches.find((s) => s.id === leadAddMatch[1]);
      if (!search) return sendJSON(res, 404, { error: 'Not found' });
      if (!body || !body.name) return sendJSON(res, 400, { error: 'Missing business name' });
      const lead = {
        id: randomId(8), name: String(body.name), address: String(body.address || ''),
        phone: String(body.phone || ''), website: String(body.website || ''), category: String(body.category || ''),
        emails: [], bestEmail: '', logoUrl: '', socials: {}, source: 'manual', enriched: false,
        status: 'new', notes: '', tier: 'cold', lastEmailedAt: null, convertedProfileId: null,
      };
      if (lead.website) {
        try {
          const enrichment = await enrichLeadFromWebsite(lead.website);
          if (enrichment.emails.length) lead.emails = enrichment.emails;
          if (enrichment.bestEmail) lead.bestEmail = enrichment.bestEmail;
          if (enrichment.logoUrl) lead.logoUrl = enrichment.logoUrl;
          if (Object.keys(enrichment.socials || {}).length) lead.socials = enrichment.socials;
          lead.enriched = true;
        } catch (e) { /* couldn't read that site — lead is still added with what was typed in */ }
      }
      if (process.env.COMPANIES_HOUSE_API_KEY) {
        try { await addGuessedDirectorEmails(lead); } catch (e) { /* skip */ }
      }
      lead.tier = computeLeadTier(lead);
      search.leads.push(lead);
      saveData(db);
      return sendJSON(res, 200, lead);
    });
  }
  // ---- Re-check one lead (e.g. after you corrected its website by hand) ----
  const leadRecheckMatch = p.match(/^\/api\/leads\/([a-zA-Z0-9]+)\/leads\/([a-zA-Z0-9]+)\/recheck$/);
  if (leadRecheckMatch && method === 'POST') {
    const user = requireAuth(req, res); if (!user) return;
    return readBody(req, async (err, body) => {
      const search = db.leadSearches.find((s) => s.id === leadRecheckMatch[1]);
      if (!search) return sendJSON(res, 404, { error: 'Not found' });
      const lead = search.leads.find((l) => l.id === leadRecheckMatch[2]);
      if (!lead) return sendJSON(res, 404, { error: 'Not found' });
      if (body && body.website !== undefined) lead.website = String(body.website);
      if (!lead.website) return sendJSON(res, 400, { error: 'This lead has no website to check yet — add one first.' });
      try {
        const enrichment = await enrichLeadFromWebsite(lead.website);
        if (!enrichment.reachable) {
          return sendJSON(res, 502, { error: "Couldn't reach that website just now — nothing was changed. Try again in a moment." });
        }
        // Only overwrite once we've actually reached the site, so a network
        // hiccup can never wipe out previously-found real contact info.
        lead.emails = enrichment.emails;
        lead.bestEmail = enrichment.bestEmail;
        if (enrichment.logoUrl) lead.logoUrl = enrichment.logoUrl;
        if (Object.keys(enrichment.socials || {}).length) lead.socials = enrichment.socials;
        lead.enriched = true;
        if (process.env.COMPANIES_HOUSE_API_KEY) {
          try { await addGuessedDirectorEmails(lead); } catch (e) { /* skip */ }
        }
        lead.tier = computeLeadTier(lead);
        saveData(db);
        return sendJSON(res, 200, lead);
      } catch (e) {
        return sendJSON(res, 502, { error: e.message || 'Could not reach that website' });
      }
    });
  }
  const leadCsvMatch = p.match(/^\/api\/leads\/([a-zA-Z0-9]+)\/export\.csv$/);
  if (leadCsvMatch && method === 'GET') {
    const user = requireAuth(req, res); if (!user) return;
    const search = db.leadSearches.find((s) => s.id === leadCsvMatch[1]);
    if (!search) return sendJSON(res, 404, { error: 'Not found' });
    const csv = leadsToCsv(search);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="leads-${slugify(search.area)}.csv"`,
    });
    return res.end(csv);
  }
  const leadSearchMatch = p.match(/^\/api\/leads\/([a-zA-Z0-9]+)$/);
  if (leadSearchMatch && method === 'GET') {
    const user = requireAuth(req, res); if (!user) return;
    const search = db.leadSearches.find((s) => s.id === leadSearchMatch[1]);
    if (!search) return sendJSON(res, 404, { error: 'Not found' });
    return sendJSON(res, 200, search);
  }
  if (leadSearchMatch && method === 'DELETE') {
    const user = requireAuth(req, res); if (!user) return;
    db.leadSearches = db.leadSearches.filter((s) => s.id !== leadSearchMatch[1]);
    saveData(db);
    return sendJSON(res, 200, { ok: true });
  }

  // ---- Update a single lead's pipeline status / notes (e.g. after you've
  // emailed them) — keeps the Leads Generator useful as an ongoing tracker,
  // not just a one-off export. ----
  const leadUpdateMatch = p.match(/^\/api\/leads\/([a-zA-Z0-9]+)\/leads\/([a-zA-Z0-9]+)$/);
  if (leadUpdateMatch && method === 'PUT') {
    const user = requireAuth(req, res); if (!user) return;
    return readBody(req, (err, body) => {
      const search = db.leadSearches.find((s) => s.id === leadUpdateMatch[1]);
      if (!search) return sendJSON(res, 404, { error: 'Not found' });
      const lead = search.leads.find((l) => l.id === leadUpdateMatch[2]);
      if (!lead) return sendJSON(res, 404, { error: 'Not found' });
      const validStatuses = ['new', 'contacted', 'interested', 'converted', 'not_interested'];
      if (body.status !== undefined && validStatuses.includes(body.status)) lead.status = body.status;
      if (body.notes !== undefined) lead.notes = String(body.notes);
      // These two are how the app avoids emailing the same lead twice, or
      // creating a second duplicate profile from the same lead — once set,
      // the app treats them as "already done" instead of doing it again.
      if (body.lastEmailedAt !== undefined) lead.lastEmailedAt = body.lastEmailedAt ? String(body.lastEmailedAt) : null;
      if (body.convertedProfileId !== undefined) lead.convertedProfileId = body.convertedProfileId ? String(body.convertedProfileId) : null;
      saveData(db);
      return sendJSON(res, 200, lead);
    });
  }

  sendJSON(res, 404, { error: 'Not found' });
});

server.listen(PORT, () => {
  console.log(`W2 Link Maker running at http://localhost:${PORT}`);
  if (!process.env.COMPANIES_HOUSE_API_KEY) {
    console.log('');
    console.log('Tip: set a free COMPANIES_HOUSE_API_KEY environment variable to let');
    console.log('the Leads Generator look up UK company directors and suggest a likely');
    console.log('email for them (clearly marked as an unverified guess). See the README.');
    console.log('');
  }
});
