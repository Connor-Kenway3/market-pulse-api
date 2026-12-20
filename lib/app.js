// Market Pulse API — the whole crypto market in one call.
// Fear & Greed, top gainers and losers, BTC, and gas. No input needed.
// Paid per call with x402 (USDC on Base). Zero dependencies.

const PAY_TO = "0x7ebdebe88ec46b316fdfb4e783364177c9d6bac9";
const FACILITATOR = "https://x402.org/facilitator";
const TIMEOUT_MS = 8_000;
const CACHE_MS = 60_000;
const MIN_VOLUME_USD = 5_000_000; // 24h volume floor, keeps junk coins out of movers

const STABLES = new Set(["USDT", "USDC", "FDUSD", "TUSD", "DAI", "BUSD", "USDP", "USDD", "EUR", "GBP", "TRY", "BRL", "JPY", "ARS", "MXN", "COP", "PLN", "RON", "CZK", "UAH", "NGN", "ZAR", "KES", "XUSD", "RLUSD", "USD1", "USDE", "BFUSD", "EURI", "PAXG", "XAUT"]);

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
      url: `${origin}/pulse`,
      description:
        "Market Pulse: the whole crypto market in one call, no input needed. Fear and Greed index, top 5 gainers and top 5 losers in 24h, BTC price and 24h change, Ethereum and Base gas in gwei. Made for content bots, trading agents and daily market posts. $0.001 per call.",
      mimeType: "application/json",
      serviceName: "Market Pulse API",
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
const getJson = async (url, init = {}) => {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "User-Agent": "MarketPulseAPI/1.0", ...(init.headers || {}) } });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
};

// ---------- sources, each fails soft ----------

async function fearGreed() {
  const d = await getJson("https://api.alternative.me/fng/?limit=1");
  const row = d?.data?.[0];
  if (!row) throw new Error("empty");
  return { value: Number(row.value), label: row.value_classification };
}

async function market() {
  // Binance public market data (data-api mirror, not geo-blocked like api.binance.com).
  const rows = await getJson("https://data-api.binance.vision/api/v3/ticker/24hr");
  const coins = [];
  let btc = null;
  for (const r of rows) {
    if (!r.symbol.endsWith("USDT")) continue;
    const coin = r.symbol.slice(0, -4);
    const row = {
      symbol: coin,
      price_usd: round(Number(r.lastPrice), 6),
      change_24h_pct: round(Number(r.priceChangePercent), 2),
      volume_24h_usd: round(Number(r.quoteVolume), 0),
    };
    if (coin === "BTC") btc = { price_usd: row.price_usd, change_24h_pct: row.change_24h_pct, high_24h: round(Number(r.highPrice), 2), low_24h: round(Number(r.lowPrice), 2), volume_24h_usd: row.volume_24h_usd };
    if (STABLES.has(coin)) continue;
    if (/(UP|DOWN|BULL|BEAR)$/.test(coin) || /\d(L|S)$/.test(coin)) continue; // leveraged tokens
    if (!(row.volume_24h_usd >= MIN_VOLUME_USD) || !(row.price_usd > 0)) continue;
    coins.push(row);
  }
  coins.sort((a, b) => b.change_24h_pct - a.change_24h_pct);
  return { btc, top_gainers_24h: coins.slice(0, 5), top_losers_24h: coins.slice(-5).reverse() };
}

async function gasGwei(rpc) {
  const d = await getJson(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_gasPrice", params: [] }),
  });
  if (!d.result) throw new Error("no result");
  return round(Number(BigInt(d.result)) / 1e9, 4);
}

const soft = (p) => p.catch(() => null);
let cached = null;

async function pulse() {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.data;
  const [fg, mkt, ethGas, baseGas] = await Promise.all([
    soft(fearGreed()),
    soft(market()),
    soft(gasGwei("https://eth.drpc.org")),
    soft(gasGwei("https://mainnet.base.org")),
  ]);
  const data = {
    timestamp: new Date().toISOString(),
    fear_and_greed: fg,
    btc: mkt?.btc ?? null,
    top_gainers_24h: mkt?.top_gainers_24h ?? null,
    top_losers_24h: mkt?.top_losers_24h ?? null,
    gas_gwei: { ethereum: ethGas, base: baseGas },
  };
  if (!fg && !mkt && ethGas === null && baseGas === null) throw new Error("all sources down");
  cached = { at: Date.now(), data };
  return data;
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

async function handlePulse(origin, headers, method) {
  const terms = offer(origin);
  const encoded = headers["payment-signature"] || headers["x-payment"];
  // Unpaid calls always get the price quote, whatever the method or body.
  if (!encoded) return json(402, terms, { "PAYMENT-REQUIRED": b64(terms) });
  if (method !== "POST") return json(405, { error: "POST /pulse — no body needed" });

  let payment;
  try {
    payment = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  } catch {
    return json(400, { error: "Invalid payment header" });
  }
  const verified = await facilitator("/verify", payment, terms.accepts[0]);
  if (!verified.ok || !verified.data.isValid)
    return json(402, { ...terms, error: "Payment verification failed" }, { "PAYMENT-REQUIRED": b64(terms) });

  // Get the data before settling, so a total outage never charges the caller.
  let result;
  try {
    result = await pulse();
  } catch {
    return json(502, { error: "Market sources unreachable right now", charged: false });
  }
  const settled = await facilitator("/settle", payment, terms.accepts[0]);
  if (!settled.ok || !settled.data.success) return json(502, { error: "Payment settlement failed" });
  return json(200, result, { "PAYMENT-RESPONSE": b64(settled.data) });
}

// ---------- routes ----------

const coinSchema = {
  type: "object",
  properties: {
    symbol: { type: "string" },
    price_usd: { type: "number" },
    change_24h_pct: { type: "number" },
    volume_24h_usd: { type: "number" },
  },
};

function openapi(origin) {
  return {
    openapi: "3.0.3",
    info: {
      title: "Market Pulse API",
      version: "1.0.0",
      description:
        "The whole crypto market in one call: Fear and Greed index, top 5 gainers and losers in 24h, BTC, and Ethereum and Base gas. No input, no account, no API key. $0.001 per call, paid with x402 in USDC on Base.",
    },
    servers: [{ url: origin }],
    paths: {
      "/pulse": {
        post: {
          operationId: "pulse",
          summary: "Market pulse: sentiment, movers, BTC and gas in one call",
          description:
            "POST with no body. Returns Fear and Greed, top 5 gainers and top 5 losers in 24h (USDT pairs, $5M minimum volume, stablecoins and leveraged tokens removed), BTC price and 24h change, Ethereum and Base gas in gwei, and a timestamp. A dead source returns null for its field, never an error.",
          "x-payment-info": offer(origin).accepts[0],
          responses: {
            200: {
              description: "Market pulse",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      timestamp: { type: "string", format: "date-time" },
                      fear_and_greed: { type: ["object", "null"], properties: { value: { type: "number" }, label: { type: "string" } } },
                      btc: { type: ["object", "null"] },
                      top_gainers_24h: { type: ["array", "null"], items: coinSchema },
                      top_losers_24h: { type: ["array", "null"], items: coinSchema },
                      gas_gwei: { type: "object", properties: { ethereum: { type: ["number", "null"] }, base: { type: ["number", "null"] } } },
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

export async function handle(route, { method, headers = {}, origin }) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v]));
  if (method === "OPTIONS") return { status: 204, headers: CORS, body: "" };
  try {
    if (route === "pulse") return await handlePulse(origin, lower, method);
    if (route === "openapi") return json(200, openapi(origin));
    if (route === "wellknown") return json(200, { version: 1, resources: [`${origin}/pulse`] });
    return json(200, {
      name: "Market Pulse API",
      what: "POST /pulse, no body. Fear and Greed, top gainers and losers, BTC, gas.",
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
    for await (const _ of req) {} // drain any body; this API needs no input
    const out = await handle(route, { method: req.method, headers: req.headers, origin: originOf(req.headers) });
    res.writeHead(out.status, out.headers);
    res.end(out.body);
  };
}

export { pulse, market, fearGreed, gasGwei };
