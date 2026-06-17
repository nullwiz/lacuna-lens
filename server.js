import { createServer } from "node:http";
import { access, readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";

const root = await resolveStaticRoot();
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";

const mime = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".wasm", "application/wasm"]
]);

async function resolveStaticRoot() {
  const dist = resolve("dist");
  try {
    await access(join(dist, "index.html"));
    return dist;
  } catch {
    return resolve("public");
  }
}

function sendJson(res, code, body) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function safeFilePath(pathname) {
  const clean = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  const file = join(root, clean === "/" ? "index.html" : clean);
  if (!file.startsWith(root)) return null;
  return file;
}

async function proxyChroma(req, res, requestUrl) {
  const target = requestUrl.searchParams.get("target");
  if (!target) {
    sendJson(res, 400, { error: "Missing target query parameter." });
    return;
  }

  let targetUrl;
  try {
    targetUrl = new URL(target);
  } catch {
    sendJson(res, 400, { error: "Invalid target URL." });
    return;
  }

  if (!["http:", "https:"].includes(targetUrl.protocol)) {
    sendJson(res, 400, { error: "Only http and https targets are supported." });
    return;
  }

  const body = req.method === "GET" || req.method === "HEAD"
    ? undefined
    : await new Promise((resolveBody) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => resolveBody(Buffer.concat(chunks)));
    });

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers: {
        "content-type": req.headers["content-type"] || "application/json"
      },
      body
    });

    res.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") || "application/octet-stream",
      "access-control-allow-origin": "*"
    });
    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.end(buffer);
  } catch (error) {
    sendJson(res, 502, {
      error: "Could not reach ChromaDB.",
      detail: error instanceof Error ? error.message : String(error)
    });
  }
}

createServer(async (req, res) => {
  const requestUrl = new URL(req.url || "/", `http://${req.headers.host}`);

  if (requestUrl.pathname === "/api/chroma") {
    await proxyChroma(req, res, requestUrl);
    return;
  }

  const file = safeFilePath(requestUrl.pathname);
  if (!file) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  try {
    const info = await stat(file);
    if (info.isDirectory()) {
      const index = join(file, "index.html");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(await readFile(index));
      return;
    }
    res.writeHead(200, {
      "content-type": mime.get(extname(file)) || "application/octet-stream",
      "cache-control": "no-store"
    });
    createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
    res.end(await readFile(join(root, "index.html")));
  }
}).listen(port, host, () => {
  console.log(`Lacuna Lens running at http://${host}:${port}`);
});
