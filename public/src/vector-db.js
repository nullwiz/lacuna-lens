export class VectorDBAdapter {
  constructor(config = {}) {
    this.config = config;
    this.kind = config.kind || "unknown";
    this.displayName = config.displayName || "Vector DB";
  }

  async test() {
    throw new Error("Adapter does not implement test().");
  }

  async listCollections() {
    throw new Error("Adapter does not implement listCollections().");
  }

  async getRecords(_collection, _options = {}) {
    throw new Error("Adapter does not implement getRecords().");
  }

  async queryRecords(_collection, _question, _options = {}) {
    throw new Error("Adapter does not implement queryRecords().");
  }
}

export class UnsupportedVectorAdapter extends VectorDBAdapter {
  constructor(kind, displayName) {
    super({ kind, displayName });
  }

  async test() {
    throw new Error(`${this.displayName} adapter is scaffolded but not implemented yet.`);
  }

  async listCollections() {
    throw new Error(`${this.displayName} adapter is scaffolded but not implemented yet.`);
  }

  async getRecords() {
    throw new Error(`${this.displayName} adapter is scaffolded but not implemented yet.`);
  }

  async queryRecords() {
    throw new Error(`${this.displayName} adapter is scaffolded but not implemented yet.`);
  }
}

export class ChromaHttpAdapter extends VectorDBAdapter {
  constructor(config) {
    super({ ...config, kind: "chroma", displayName: "ChromaDB HTTP" });
    this.baseUrl = trimSlash(config.baseUrl || "http://127.0.0.1:8001");
    this.tenant = config.tenant || "default_tenant";
    this.database = config.database || "default_database";
    this.useProxy = config.useProxy !== false;
    this.apiVersion = config.apiVersion || "auto";
  }

  endpoint(path, search = {}) {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(search)) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, value);
      }
    }
    if (!this.useProxy) return url.toString();
    return `/api/chroma?target=${encodeURIComponent(url.toString())}`;
  }

  async request(path, options = {}, search = {}) {
    const response = await fetch(this.endpoint(path, search), {
      ...options,
      headers: {
        "content-type": "application/json",
        ...(options.headers || {})
      }
    });
    const contentType = response.headers.get("content-type") || "";
    const body = contentType.includes("json") ? await response.json() : await response.text();
    if (!response.ok) {
      const detail = typeof body === "string"
        ? body
        : [body.error, body.message, body.detail].filter(Boolean).join(": ") || JSON.stringify(body);
      const error = new Error(detail || `Chroma request failed with ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body;
  }

  async test() {
    try {
      const version = await this.request("/api/v2/version");
      this.apiVersion = "v2";
      return version;
    } catch {
      const version = await this.request("/api/v1/version");
      this.apiVersion = "v1";
      return version;
    }
  }

  async listCollections() {
    if (this.apiVersion === "auto") await this.test();
    const collections = this.apiVersion === "v2"
      ? await this.request(`/api/v2/tenants/${encodeURIComponent(this.tenant)}/databases/${encodeURIComponent(this.database)}/collections`)
      : await this.request("/api/v1/collections", {}, {
        tenant: this.tenant,
        database: this.database
      });
    return normalizeChromaCollections(collections);
  }

  async getRecords(collection, options = {}) {
    if (this.apiVersion === "auto") await this.test();
    const limit = Number(options.limit || 6000);
    const offset = Number(options.offset || 0);
    const id = collection.id || collection.name;
    const path = this.apiVersion === "v2"
      ? `/api/v2/tenants/${encodeURIComponent(this.tenant)}/databases/${encodeURIComponent(this.database)}/collections/${encodeURIComponent(id)}/get`
      : `/api/v1/collections/${encodeURIComponent(id)}/get`;
    const body = await this.request(path, {
      method: "POST",
      body: JSON.stringify({
        include: ["documents", "metadatas", "embeddings"],
        limit,
        offset
      })
    });
    return normalizeChromaRecords(body, collection);
  }

  async queryRecords(collection, question, options = {}) {
    if (this.apiVersion === "auto") await this.test();
    const id = collection.id || collection.name;
    const path = this.apiVersion === "v2"
      ? `/api/v2/tenants/${encodeURIComponent(this.tenant)}/databases/${encodeURIComponent(this.database)}/collections/${encodeURIComponent(id)}/query`
      : `/api/v1/collections/${encodeURIComponent(id)}/query`;
    const queryEmbedding = options.queryEmbedding;
    if (!Array.isArray(queryEmbedding) || !queryEmbedding.length) {
      throw new Error("A query embedding is required for this Chroma server.");
    }
    const body = await this.request(path, {
      method: "POST",
      body: JSON.stringify({
        query_embeddings: [queryEmbedding],
        n_results: Number(options.limit || 12),
        include: ["documents", "metadatas", "distances"]
      })
    });
    return normalizeChromaQueryResults(body, collection);
  }
}

export class DemoVectorAdapter extends VectorDBAdapter {
  constructor(config = {}) {
    super({ ...config, kind: "demo", displayName: "Synthetic vector set" });
  }

  async test() {
    return { version: "demo" };
  }

  async listCollections() {
    return [
      {
        id: "demo-product-support",
        name: "product-support-knowledge",
        count: 6000,
        metadata: { source: "synthetic", shape: "clusters-with-lacunae" }
      },
      {
        id: "demo-policy-memory",
        name: "policy-memory-regression",
        count: 4200,
        metadata: { source: "synthetic", shape: "drift-and-duplicates" }
      }
    ];
  }

  async getRecords(collection, options = {}) {
    const count = Math.min(Number(options.limit || collection.count || 6000), 20000);
    return generateDemoRecords(collection.id || collection.name, count);
  }

  async queryRecords(collection, question, options = {}) {
    const records = await this.getRecords(collection, { limit: options.scanLimit || collection.count || 6000 });
    const terms = String(question || "").toLowerCase().split(/\s+/).filter(Boolean);
    return records
      .map((record) => {
        const haystack = [record.id, record.document, JSON.stringify(record.metadata)].join(" ").toLowerCase();
        const score = terms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0);
        return { ...record, score, distance: 1 / Math.max(1, score + 1) };
      })
      .filter((record) => record.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Number(options.limit || 12));
  }
}

export function createAdapter(kind, config = {}) {
  switch (kind) {
    case "demo":
      return new DemoVectorAdapter(config);
    case "chroma":
      return new ChromaHttpAdapter(config);
    case "qdrant":
      return new UnsupportedVectorAdapter("qdrant", "Qdrant");
    case "pinecone":
      return new UnsupportedVectorAdapter("pinecone", "Pinecone");
    case "weaviate":
      return new UnsupportedVectorAdapter("weaviate", "Weaviate");
    case "milvus":
      return new UnsupportedVectorAdapter("milvus", "Milvus");
    case "lancedb":
      return new UnsupportedVectorAdapter("lancedb", "LanceDB");
    default:
      return new UnsupportedVectorAdapter(kind, kind);
  }
}

function trimSlash(value) {
  return String(value).replace(/\/+$/, "");
}

function normalizeChromaCollections(collections) {
  if (!Array.isArray(collections)) return [];
  return collections.map((collection, index) => ({
    id: collection.id || collection.name || `collection-${index}`,
    name: collection.name || collection.id || `Collection ${index + 1}`,
    count: collection.count,
    metadata: collection.metadata || {}
  }));
}

function normalizeChromaRecords(payload, collection) {
  const ids = payload.ids || [];
  const embeddings = payload.embeddings || [];
  const documents = payload.documents || [];
  const metadatas = payload.metadatas || [];
  const records = [];

  for (let index = 0; index < ids.length; index += 1) {
    const vector = embeddings[index];
    if (!Array.isArray(vector) || vector.length < 3) continue;
    records.push({
      id: String(ids[index]),
      vector: vector.map(Number),
      document: documents[index] || "",
      metadata: metadatas[index] || {},
      collection: collection.name
    });
  }
  return records;
}

function normalizeChromaQueryResults(payload, collection) {
  const ids = Array.isArray(payload.ids?.[0]) ? payload.ids[0] : payload.ids || [];
  const documents = Array.isArray(payload.documents?.[0]) ? payload.documents[0] : payload.documents || [];
  const metadatas = Array.isArray(payload.metadatas?.[0]) ? payload.metadatas[0] : payload.metadatas || [];
  const distances = Array.isArray(payload.distances?.[0]) ? payload.distances[0] : payload.distances || [];

  return ids.map((id, index) => ({
    id: String(id),
    document: documents[index] || "",
    metadata: metadatas[index] || {},
    distance: Number(distances[index] ?? 0),
    score: 1 - Number(distances[index] ?? 0),
    collection: collection.name
  }));
}

function generateDemoRecords(seedText, count) {
  const random = mulberry32(hashString(seedText));
  const dims = 96;
  const clusterCount = seedText.includes("policy") ? 8 : 10;
  const centers = [];

  for (let c = 0; c < clusterCount; c += 1) {
    centers.push(Array.from({ length: dims }, () => randomNormal(random) * 0.75));
  }

  const records = [];
  for (let i = 0; i < count; i += 1) {
    const bridge = i % 37 === 0;
    const duplicate = i % 61 === 0;
    const outlier = i % 89 === 0;
    const primary = Math.floor(random() * clusterCount);
    const secondary = (primary + 1 + Math.floor(random() * (clusterCount - 1))) % clusterCount;
    const vector = new Array(dims);

    for (let d = 0; d < dims; d += 1) {
      const centerValue = bridge
        ? centers[primary][d] * 0.58 + centers[secondary][d] * 0.42
        : centers[primary][d];
      const spread = outlier ? 1.35 : duplicate ? 0.035 : bridge ? 0.21 : 0.14 + random() * 0.08;
      vector[d] = centerValue + randomNormal(random) * spread;
    }

    const topic = `topic-${String(primary + 1).padStart(2, "0")}`;
    const kind = outlier ? "outlier" : bridge ? "bridge" : duplicate ? "near-duplicate" : "normal";
    records.push({
      id: `${seedText}-${i.toString().padStart(5, "0")}`,
      vector,
      document: `${kind} chunk for ${topic}. This synthetic record exists to exercise cluster, density, and gap navigation.`,
      metadata: {
        topic,
        kind,
        source: i % 7 === 0 ? "batch-b" : "batch-a",
        tokens: 120 + Math.floor(random() * 900)
      },
      collection: seedText
    });
  }

  return records;
}

function hashString(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  return function next() {
    let t = seed += 0x6D2B79F5;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomNormal(random) {
  const u = Math.max(random(), 1e-9);
  const v = Math.max(random(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
