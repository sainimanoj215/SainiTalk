// Serves the built app like Firebase Hosting does: node dev/serve.mjs [folder] [port]. Also understands requests that
// carry the whole address, which the iOS Simulator sends when this Mac uses a proxy.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png" };
export const serve = (dir, port) => new Promise((ok) => {
  const s = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, "http://localhost").pathname));
    try {
      const file = path === "/" ? "/index.html" : path;
      const body = await readFile(join(dir, file));
      res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" }).end(body);
    } catch { res.writeHead(404).end(); }
  }).listen(port, () => ok(s));
});
if (process.argv[1] === new URL(import.meta.url).pathname) { await serve(process.argv[2] ?? "dist-test", +(process.argv[3] ?? 5191)); console.log("http://localhost:" + (process.argv[3] ?? 5191)); }
