# Building Lacuna Lens: A Vector Database Debugger for RAG Memory

What if a vector database UI did not stop at "collection exists" and "here are some records"?

That is the premise behind Lacuna Lens: a browser-based debugger for vector databases that treats embeddings as something you can inspect, navigate, compare, and diagnose. The goal is not to make a pretty scatter plot. The goal is to answer the question every RAG system eventually asks:

```text
Why did retrieval fail when the data looks like it is there?
```

The first target is ChromaDB, because that is what `~/dnd.ai` uses for campaign memory. But the architecture should not belong to Chroma. Chroma is adapter number one. Qdrant, Pinecone, Weaviate, Milvus, LanceDB, pgvector, and other stores should fit behind the same normalized dataset contract.

## The Problem

Vector database failures are often invisible from normal database tooling.

A collection can have the right count. The records can have IDs. The embeddings can have the expected dimension. Queries can return results. And still, the system can answer badly because the nearest neighbors are weak, the metadata filter removed the useful chunks, the embedding model changed halfway through ingestion, or duplicated boilerplate forms a dense clump that crowds out real evidence.

For `dnd.ai`, this is not abstract. Chroma is the memory layer behind campaign chat, lore lookup, session recall, audio transcription search, canon relationships, and reference RAG evaluation. When retrieval fails there, the assistant may:

- hallucinate a campaign event
- miss a session that exists in Mongo but not Chroma
- retrieve raw transcript fragments when structured event memory is required
- fail to connect aliases, titles, or nicknames to canon entities
- answer from the wrong campaign because metadata filtering is incomplete
- abstain because evidence exists but is clustered or indexed poorly

That is what Lacuna Lens is for.

## The Shape of the System

The core idea is simple: every vector database adapter should produce the same internal record shape.

```ts
type VectorRecord = {
  id: string;
  vector: number[];
  document?: string;
  metadata: Record<string, unknown>;
  sourceCollection: string;
  adapterKind: string;
};
```

Once records are normalized, the rest of the tool can ignore whether the source was Chroma, Qdrant, Pinecone, or something else.

The pipeline is:

```text
adapter -> normalized records -> projection -> clustering -> diagnostics -> graph
```

The adapter layer fetches collections, pages through records, and preserves database-specific metadata. The analysis layer computes 3D coordinates, nearest-neighbor structure, clusters, density scores, and diagnostic flags. The visualization layer renders the result as a navigable point cloud. The UI floats over the graph so the user can inspect points, highlight clusters, search metadata, and compare suspicious regions without leaving the spatial view.

## Why 3D

A table can show individual records. A 2D chart can show a rough projection. A 3D view gives the user room to inspect density, separation, and outliers without immediately flattening everything into one plane.

The projection cannot be trusted blindly. Gaps can be projection artifacts. So Lacuna Lens should support multiple projection modes:

- PCA 3D for a fast, stable overview
- UMAP 3D for local neighborhood structure
- PaCMAP or TriMap for cluster separation
- graph layout for nearest-neighbor topology
- t-SNE only for small datasets

Switching projections is part of the debugging workflow. If a gap exists only in one projection, it is suspicious. If the same records are sparse across PCA, UMAP, and neighbor distance, the problem is more likely real.

## The DnD.ai Case Study

The useful test case is campaign memory.

`dnd.ai` already has several pieces that map directly into Lacuna Lens:

- `app/services/chromadb_client_factory.py` centralizes Chroma access and tries to prevent memory drift by sharing one client.
- `app/services/rag_service.py` queries campaign memory collections and returns retrieval metadata.
- `app/services/chroma_observability.py` computes per-campaign Chroma counts and duplicate source-key groups.
- `dnd-ai-frontend/src/services/api.ts` exposes `ChatResponse.retrieval`, including request ID, scope, owner-filter state, collection counts, sources, scores, previews, and retrieval latency.
- `CampaignChatReadiness` reports transcript/lore/index counts and readiness issues.
- `tests/fixtures/reference_rag_eval_cases.json` defines expected retrieval behavior for grounded answers, abstention, session resolution, timeline recall, player action recall, canon alias expansion, and canon relationship lookup.

Those are not just implementation details. They are the product surface.

If a campaign chat answer fails, Lacuna Lens should let a developer paste the query or load the trace and see:

```json
{
  "query": "What mistake did Mira make last session?",
  "resolved_session_id": "session_1",
  "collections": {
    "session_events": 1,
    "session_transcripts": 0,
    "campaign_codex": 0
  },
  "sources": [
    {
      "collection": "session_events",
      "id": "event_1",
      "score": 0.82
    }
  ]
}
```

Then the graph should highlight those retrieved points, their neighbors, the surrounding cluster, and any nearby records that should have been retrieved but were not.

## Collection Roles Matter

For this workload, collection names carry meaning. A raw transcript window is not equivalent to a structured event. A codex entity is not equivalent to a campaign timeline entry.

Lacuna Lens should treat these roles as first-class visual categories:

- `session_transcripts`: raw or chunked session text
- `audio_transcriptions`: transcript windows from audio processing
- `session_events`: structured event memory
- `session_summaries`: structured summaries
- `story_timeline`: campaign-level chronological memory
- `parent_session_transcript`: broader transcript context
- `campaign_codex`: canon entities, lore, relationships, and campaign facts
- `canon_relationships`: relationship graph memory where present

This lets the UI expose cross-collection problems. For example, if a recent-events query only retrieves `session_transcripts`, the answer may need to abstain because there is no structured evidence. If `campaign_codex` points cluster far away from the session events that mention the same character, alias expansion may be broken.

## What the Tool Should Catch

The diagnostics should be opinionated. A debugger that only renders points leaves too much work to the user.

Lacuna Lens should compute and expose:

- weak nearest-neighbor neighborhoods
- low local density
- high average top-k distance
- duplicate pressure and boilerplate clumps
- metadata coverage gaps
- over-selective filter risk
- source and collection skew
- chunk length outliers
- isolated chunks from the same source document
- embedding provider/model drift
- distance metric mismatch suspicion
- query traces with weak or missing evidence

For `dnd.ai`, the important versions are even more concrete:

- raw transcript fallback without structured session memory
- missing `campaign_id`, `session_id`, `session_number`, or owner metadata
- missing expected session records
- duplicate source-key groups
- lore or codex overrepresentation
- canon alias records far from their expected event records
- evidence sufficiency below the threshold needed to answer safely
- local PersistentClient or in-memory Chroma fallback when HTTP Chroma was expected
- remote Docker container churn breaking a tunnel

These should appear as visible overlays: suspicious clusters, highlighted gaps, metadata heat, query trace pins, and warnings attached to the actual points.

## Remote Chroma Is Part of the Product

The local demo path is easy: point Lacuna Lens at Chroma on `localhost`.

The real path is messier. For the current VPS setup, Chroma runs inside Docker/Coolify. It may not be published directly on the host, so an SSH tunnel can expose it locally:

```bash
ssh -N -L 18001:<container-ip>:8000 nullwiz@178.105.143.193
```

Then Lacuna Lens connects to:

```text
http://127.0.0.1:18001
tenant: default_tenant
database: default_database
```

This works, but container IPs are fragile. When Coolify recreates the service, the tunnel may still point at a dead container. A better setup is one of:

- publish Chroma to a stable loopback-only port on the VPS
- run a Lacuna Lens backend in the same Docker network and address Chroma by service name
- expose a small read-only data plane next to Chroma
- keep SSH tunneling, but tunnel to a stable host-local port instead of a transient container IP

Remote support should be read-only by default. It should show the target host clearly, avoid logging full documents or secrets, cap large loads, and support cancellation.

## Performance Constraints

The browser can render a lot, but it should not pretend that every scale is the same problem.

The tiers are:

- 10k points: render all points
- 100k points: point sprites, binary transfer, and level of detail
- 1M points: progressive samples, tiles, and density grids
- 10M+ vectors: aggregate-first visualization, not raw point rendering

JSON will become painful quickly. The backend and browser should use Arrow IPC or a compact binary frame for vectors, coordinates, colors, cluster IDs, and diagnostic scores.

Rust is the right core for the durable version: projection, density, clustering, neighbor graph construction, diagnostics, Arrow/Parquet snapshots, and eventually a local or remote data plane. TypeScript owns the browser UI and renderer. Chroma remains the first adapter, not the center of the design.

## Where This Goes Next

The first useful version should connect to Chroma, load real collections, render a 3D point cloud, and expose enough diagnostics to explain bad retrieval.

After that, the work becomes less about drawing points and more about connecting retrieval behavior to geometry:

1. Query trace import from `dnd.ai`
2. Campaign readiness comparison against Chroma counts
3. Eval case overlays from the reference RAG fixtures
4. Collection-role coloring and filtering
5. Embedding identity checks per collection
6. Cluster highlighting and neighbor inspection
7. Remote connection profiles for tunneled and hosted Chroma
8. Rust analysis jobs and binary snapshots for larger datasets

The end state is a tool that makes vector memory debuggable. Not just visible. Debuggable.

If a RAG answer is wrong, Lacuna Lens should help answer exactly where the failure came from: missing data, bad metadata, poor chunking, weak neighborhoods, duplicate pressure, embedding drift, or a projection artifact.

That is the difference between a visualizer and a debugger.
