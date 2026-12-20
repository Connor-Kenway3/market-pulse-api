// Crypto Snapshot API — BTC, ETH, SOL and BNB prices in one call.
// No input needed. Paid per call with x402 (USDC on Base). Zero dependencies.

const PAY_TO = "0x7ebdebe88ec46b316fdfb4e783364177c9d6bac9";
const FACILITATOR = "https://x402.org/facilitator";
const TIMEOUT_MS = 8_000;
const DEFAULTS = ["BTC", "ETH", "SOL", "BNB"];

// CoinGecko ids for the fallback source (only used if Binance is unreachable).
const CG_IDS = {
  BTC: "bitcoin", ETH: "ethereum", SOL: "solana", BNB: "binancecoin",
  XRP: "ripple", DOGE: "dogecoin", ADA: "cardano", AVAX: "avalanche-2",
  LINK: "chainlink", DOT: "polkadot", LTC: "litecoin", NEAR: "near",
  UNI: "uniswap", ATOM: "cosmos", ARB: "arbitrum", OP: "optimism",
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, PAYMENT-SIGNATURE, X-PAYMENT",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE",
};

function offer(origin) {
  return {
    x402Version: 2,
    error: "Payment required",
    resource: {
      url: `${origin}/prices`,
      description:
        'Crypto prices in one call, no input needed. POST /prices with an empty body and get BTC, ETH, SOL and BNB price, 24h change, high, low and volume. Optional {"symbols":["BTC","XRP"]} for other coins. $0.001 per call.',
      mimeType: "application/json",
      serviceName: "Crypto Snapshot API",
    },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453",
        amount: "1000",
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: PAY_TO,
        maxTimeoutSeconds: 120,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
}

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64");
const json = (status, body, headers = {}) => ({
  status,
  headers: { ...CORS, "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});
const round = (n, d = 4) => (Number.isFinite(n) ? Number(n.toFixed(d)) : null);

// ---------- prices ----------

function cleanSymbols(input) {
  if (!Array.isArray(input) || !input.length) return DEFAULTS;
  const out = [];
  for (const s of input) {
    if (typeof s !== "string") continue;
    const t = s.trim().toUpperCase().replace(/USDT$|USD$|[-_/]/g, "");
    if (/^[A-Z0-9]{2,10}$/.test(t) && !out.includes(t)) out.push(t);
    if (out.length >= 10) break;
  }
  return out.length ? out : DEFAULTS;
}

// Binance public market data (data-api mirror, not geo-blocked like api.binance.com).
async function fromBinance(symbols) {
  const pairs = symbols.map((s) => `${s}USDT`);
  const url = `https://data-api.binance.vision/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(pairs))}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "User-Agent": "CryptoSnapshotAPI/1.0" } });
  if (!res.ok) throw new Error(`binance ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows) || !rows.length) throw new Error("binance empty");
  const prices = {};
  for (const r of rows) {
    prices[r.symbol.replace(/USDT$/, "")] = {
      price_usd: round(Number(r.lastPrice), 6),
      change_24h_pct: round(Number(r.priceChangePercent), 3),
      high_24h: round(Number(r.highPrice), 6),
      low_24h: round(Number(r.lowPrice), 6),
      volume_24h_usd: round(Number(r.quoteVolume), 2),
    };
  }
  return { source: "binance", prices };
}

async function fromCoinGecko(symbols) {
  const known = symbols.filter((s) => CG_IDS[s]);
  if (!known.length) throw new Error("no fallback ids");
  const ids = known.map((s) => CG_IDS[s]).join(",");
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true`;
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "User-Agent": "CryptoSnapshotAPI/1.0" } });
  if (!res.ok) throw new Error(`coingecko ${res.status}`);
  const data = await res.json();
  const prices = {};
  for (const s of known) {
    const d = data[CG_IDS[s]];
    if (!d) continue;
    prices[s] = {
      price_usd: round(d.usd, 6),
      change_24h_pct: round(d.usd_24h_change, 3),
      high_24h: null,
      low_24h: null,
      volume_24h_usd: round(d.usd_24h_vol, 2),
    };
  }
  if (!Object.keys(prices).length) throw new Error("coingecko empty");
  return { source: "coingecko", prices };
}

// Small in-memory cache: many calls in the same few seconds hit upstream once.
const cache = new Map();
async function snapshot(symbols) {
  const key = symbols.join(",");
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 20_000) return hit.data;
  let data;
  try {
    data = await fromBinance(symbols);
  } catch {
    data = await fromCoinGecko(symbols);
  }
  const out = { timestamp: new Date().toISOString(), ...data };
  cache.set(key, { at: Date.now(), data: out });
  if (cache.size > 50) cache.clear();
  return out;
}

// ---------- x402 payment ----------

async function facilitator(path, payment, requirements) {
  const res = await fetch(`${FACILITATOR}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ x402Version: 2, paymentPayload: payment, paymentRequirements: requirements }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { ok: res.ok, data: await res.json().catch(() => ({})) };
}

async function handlePrices(origin, headers, bodyText, method) {
  const terms = offer(origin);
  const encoded = headers["payment-signature"] || headers["x-payment"];
  // Unpaid calls always get the price quote, whatever the method or body.
  if (!encoded) return json(402, terms, { "PAYMENT-REQUIRED": b64(terms) });
  if (method !== "POST") return json(405, { error: "POST /prices — empty body works" });

  let payment;
  try {
    payment = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  } catch {
    return json(400, { error: "Invalid payment header" });
  }
  const verified = await facilitator("/verify", payment, terms.accepts[0]);
  if (!verified.ok || !verified.data.isValid)
    return json(402, { ...terms, error: "Payment verification failed" }, { "PAYMENT-REQUIRED": b64(terms) });

  // Body is optional. Empty, missing or junk all mean the default four coins.
  let symbols = DEFAULTS;
  try {
    symbols = cleanSymbols(JSON.parse(bodyText || "{}").symbols);
  } catch {}

  // Get the data before settling, so an upstream outage never charges the caller.
  let result;
  try {
    result = await snapshot(symbols);
  } catch {
    return json(502, { error: "Price sources unreachable right now", charged: false });
  }
  const settled = await facilitator("/settle", payment, terms.accepts[0]);
  if (!settled.ok || !settled.data.success) return json(502, { error: "Payment settlement failed" });
  return json(200, result, { "PAYMENT-RESPONSE": b64(settled.data) });
}

// ---------- routes ----------

function openapi(origin) {
  return {
    openapi: "3.0.3",
    info: {
      title: "Crypto Snapshot API",
      version: "1.0.0",
      description:
        "BTC, ETH, SOL and BNB prices in one call. No input needed, no account, no API key. $0.001 per call, paid with x402 in USDC on Base.",
    },
    servers: [{ url: origin }],
    paths: {
      "/prices": {
        post: {
          operationId: "prices",
          summary: "Crypto prices, no input needed",
          description:
            'POST with an empty body for BTC, ETH, SOL and BNB: price in USD, 24h change percent, 24h high, low and volume, plus timestamp. Optional body {"symbols":["BTC","XRP","DOGE"]} for up to 10 other coins.',
          "x-payment-info": offer(origin).accepts[0],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    symbols: { type: "array", items: { type: "string" }, example: ["BTC", "ETH", "SOL", "BNB"] },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: "Price snapshot",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      timestamp: { type: "string", format: "date-time" },
                      source: { type: "string" },
                      prices: {
                        type: "object",
                        additionalProperties: {
                          type: "object",
                          properties: {
                            price_usd: { type: "number" },
                            change_24h_pct: { type: "number" },
                            high_24h: { type: ["number", "null"] },
                            low_24h: { type: ["number", "null"] },
                            volume_24h_usd: { type: "number" },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            402: { description: "Payment required — $0.001 USDC on Base via x402" },
          },
        },
      },
    },
  };
}

export async function handle(route, { method, headers = {}, bodyText = "", origin }) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v]));
  if (method === "OPTIONS") return { status: 204, headers: CORS, body: "" };
  try {
    if (route === "prices") return await handlePrices(origin, lower, bodyText, method);
    if (route === "openapi") return json(200, openapi(origin));
    if (route === "wellknown") return json(200, { version: 1, resources: [`${origin}/prices`] });
    return json(200, {
      name: "Crypto Snapshot API",
      what: "POST /prices, empty body. BTC, ETH, SOL, BNB price and 24h change.",
      price: "$0.001 per call, USDC on Base, paid with x402. No account, no API key.",
      openapi: `${origin}/openapi.json`,
    });
  } catch {
    return json(500, { error: "Internal error" });
  }
}

export function originOf(headers) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v]));
  const host = lower["x-forwarded-host"] || lower.host || "localhost";
  const proto = lower["x-forwarded-proto"] || (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

// Shared adapter for Vercel functions and the local server.
export function handler(route) {
  return async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const out = await handle(route, {
      method: req.method,
      headers: req.headers,
      bodyText: Buffer.concat(chunks).toString("utf8"),
      origin: originOf(req.headers),
    });
    res.writeHead(out.status, out.headers);
    res.end(out.body);
  };
}

export { snapshot, cleanSymbols, fromCoinGecko };
