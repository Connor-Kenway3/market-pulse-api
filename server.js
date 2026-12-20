// Local run: node server.js  (Vercel uses api/ instead)
import http from "node:http";
import { handler } from "./lib/app.js";

const routes = {
  "/extract": handler("extract"),
  "/openapi.json": handler("openapi"),
  "/.well-known/x402": handler("wellknown"),
  "/": handler("root"),
};
const port = process.env.PORT || 4242;
http
  .createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    (routes[path] || ((q, s) => { s.writeHead(404, { "Content-Type": "application/json" }); s.end('{"error":"not found"}'); }))(req, res);
  })
  .listen(port, () => console.log(`Clean Text API on http://localhost:${port}`));
