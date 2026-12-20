// Clean Text API — URL in, readable text out. Paid per call with x402 (USDC on Base).
// Zero dependencies. No API keys, no paid upstream services.

import dns from "node:dns/promises";
import net from "node:net";

const PAY_TO = "0x7ebdebe88ec46b316fdfb4e783364177c9d6bac9";
const FACILITATOR = "https://x402.org/facilitator";
const MAX_BYTES = 1_500_000; // upstream page size cap
const MAX_TEXT = 20_000; // returned text cap, characters
const TIMEOUT_MS = 8_000;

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
      url: `${origin}/extract`,
      description:
        "Fetch a public web page and return its title, clean readable text and links. POST {\"url\": \"https://example.com\"}. $0.001 per call.",
      mimeType: "application/json",
      serviceName: "Clean Text API",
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

// ---------- SSRF guard ----------

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const s = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (s === "::1" || s === "::") return true;
  if (/^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s)) return true; // ULA, link-local, multicast
  const mapped = s.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  return false;
}

async function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("url is not a valid URL");
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("only http and https URLs are allowed");
  if (url.username || url.password) throw new Error("URLs with credentials are not allowed");
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal"))
    throw new Error("private or internal URLs are not allowed");
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((r) => r.address);
  if (!ips.length || ips.some(isPrivateIp)) throw new Error("private or internal URLs are not allowed");
  return url;
}

// ---------- fetch + extract ----------

async function fetchPage(raw) {
  let url = await assertPublicUrl(raw);
  for (let hop = 0; hop <= 3; hop++) {
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": "CleanTextAPI/1.0 (+x402)", Accept: "text/html,text/plain;q=0.9" },
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error(`upstream redirect without location (${res.status})`);
      url = await assertPublicUrl(new URL(loc, url).href); // re-check every hop
      continue;
    }
    if (!res.ok) throw new Error(`upstream returned ${res.status}`);
    const type = (res.headers.get("content-type") || "").toLowerCase();
    if (type && !/(text\/html|application\/xhtml|text\/plain)/.test(type))
      throw new Error(`unsupported content type: ${type.split(";")[0]}`);
    // stream with a hard size cap
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > MAX_BYTES) break;
      chunks.push(chunk);
    }
    return { finalUrl: url.href, html: Buffer.concat(chunks).toString("utf8"), isHtml: !type.includes("text/plain") };
  }
  throw new Error("too many redirects");
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);

function extract({ finalUrl, html, isHtml }) {
  if (!isHtml) {
    const text = html.trim();
    return { url: finalUrl, title: null, text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT, links: [] };
  }
  const title = decode((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/\s+/g, " ").trim()) || null;
  const links = [];
  for (const m of html.matchAll(/<a\s[^>]*href\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const u = new URL(decode(m[1]), finalUrl);
      if (["http:", "https:"].includes(u.protocol) && !links.includes(u.href)) links.push(u.href);
    } catch {}
    if (links.length >= 50) break;
  }
  let body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|head|iframe|form|button|select|textarea)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|header|footer|main|li|tr|h[1-6]|blockquote|pre|table)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  body = decode(body)
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return { url: finalUrl, title, text: body.slice(0, MAX_TEXT), truncated: body.length > MAX_TEXT, links };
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

async function handleExtract(origin, headers, bodyText, method) {
  const terms = offer(origin);
  const encoded = headers["payment-signature"] || headers["x-payment"];
  // Unpaid calls always get the price quote, whatever the method or body.
  if (!encoded) return json(402, terms, { "PAYMENT-REQUIRED": b64(terms) });
  if (method !== "POST") return json(405, { error: 'POST {"url": "https://example.com"} to /extract' });

  let payment;
  try {
    payment = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  } catch {
    return json(400, { error: "Invalid payment header" });
  }
  const verified = await facilitator("/verify", payment, terms.accepts[0]);
  if (!verified.ok || !verified.data.isValid)
    return json(402, { ...terms, error: "Payment verification failed" }, { "PAYMENT-REQUIRED": b64(terms) });

  let input;
  try {
    input = JSON.parse(bodyText || "{}");
  } catch {
    return json(400, { error: 'Body must be JSON: {"url": "https://example.com"}' });
  }
  if (typeof input.url !== "string") return json(400, { error: 'Missing "url" string' });

  // Do the work before settling, so a failed fetch never charges the caller.
  let result;
  try {
    result = extract(await fetchPage(input.url));
  } catch (e) {
    return json(422, { error: e.message || "Could not fetch that URL", charged: false });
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
      title: "Clean Text API",
      version: "1.0.0",
      description: "Fetch a public web page and return its title, clean readable text and links. $0.001 per call, paid with x402 in USDC on Base. No account, no API key.",
    },
    servers: [{ url: origin }],
    paths: {
      "/extract": {
        post: {
          operationId: "extract",
          summary: "URL to clean text",
          description: "POST a public http(s) URL. Returns title, clean text (up to 20,000 characters) and up to 50 links. Private or internal URLs are rejected.",
          "x-payment-info": offer(origin).accepts[0],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["url"],
                  properties: { url: { type: "string", format: "uri", example: "https://example.com" } },
                },
              },
            },
          },
          responses: {
            200: {
              description: "Clean text",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      url: { type: "string" },
                      title: { type: ["string", "null"] },
                      text: { type: "string" },
                      truncated: { type: "boolean" },
                      links: { type: "array", items: { type: "string" } },
                    },
                  },
                },
              },
            },
            402: { description: "Payment required — $0.001 USDC on Base via x402" },
            422: { description: "URL could not be fetched. Not charged." },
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
    if (route === "extract") return await handleExtract(origin, lower, bodyText, method);
    if (route === "openapi") return json(200, openapi(origin));
    if (route === "wellknown") return json(200, { version: 1, resources: [`${origin}/extract`] });
    return json(200, {
      name: "Clean Text API",
      what: "POST /extract with {\"url\": \"https://example.com\"} and get title, clean text and links.",
      price: "$0.001 per call, USDC on Base, paid with x402. No account, no API key.",
      openapi: `${origin}/openapi.json`,
    });
  } catch (e) {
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

export { fetchPage, extract, assertPublicUrl };
