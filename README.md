# Clean Text API

URL in, clean text out. Built for AI agents that need to read a web page
without the HTML around it.

- **Endpoint:** `POST /extract` with `{"url": "https://example.com"}`
- **Returns:** title, clean readable text (up to 20,000 characters), up to 50 links
- **Price:** $0.001 per call, USDC on Base, paid with [x402](https://x402.org). No account, no API key.
- Failed fetches are not charged — payment settles only after the page is read.

Machine-readable: [`/openapi.json`](/openapi.json) and [`/.well-known/x402`](/.well-known/x402).

## Example

Unpaid calls get the price quote back:

```
$ curl -i -X POST https://<host>/extract -H 'content-type: application/json' \
    -d '{"url":"https://example.com"}'
HTTP/1.1 402 Payment Required
```

Any x402 client (for example the `vapi` CLI) signs the $0.001 payment and
retries automatically.

## Safety

Only public http(s) pages. Private, internal and credentialed URLs are
rejected, redirects are re-checked at every hop, and fetches are capped by
time (8s) and size (1.5 MB).

## Run it

Zero dependencies, Node 20+.

```
node server.js        # local, port 4242
```

Deploys as-is on Vercel (`api/` functions + `vercel.json` rewrites).
