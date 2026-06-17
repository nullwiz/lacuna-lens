import { useEffect, useMemo, useRef, useState } from "react";
import { Database, Download, Maximize2, Moon, RefreshCw, Search, Send, Sun, X } from "lucide-react";
import { createAdapter } from "../public/src/vector-db.js";
import { analyzeDataset, highlightClusterColors, highlightRecordColors, nearestNeighbors, recolorAnalysis } from "../public/src/analysis.js";
import { createVectorDataset, filterDataset, makeCollectionComparison, summarizeClusters } from "../public/src/model.js";
import { VisualizationEngine } from "../public/src/visualization.js";
import { packAnalysisFrame } from "../public/src/binary-frame.js";
import { Button } from "./components/ui/button";
import { Input, Label } from "./components/ui/input";
import { Select, SelectItem } from "./components/ui/select";
import { ScrollArea } from "./components/ui/scroll-area";
import { ReactBitsSurface } from "./components/ReactBitsSurface";
import { computeDiagnostics } from "./lib/diagnostics";
import { DEFAULT_MODEL, embedQuestion } from "./lib/embedder";
import { formatCount } from "./lib/utils";

const chromaConfig = {
  baseUrl: "http://127.0.0.1:8001",
  tenant: "default_tenant",
  database: "default_database",
  useProxy: true
};

export default function App() {
  const canvasRef = useRef(null);
  const vizRef = useRef(null);
  const [theme, setTheme] = useState(localStorage.getItem("lacuna-theme") || "dark");
  const [sourceKind, setSourceKind] = useState("chroma");
  const [connection, setConnection] = useState(() => ({
    baseUrl: localStorage.getItem("lacuna-chroma-url") || chromaConfig.baseUrl,
    tenant: localStorage.getItem("lacuna-chroma-tenant") || chromaConfig.tenant,
    database: localStorage.getItem("lacuna-chroma-database") || chromaConfig.database
  }));
  const [adapter, setAdapter] = useState(() => createAdapter("chroma", { ...chromaConfig, ...connection }));
  const [collections, setCollections] = useState([]);
  const [activeCollection, setActiveCollection] = useState(null);
  const [dataset, setDataset] = useState(null);
  const [analysis, setAnalysis] = useState(null);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [status, setStatus] = useState("Connecting to Chroma");
  const [loading, setLoading] = useState(false);
  const [recordLimit, setRecordLimit] = useState(6000);
  const [sampleSize, setSampleSize] = useState(12000);
  const [projectionMode, setProjectionMode] = useState("pca");
  const [densityRadius, setDensityRadius] = useState(24);
  const [pointSize, setPointSize] = useState(12);
  const [colorMode, setColorMode] = useState("cluster");
  const [query, setQuery] = useState("");
  const [metadataFilter, setMetadataFilter] = useState("");
  const [semanticQuestion, setSemanticQuestion] = useState("");
  const [queryResults, setQueryResults] = useState([]);
  const [querying, setQuerying] = useState(false);
  const [comparisonTarget, setComparisonTarget] = useState("");
  const [comparison, setComparison] = useState(null);
  const [hover, setHover] = useState(null);
  const [highlightedCluster, setHighlightedCluster] = useState(null);
  const [inspectorModal, setInspectorModal] = useState(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("lacuna-theme", theme);
    vizRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (!canvasRef.current || vizRef.current) return;
    vizRef.current = new VisualizationEngine(canvasRef.current);
    vizRef.current.setPointSize(pointSize);
    vizRef.current.setTheme(theme);
  }, [pointSize, theme]);

  useEffect(() => {
    connectDefault();
  }, []);

  useEffect(() => {
    if (!dataset) return;
    runAnalysis(dataset);
  }, [dataset, projectionMode, densityRadius, sampleSize, query, metadataFilter]);

  useEffect(() => {
    if (!analysis) return;
    const next = recolorAnalysis(analysis, colorMode);
    setAnalysis(next);
    vizRef.current?.updateColors(next.colors);
  }, [colorMode]);

  useEffect(() => {
    vizRef.current?.setPointSize(pointSize);
  }, [pointSize]);

  useEffect(() => {
    function closeOnEscape(event) {
      if (event.key === "Escape") setInspectorModal(null);
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, []);

  const selectedRecord = analysis?.records[selectedIndex] || null;
  const neighbors = useMemo(
    () => analysis && selectedIndex >= 0 ? nearestNeighbors(analysis, selectedIndex, 8) : [],
    [analysis, selectedIndex]
  );
  const clusters = useMemo(() => summarizeClusters(analysis), [analysis]);
  const diagnostics = useMemo(() => computeDiagnostics(analysis), [analysis]);

  async function connectDefault() {
    await connect("chroma", { ...chromaConfig, ...connection });
  }

  async function connect(kind, config = {}) {
    if (kind === "chroma") {
      localStorage.setItem("lacuna-chroma-url", config.baseUrl || chromaConfig.baseUrl);
      localStorage.setItem("lacuna-chroma-tenant", config.tenant || chromaConfig.tenant);
      localStorage.setItem("lacuna-chroma-database", config.database || chromaConfig.database);
    }
    const nextAdapter = createAdapter(kind, config);
    setAdapter(nextAdapter);
    setSourceKind(kind);
    setLoading(true);
    setStatus(kind === "chroma" ? "Connecting to Chroma" : "Loading source");
    try {
      await nextAdapter.test();
      const nextCollections = await nextAdapter.listCollections();
      setCollections(nextCollections);
      setComparisonTarget(nextCollections[1]?.id || nextCollections[0]?.id || "");
      if (nextCollections[0]) await loadCollection(nextAdapter, nextCollections[0]);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  async function loadCollection(currentAdapter, collection) {
    setActiveCollection(collection);
    setStatus(`Loading ${collection.name}`);
    const records = await currentAdapter.getRecords(collection, { limit: Number(recordLimit) });
    setDataset(createVectorDataset(records, collection, currentAdapter));
  }

  function runAnalysis(sourceDataset) {
    const filtered = filterDataset(sourceDataset, query, metadataFilter);
    setStatus("Analyzing vectors");
    const next = analyzeDataset(filtered, {
      densityRadius: Number(densityRadius),
      sampleSize: Number(sampleSize),
      projectionMode,
      colorMode,
      neighborK: 10
    });
    setAnalysis(next);
    setSelectedIndex(-1);
    setHighlightedCluster(null);
    setQueryResults([]);
    setInspectorModal(null);
    vizRef.current?.setData(next);
    setStatus(`${formatCount(next.records.length)} rendered, ${formatCount(next.totalRecords)} loaded, ${next.durationMs} ms`);
  }

  function handleCanvasClick(event) {
    const index = vizRef.current?.pick(event.clientX, event.clientY);
    if (index >= 0) {
      setSelectedIndex(index);
      vizRef.current?.setSelected(index);
    }
  }

  function handleCanvasMove(event) {
    const index = vizRef.current?.pick(event.clientX, event.clientY, 9);
    if (index == null || index < 0 || !analysis?.records[index]) {
      setHover(null);
      return;
    }
    setHover({
      x: event.clientX + 14,
      y: event.clientY + 14,
      record: analysis.records[index],
      cluster: analysis.clusters[index],
      gap: analysis.gapScores[index] || 0
    });
  }

  async function compareCollections() {
    const other = collections.find((collection) => collection.id === comparisonTarget);
    if (!other || !analysis) return;
    setLoading(true);
    setStatus(`Comparing ${other.name}`);
    try {
      const records = await adapter.getRecords(other, { limit: Number(recordLimit) });
      const nextDataset = filterDataset(createVectorDataset(records, other, adapter), query, metadataFilter);
      const otherAnalysis = analyzeDataset(nextDataset, {
        densityRadius: Number(densityRadius),
        sampleSize: Number(sampleSize),
        projectionMode,
        colorMode,
        neighborK: 10
      });
      setComparison(makeCollectionComparison(analysis, otherAnalysis));
      setStatus("Comparison ready");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  async function askChroma() {
    const question = semanticQuestion.trim();
    if (!activeCollection || !question) return;
    setQuerying(true);
    setStatus(`Embedding question with ${DEFAULT_MODEL}`);
    try {
      const queryEmbedding = await embedQuestion(question);
      if (dataset?.dimensions && queryEmbedding.length !== dataset.dimensions) {
        throw new Error(`Query embedding dimension ${queryEmbedding.length} does not match collection dimension ${dataset.dimensions}.`);
      }
      setStatus(`Querying Chroma with ${queryEmbedding.length}D embedding`);
      const results = await adapter.queryRecords(activeCollection, question, {
        limit: 12,
        queryEmbedding,
        records: dataset?.records || []
      });
      const indexedResults = matchQueryResults(results);
      setQueryResults(indexedResults);
      const matchedIndices = indexedResults
        .map((result) => result.graphIndex)
        .filter((index) => index >= 0);
      if (analysis) {
        vizRef.current?.updateColors(highlightRecordColors(analysis, matchedIndices, colorMode));
      }
      if (matchedIndices[0] != null) {
        setSelectedFromList(matchedIndices[0]);
        setInspectorModal(makeInspectorPayload(indexedResults[0]));
      }
      setStatus(`${results.length} query results, ${matchedIndices.length} visible in loaded graph`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setQuerying(false);
    }
  }

  function matchQueryResults(results) {
    const byId = new Map((analysis?.records || []).map((record, index) => [record.id, index]));
    return results.map((result) => ({
      ...result,
      graphIndex: byId.has(result.id) ? byId.get(result.id) : -1
    }));
  }

  function inspectQueryResult(result) {
    if (result.graphIndex >= 0) setSelectedFromList(result.graphIndex);
    setInspectorModal(makeInspectorPayload(result));
  }

  function makeInspectorPayload(result) {
    if (!result) return null;
    const graphRecord = result.graphIndex >= 0 ? analysis?.records[result.graphIndex] : null;
    const index = result.graphIndex ?? -1;
    return {
      id: result.id,
      result,
      record: graphRecord || {
        id: result.id,
        document: result.document || "",
        metadata: result.metadata || {},
        sourceCollection: result.collection || activeCollection?.name || "unknown"
      },
      graphIndex: index,
      cluster: index >= 0 ? analysis?.clusters[index] : null,
      density: index >= 0 ? analysis?.density[index] : null,
      gapScore: index >= 0 ? analysis?.gapScores[index] : null
    };
  }

  function exportFrame() {
    if (!analysis) return;
    const blob = new Blob([packAnalysisFrame(analysis)], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `lacuna-lens-${Date.now()}.lacu`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function highlightCluster(clusterId) {
    setHighlightedCluster(clusterId);
    if (!analysis) return;
    vizRef.current?.updateColors(highlightClusterColors(analysis, clusterId, colorMode));
    setStatus(clusterId == null ? "Cluster highlight cleared" : `Cluster ${clusterId} highlighted`);
  }

  function clearQuerySelection() {
    setQueryResults([]);
    setSelectedIndex(-1);
    setInspectorModal(null);
    setHighlightedCluster(null);
    if (analysis) {
      vizRef.current?.setSelected(-1);
      vizRef.current?.updateColors(recolorAnalysis(analysis, colorMode).colors);
    }
    setStatus("Query selection cleared");
  }

  return (
    <div className="app">
      <ReactBitsSurface theme={theme} />
      <canvas
        ref={canvasRef}
        className="graph-canvas"
        onClick={handleCanvasClick}
        onMouseMove={handleCanvasMove}
        onMouseLeave={() => setHover(null)}
      />

      <section className="overlay top-command">
        <div className="title-block">
          <div className="eyebrow"><Database size={13} /> {sourceKind === "chroma" ? "ChromaDB" : "Demo"}</div>
          <h1>{activeCollection?.name || "No collection"}</h1>
          <p>{status}</p>
        </div>
        <div className="command-actions">
          <Button variant="secondary" size="sm" onClick={() => setTheme(theme === "light" ? "dark" : "light")}>
            {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
            {theme === "light" ? "Dark" : "Light"}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => activeCollection && loadCollection(adapter, activeCollection)}>
            <RefreshCw size={15} /> Reload
          </Button>
          <Button variant="secondary" size="sm" onClick={() => vizRef.current?.fit()}>
            <Maximize2 size={15} /> Fit
          </Button>
          <Button size="sm" onClick={exportFrame}>
            <Download size={15} /> Export
          </Button>
        </div>
      </section>

      <section className="overlay source-panel">
        <PanelHeader title="Source" meta={loading ? "busy" : "ready"} />
        <ControlGrid>
          <Label>Adapter</Label>
          <Select value={sourceKind} onValueChange={(value) => {
            if (value === "chroma") connect("chroma", { ...chromaConfig, ...connection });
            else if (value === "demo") connect("demo");
            else setStatus(`${value} adapter is not implemented`);
          }}>
            <SelectItem value="chroma">ChromaDB HTTP</SelectItem>
            <SelectItem value="demo">Synthetic data</SelectItem>
            <SelectItem value="qdrant">Qdrant</SelectItem>
            <SelectItem value="pinecone">Pinecone</SelectItem>
            <SelectItem value="weaviate">Weaviate</SelectItem>
            <SelectItem value="milvus">Milvus</SelectItem>
            <SelectItem value="lancedb">LanceDB</SelectItem>
          </Select>
          <div className="connection-grid">
            <Input
              value={connection.baseUrl}
              onChange={(event) => setConnection((current) => ({ ...current, baseUrl: event.target.value }))}
              spellCheck="false"
            />
            <Input
              value={connection.tenant}
              onChange={(event) => setConnection((current) => ({ ...current, tenant: event.target.value }))}
              spellCheck="false"
            />
            <Input
              value={connection.database}
              onChange={(event) => setConnection((current) => ({ ...current, database: event.target.value }))}
              spellCheck="false"
            />
          </div>
          <Button
            size="sm"
            onClick={() => connect("chroma", {
              baseUrl: connection.baseUrl.trim(),
              tenant: connection.tenant.trim(),
              database: connection.database.trim(),
              useProxy: true
            })}
          >
            Connect
          </Button>
        </ControlGrid>

        <PanelHeader title="Collections" meta={collections.length} />
        <ScrollArea className="collection-scroll">
          <div className="row-stack">
            {collections.map((collection) => (
              <button
                key={collection.id}
                className={`data-row ${activeCollection?.id === collection.id ? "active" : ""}`}
                onClick={() => loadCollection(adapter, collection)}
              >
                <span>{collection.name}</span>
                <small>{collection.count ? `${formatCount(collection.count)} records` : "count unavailable"}</small>
              </button>
            ))}
          </div>
        </ScrollArea>
      </section>

      <section className="overlay analysis-panel">
        <PanelHeader title="Analysis" meta={analysis?.lod?.tier || "idle"} />
        <ControlGrid>
          <Label>Projection</Label>
          <Select value={projectionMode} onValueChange={setProjectionMode}>
            <SelectItem value="pca">PCA 3D</SelectItem>
            <SelectItem value="umap">UMAP-style</SelectItem>
            <SelectItem value="pacmap">PaCMAP-style</SelectItem>
            <SelectItem value="graph">Similarity graph</SelectItem>
            <SelectItem value="variance">Variance axes</SelectItem>
          </Select>
          <Label>Color</Label>
          <Select value={colorMode} onValueChange={setColorMode}>
            <SelectItem value="cluster">Cluster</SelectItem>
            <SelectItem value="density">Density</SelectItem>
            <SelectItem value="gap">Gap score</SelectItem>
          </Select>
          <Label value={pointSize}>Point size</Label>
          <input className="ll-range" type="range" min="1" max="64" value={pointSize} onChange={(event) => setPointSize(event.target.value)} />
          <Label value={densityRadius}>Density radius</Label>
          <input className="ll-range" type="range" min="10" max="40" value={densityRadius} onChange={(event) => setDensityRadius(event.target.value)} />
          <div className="split-controls">
            <div>
              <Label>Limit</Label>
              <Input type="number" value={recordLimit} onChange={(event) => setRecordLimit(event.target.value)} />
            </div>
            <div>
              <Label>Sample</Label>
              <Input type="number" value={sampleSize} onChange={(event) => setSampleSize(event.target.value)} />
            </div>
          </div>
        </ControlGrid>
      </section>

      <section className="overlay search-panel">
        <div className="search-line">
          <Search size={15} />
          <Input
            value={semanticQuestion}
            onChange={(event) => setSemanticQuestion(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") askChroma();
            }}
            placeholder="Ask Chroma a question"
          />
          <Button size="sm" onClick={askChroma} disabled={querying || !semanticQuestion.trim()}>
            <Send size={14} />
            Ask
          </Button>
        </div>
        {queryResults.length ? (
          <div className="query-result-block">
            <div className="query-result-actions">
              <span>{queryResults.length} results</span>
              <button onClick={clearQuerySelection}>Clear</button>
            </div>
            <div className="query-results">
              {queryResults.slice(0, 5).map((result, index) => (
                <button
                  key={`${result.id}-${index}`}
                  className={`query-result ${result.graphIndex >= 0 ? "visible" : ""}`}
                  onClick={() => inspectQueryResult(result)}
                >
                  <span>{result.id}</span>
                  <small>{result.graphIndex >= 0 ? "visible" : "not loaded"} · distance {Number(result.distance || 0).toFixed(3)}</small>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="search-line">
          <Search size={15} />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search id, text, metadata" />
        </div>
        <Input value={metadataFilter} onChange={(event) => setMetadataFilter(event.target.value)} placeholder="metadata filter, e.g. source=session_events" />
      </section>

      <section className="overlay metrics-strip">
        <Metric label="rendered" value={`${formatCount(analysis?.records.length)} / ${formatCount(analysis?.totalRecords)}`} />
        <Metric label="clusters" value={formatCount(analysis?.clusterCount)} />
        <Metric label="gaps" value={formatCount(analysis?.gaps.length)} />
      </section>

      <section className="overlay inspector-panel">
        <PanelHeader
          title="Inspector"
          meta={highlightedCluster == null ? (selectedRecord ? `#${selectedIndex}` : "none") : `cluster ${highlightedCluster}`}
          action={highlightedCluster == null ? null : <button onClick={() => highlightCluster(null)}>Clear</button>}
        />
        <ScrollArea className="inspector-scroll">
          {selectedRecord ? (
            <div className="detail-stack">
              <Detail label="ID" value={selectedRecord.id} />
              <Detail label="Collection" value={selectedRecord.sourceCollection} />
              <Detail label="Cluster" value={analysis.clusters[selectedIndex]} />
              <Detail label="Density / gap" value={`${analysis.density[selectedIndex]} / ${(analysis.gapScores[selectedIndex] || 0).toFixed(3)}`} />
              <Detail label="Document" value={selectedRecord.document || "No document"} />
              <Detail label="Metadata" value={JSON.stringify(selectedRecord.metadata || {}, null, 2)} pre />
            </div>
          ) : (
            <div className="empty-state">Select a point or gap.</div>
          )}
        </ScrollArea>

        <TabsLike
          gaps={analysis?.gaps || []}
          clusters={clusters}
          issues={analysis?.issues || []}
          diagnostics={diagnostics}
          neighbors={neighbors}
          onSelect={setSelectedFromList}
          onCluster={highlightCluster}
          highlightedCluster={highlightedCluster}
        />

        <div className="compare-block">
          <PanelHeader title="Compare" meta={comparison ? "ready" : "off"} />
          <Select value={comparisonTarget} onValueChange={setComparisonTarget}>
            {collections.map((collection) => (
              <SelectItem key={collection.id} value={collection.id}>{collection.name}</SelectItem>
            ))}
          </Select>
          <Button variant="secondary" size="sm" onClick={compareCollections}>Compare</Button>
          {comparison ? (
            <div className="compare-grid">
              <span>points</span><strong>{comparison.pointDelta}</strong>
              <span>clusters</span><strong>{comparison.clusterDelta}</strong>
              <span>gaps</span><strong>{comparison.gapDelta}</strong>
            </div>
          ) : null}
        </div>
      </section>

      {hover ? (
        <div className="hover-card" style={{ left: hover.x, top: hover.y }}>
          <strong>{hover.record.id}</strong>
          <span>cluster {hover.cluster}, gap {hover.gap.toFixed(2)}</span>
        </div>
      ) : null}

      {inspectorModal ? (
        <RecordInspectorModal
          payload={inspectorModal}
          onClose={() => setInspectorModal(null)}
        />
      ) : null}
    </div>
  );

  function setSelectedFromList(index) {
    setSelectedIndex(index);
    vizRef.current?.setSelected(index);
  }
}

function RecordInspectorModal({ payload, onClose }) {
  const record = payload.record;
  const result = payload.result;
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="record-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Query result inspector"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="record-modal-header">
          <div>
            <span>Query Result</span>
            <h2>{record.id}</h2>
          </div>
          <Button variant="secondary" size="icon" onClick={onClose} aria-label="Close inspector">
            <X size={16} />
          </Button>
        </div>

        <div className="record-modal-stats">
          <Metric label="distance" value={Number(result.distance || 0).toFixed(4)} />
          <Metric label="graph" value={payload.graphIndex >= 0 ? `#${payload.graphIndex}` : "not loaded"} />
          <Metric label="cluster" value={payload.cluster ?? "n/a"} />
          <Metric label="gap" value={payload.gapScore == null ? "n/a" : payload.gapScore.toFixed(3)} />
        </div>

        <ScrollArea className="record-modal-scroll">
          <div className="record-modal-body">
            <Detail label="Collection" value={record.sourceCollection || result.collection || "unknown"} />
            {payload.density != null ? <Detail label="Density" value={payload.density} /> : null}
            <Detail label="Document" value={record.document || result.document || "No document"} pre />
            <Detail label="Metadata" value={JSON.stringify(record.metadata || result.metadata || {}, null, 2)} pre />
          </div>
        </ScrollArea>
      </section>
    </div>
  );
}

function PanelHeader({ title, meta, action }) {
  return (
    <div className="panel-header">
      <span>{title}</span>
      <div className="panel-header-meta">
        {action}
        <small>{meta}</small>
      </div>
    </div>
  );
}

function ControlGrid({ children }) {
  return <div className="control-grid">{children}</div>;
}

function Metric({ label, value }) {
  return (
    <div className="metric-pill">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function Detail({ label, value, pre }) {
  return (
    <div className="detail-item">
      <span>{label}</span>
      {pre ? <pre>{value}</pre> : <strong>{value}</strong>}
    </div>
  );
}

function TabsLike({ gaps, clusters, diagnostics, neighbors, onSelect, onCluster, highlightedCluster }) {
  const [tab, setTab] = useState("gaps");
  return (
    <div className="tabs-card">
      <div className="tabs-list">
        {["gaps", "clusters", "diagnostics", "neighbors"].map((item) => (
          <button key={item} className={tab === item ? "active" : ""} onClick={() => setTab(item)}>{item}</button>
        ))}
      </div>
      <ScrollArea className="tab-scroll">
        <div className="row-stack">
          {tab === "gaps" && gaps.slice(0, 14).map((gap) => (
            <button key={`${gap.index}-${gap.score}`} className="data-row" onClick={() => onSelect(gap.index)}>
              <span>{gap.record.id}</span>
              <small>{gap.issue.label}, {gap.score.toFixed(2)}</small>
            </button>
          ))}
          {tab === "clusters" && clusters.slice(0, 14).map((cluster) => (
            <button
              key={cluster.id}
              className={`data-row ${highlightedCluster === cluster.id ? "active" : ""}`}
              onClick={() => onCluster(cluster.id)}
            >
              <span>Cluster {cluster.id}</span>
              <small>{formatCount(cluster.count)} points, gap {cluster.avgGap.toFixed(2)}</small>
            </button>
          ))}
          {tab === "diagnostics" && diagnostics.map((row) => (
            <div key={row.label} className={`data-row static severity-${row.severityLabel}`}>
              <span>{row.label}</span>
              <small>{row.severityLabel}, {row.value}. {row.detail}</small>
            </div>
          ))}
          {tab === "neighbors" && neighbors.map((neighbor) => (
            <button key={neighbor.index} className="data-row" onClick={() => onSelect(neighbor.index)}>
              <span>{neighbor.record.id}</span>
              <small>cosine {neighbor.similarity.toFixed(3)}</small>
            </button>
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}
