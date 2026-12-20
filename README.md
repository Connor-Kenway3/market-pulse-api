# Market Pulse API

The whole crypto market in one call. No input, no account, no API key.
Made for content bots, trading agents and daily market posts.

**`POST /pulse`** — no body needed. $0.001 per call, USDC on Base,
paid with [x402](https://x402.org).

One response gives you:

- **Fear & Greed index** — value and label
- **Top 5 gainers and top 5 losers, 24h** — USDT pairs, $5M minimum
  volume, stablecoins and leveraged tokens removed, so no junk
- **BTC** — price, 24h change, high, low, volume
- **Gas** — Ethereum and Base, in gwei
- Timestamp

```json
{
  "timestamp": "2026-12-20T07:45:00.000Z",
  "fear_and_greed": { "value": 13, "label": "Extreme Fear" },
  "btc": { "price_usd": 46562.43, "change_24h_pct": -1.15, "high_24h": 47478, "low_24h": 46147.98, "volume_24h_usd": 584005096 },
  "top_gainers_24h": [ { "symbol": "RESOLV", "price_usd": 0.01293, "change_24h_pct": 35.11, "volume_24h_usd": 7837094 } ],
  "top_losers_24h": [ { "symbol": "PNUT", "price_usd": 0.0082, "change_24h_pct": -57.95, "volume_24h_usd": 6210593 } ],
  "gas_gwei": { "ethereum": 0.4, "base": 0.006 }
}
```

Every source fails soft: if one is down, its field is `null` and the rest
still arrives. If everything is down, the call is not charged. Responses
are cached for 60 seconds.

Machine-readable: `/openapi.json` and `/.well-known/x402`.

## Run it

Zero dependencies, Node 20+.

```
node server.js        # local, port 4242
```

Deploys as-is on Vercel (`api/` functions + `vercel.json` rewrites).
