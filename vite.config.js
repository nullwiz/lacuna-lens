import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

function sendJson(res, code, body) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function chromaProxy(req, res, url) {
  const target = url.searchParams.get("target");
  if (!target) return sendJson(res, 400, { error: "Missing target query parameter." });

  let targetUrl;
  try {
    targetUrl = new URL(target);
  } catch {
    return sendJson(res, 400, { error: "Invalid target URL." });
  }

  if (!["http:", "https:"].includes(targetUrl.protocol)) {
    return sendJson(res, 400, { error: "Only http and https targets are supported." });
  }

  const body = req.method === "GET" || req.method === "HEAD"
    ? undefined
    : await new Promise((resolve) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => resolve(Buffer.concat(chunks)));
    });

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers: { "content-type": req.headers["content-type"] || "application/json" },
      body
    });
    res.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") || "application/octet-stream"
    });
    res.end(Buffer.from(await upstream.arrayBuffer()));
  } catch (error) {
    sendJson(res, 502, {
      error: "Could not reach ChromaDB.",
      detail: error instanceof Error ? error.message : String(error)
    });
  }
}

export default defineConfig({
  plugins: [
    react(),
    {
      name: "lacuna-chroma-proxy",
      configureServer(server) {
        server.middlewares.use("/api/chroma", (req, res) => {
          const url = new URL(req.url || "", "http://127.0.0.1");
          chromaProxy(req, res, url);
        });
      }
    }
  ],
  server: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: false
  }
});
