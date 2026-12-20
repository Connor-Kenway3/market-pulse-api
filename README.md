# Crypto Snapshot API

BTC, ETH, SOL and BNB prices in one call. No input needed, built for AI
agents that just need to know what the market is doing right now.

- **Endpoint:** `POST /prices` — empty body works
- **Optional:** `{"symbols": ["BTC", "XRP", "DOGE"]}` for up to 10 other coins
- **Returns:** price in USD, 24h change percent, 24h high, low and volume, plus a timestamp
- **Price:** $0.001 per call, USDC on Base, paid with [x402](https://x402.org). No account, no API key.

```json
{
  "timestamp": "2026-12-20T07:43:00.000Z",
  "source": "binance",
  "prices": {
    "BTC": { "price_usd": 46538.01, "change_24h_pct": -1.224, "high_24h": 47478, "low_24h": 46147.98, "volume_24h_usd": 583899143.68 },
    "ETH": { "...": "..." }, "SOL": { "...": "..." }, "BNB": { "...": "..." }
  }
}
```

Data comes from Binance public market data, with CoinGecko as fallback.
If both are unreachable the call is not charged — payment settles only
after the data is in hand.

Machine-readable: `/openapi.json` and `/.well-known/x402`.

## Run it

Zero dependencies, Node 20+.

```
node server.js        # local, port 4242
```

Deploys as-is on Vercel (`api/` functions + `vercel.json` rewrites).
