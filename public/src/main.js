import { createAdapter } from "./vector-db.js";
import { analyzeDataset, nearestNeighbors, recolorAnalysis } from "./analysis.js";
import { createVectorDataset, filterDataset, makeCollectionComparison, summarizeClusters } from "./model.js";
import { VisualizationEngine } from "./visualization.js";
import { packAnalysisFrame } from "./binary-frame.js";

const state = {
  adapter: createAdapter("chroma", {
    baseUrl: "http://127.0.0.1:8001",
    tenant: "default_tenant",
    database: "default_database",
    useProxy: true
  }),
  sourceKind: "chroma",
  collections: [],
  activeCollection: null,
  dataset: null,
  filteredDataset: null,
  analysis: null,
  comparison: null,
  selectedIndex: -1,
  loading: false
};

const els = {
  sourceKind: document.querySelector("#source-kind"),
  chromaFields: document.querySelector("#chroma-fields"),
  chromaUrl: document.querySelector("#chroma-url"),
  tenant: document.querySelector("#tenant"),
  database: document.querySelector("#database"),
  connect: document.querySelector("#connect"),
  resetDemo: document.querySelector("#reset-demo"),
  collections: document.querySelector("#collections"),
  collectionCount: document.querySelector("#collection-count"),
  recordLimit: document.querySelector("#record-limit"),
  sampleSize: document.querySelector("#sample-size"),
  projectionMode: document.querySelector("#projection-mode"),
  densityRadius: document.querySelector("#density-radius"),
  pointSize: document.querySelector("#point-size"),
  pointSizeValue: document.querySelector("#point-size-value"),
  colorMode: document.querySelector("#color-mode"),
  themeToggle: document.querySelector("#theme-toggle"),
  searchQuery: document.querySelector("#search-query"),
  metadataFilter: document.querySelector("#metadata-filter"),
  compareCollection: document.querySelector("#compare-collection"),
  compare: document.querySelector("#compare"),
  comparisonSummary: document.querySelector("#comparison-summary"),
  reload: document.querySelector("#reload"),
  fit: document.querySelector("#fit"),
  exportJson: document.querySelector("#export-json"),
  activeTitle: document.querySelector("#active-title"),
  activeSubtitle: document.querySelector("#active-subtitle"),
  metricPoints: document.querySelector("#metric-points"),
  metricClusters: document.querySelector("#metric-clusters"),
  metricGaps: document.querySelector("#metric-gaps"),
  metricRenderer: document.querySelector("#metric-renderer"),
  status: document.querySelector("#status"),
  hoverCard: document.querySelector("#hover-card"),
  selectedRank: document.querySelector("#selected-rank"),
  selectionEmpty: document.querySelector("#selection-empty"),
  selectionDetail: document.querySelector("#selection-detail"),
  gapCount: document.querySelector("#gap-count"),
  gapList: document.querySelector("#gap-list"),
  clusterCount: document.querySelector("#cluster-count"),
  clusterList: document.querySelector("#cluster-list"),
  issueList: document.querySelector("#issue-list"),
  neighborList: document.querySelector("#neighbor-list")
};

const visualization = new VisualizationEngine(document.querySelector("#scene"));
els.metricRenderer.textContent = visualization.capabilities().activeBackend;

init().catch((error) => showError(error));

async function init() {
  applyTheme(localStorage.getItem("lacuna-theme") || "dark");
  els.sourceKind.value = "chroma";
  els.chromaFields.classList.remove("hidden");
  wireEvents();
  await runTask("Connecting to local ChromaDB", async () => {
    await state.adapter.test();
    await loadCollections();
    if (state.collections[0]) await loadCollection(state.collections[0]);
  });
}

function wireEvents() {
  els.sourceKind.addEventListener("change", async () => {
    state.sourceKind = els.sourceKind.value;
    els.chromaFields.classList.toggle("hidden", state.sourceKind !== "chroma");
    if (state.sourceKind === "demo") {
      state.adapter = createAdapter("demo");
      await runTask("Loading demo vectors", async () => {
        await loadCollections();
        await loadCollection(state.collections[0]);
      });
      return;
    }
    if (state.sourceKind !== "chroma") {
      state.adapter = createAdapter(state.sourceKind);
      showError(new Error(`${state.adapter.displayName} is scaffolded for the adapter layer but not implemented yet.`));
    }
  });

  els.connect.addEventListener("click", async () => {
    state.adapter = createAdapter("chroma", {
      baseUrl: els.chromaUrl.value.trim(),
      tenant: els.tenant.value.trim(),
      database: els.database.value.trim(),
      useProxy: true
    });
    await runTask("Connecting to local ChromaDB", async () => {
      await state.adapter.test();
      await loadCollections();
      if (state.collections[0]) await loadCollection(state.collections[0]);
    });
  });

  els.resetDemo.addEventListener("click", async () => {
    els.sourceKind.value = "demo";
    state.sourceKind = "demo";
    els.chromaFields.classList.add("hidden");
    state.adapter = createAdapter("demo");
    await runTask("Loading demo vectors", async () => {
      await loadCollections();
      await loadCollection(state.collections[0]);
    });
  });

  els.reload.addEventListener("click", async () => {
    if (state.activeCollection) {
      await runTask(`Reloading ${state.activeCollection.name}`, async () => {
        await loadCollection(state.activeCollection);
      });
    }
  });

  els.fit.addEventListener("click", () => visualization.fit());
  els.exportJson.addEventListener("click", () => exportAnalysis());
  els.compare.addEventListener("click", () => compareCollections());
  els.themeToggle.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    applyTheme(next);
  });

  for (const element of [els.densityRadius, els.projectionMode, els.sampleSize]) {
    element.addEventListener("input", () => {
      if (state.dataset) analyzeCurrent();
    });
  }

  for (const element of [els.searchQuery, els.metadataFilter]) {
    element.addEventListener("input", debounce(() => {
      if (state.dataset) analyzeCurrent();
    }, 180));
  }

  els.colorMode.addEventListener("change", () => {
    if (!state.analysis) return;
    state.analysis = recolorAnalysis(state.analysis, els.colorMode.value);
    visualization.updateColors(state.analysis.colors);
  });

  els.pointSize.addEventListener("input", () => {
    els.pointSizeValue.textContent = els.pointSize.value;
    visualization.setPointSize(els.pointSize.value);
  });

  visualization.canvasElement.addEventListener("click", (event) => {
    const index = visualization.pick(event.clientX, event.clientY);
    if (index >= 0) selectIndex(index);
  });

  visualization.canvasElement.addEventListener("mousemove", (event) => {
    const index = visualization.pick(event.clientX, event.clientY, 9);
    renderHover(index, event.clientX, event.clientY);
  });

  visualization.canvasElement.addEventListener("mouseleave", () => {
    els.hoverCard.classList.add("hidden");
  });
}

async function loadCollections() {
  setStatus("Loading collections");
  state.collections = await state.adapter.listCollections();
  renderCollections();
  renderCompareOptions();
}

async function loadCollection(collection) {
  if (!collection) return;
  state.activeCollection = collection;
  setStatus(`Loading ${collection.name}`);
  const records = await state.adapter.getRecords(collection, {
    limit: Number(els.recordLimit.value || 6000)
  });
  state.dataset = createVectorDataset(records, collection, state.adapter);
  analyzeCurrent();
}

function analyzeCurrent() {
  setStatus("Projecting vectors, building neighbor graph, and scoring gaps");
  state.filteredDataset = filterDataset(state.dataset, els.searchQuery.value, els.metadataFilter.value);
  state.analysis = analyzeDataset(state.filteredDataset, {
    densityRadius: Number(els.densityRadius.value),
    sampleSize: Number(els.sampleSize.value),
    projectionMode: els.projectionMode.value,
    colorMode: els.colorMode.value,
    neighborK: 10
  });
  visualization.setPointSize(els.pointSize.value);
  visualization.setData(state.analysis);
  state.selectedIndex = -1;
  visualization.setSelected(-1);
  renderAnalysis();
  setStatus(statusSummary(state.analysis));
}

async function compareCollections() {
  const otherId = els.compareCollection.value;
  const other = state.collections.find((collection) => collection.id === otherId);
  if (!state.analysis || !other) return;

  await runTask(`Comparing ${state.activeCollection.name} with ${other.name}`, async () => {
    const records = await state.adapter.getRecords(other, {
      limit: Number(els.recordLimit.value || 6000)
    });
    const dataset = createVectorDataset(records, other, state.adapter);
    const filtered = filterDataset(dataset, els.searchQuery.value, els.metadataFilter.value);
    const otherAnalysis = analyzeDataset(filtered, {
      densityRadius: Number(els.densityRadius.value),
      sampleSize: Number(els.sampleSize.value),
      projectionMode: els.projectionMode.value,
      colorMode: els.colorMode.value,
      neighborK: 10
    });
    state.comparison = makeCollectionComparison(state.analysis, otherAnalysis);
    renderComparison();
  });
}

async function runTask(label, task) {
  if (state.loading) return;
  state.loading = true;
  setStatus(label);
  try {
    await task();
  } catch (error) {
    showError(error);
  } finally {
    state.loading = false;
  }
}

function renderCollections() {
  els.collectionCount.textContent = String(state.collections.length);
  els.collections.innerHTML = "";
  if (!state.collections.length) {
    els.collections.append(emptyRow("No collections found."));
    return;
  }

  for (const collection of state.collections) {
    const button = document.createElement("button");
    button.className = "list-row";
    button.type = "button";
    if (state.activeCollection?.id === collection.id) button.classList.add("selected");
    button.innerHTML = `
      <span class="row-title">${escapeHtml(collection.name)}</span>
      <span class="row-meta">${collection.count ? `${Number(collection.count).toLocaleString()} records` : "count unavailable"}</span>
    `;
    button.addEventListener("click", () => loadCollection(collection));
    els.collections.append(button);
  }
}

function renderCompareOptions() {
  els.compareCollection.innerHTML = "";
  for (const collection of state.collections) {
    const option = document.createElement("option");
    option.value = collection.id;
    option.textContent = collection.name;
    els.compareCollection.append(option);
  }
}

function renderAnalysis() {
  renderCollections();
  const analysis = state.analysis;
  els.activeTitle.textContent = state.activeCollection?.name || "No collection";
  els.activeSubtitle.textContent = analysis
    ? `${analysis.projection}. ${analysis.lod.tier} tier, ${analysis.lod.strategy}.`
    : "No vectors loaded";
  els.metricPoints.textContent = `${Number(analysis?.records.length || 0).toLocaleString()} / ${Number(analysis?.totalRecords || 0).toLocaleString()}`;
  els.metricClusters.textContent = Number(analysis?.clusterCount || 0).toLocaleString();
  els.metricGaps.textContent = Number(analysis?.gaps.length || 0).toLocaleString();
  renderGaps();
  renderClusters();
  renderIssues();
  renderSelection();
}

function renderGaps() {
  const gaps = state.analysis?.gaps || [];
  els.gapCount.textContent = String(gaps.length);
  els.gapList.innerHTML = "";
  if (!gaps.length) {
    els.gapList.append(emptyRow("No gap candidates yet."));
    return;
  }

  for (const gap of gaps.slice(0, 14)) {
    const button = document.createElement("button");
    button.className = "list-row";
    button.type = "button";
    button.innerHTML = `
      <span class="row-title">${escapeHtml(gap.record.id)}</span>
      <span class="row-meta">${escapeHtml(gap.issue.label)} | score ${gap.score.toFixed(2)} | density ${gap.density}</span>
    `;
    button.addEventListener("click", () => selectIndex(gap.index));
    els.gapList.append(button);
  }
}

function renderClusters() {
  const clusters = summarizeClusters(state.analysis);
  els.clusterCount.textContent = String(clusters.length);
  els.clusterList.innerHTML = "";
  if (!clusters.length) {
    els.clusterList.append(emptyRow("No clusters yet."));
    return;
  }

  for (const cluster of clusters.slice(0, 12)) {
    const div = document.createElement("div");
    div.className = "list-row";
    div.innerHTML = `
      <span class="row-title"><span class="swatch" style="background:${clusterColorCss(cluster.id)}"></span>Cluster ${cluster.id}</span>
      <span class="row-meta">${cluster.count.toLocaleString()} points | density ${cluster.avgDensity.toFixed(1)} | gap ${cluster.avgGap.toFixed(2)}</span>
      <span class="row-meta">${escapeHtml(cluster.topMetadata)}</span>
    `;
    els.clusterList.append(div);
  }
}

function renderIssues() {
  const issues = state.analysis?.issues || [];
  els.issueList.innerHTML = "";
  if (!issues.length) {
    els.issueList.append(emptyRow("No issue summary yet."));
    return;
  }
  for (const issue of issues) {
    const div = document.createElement("div");
    div.className = "summary-row";
    div.innerHTML = `<span>${escapeHtml(issue.label)}</span><strong>${issue.count}</strong>`;
    els.issueList.append(div);
  }
}

function renderComparison() {
  const comparison = state.comparison;
  if (!comparison) {
    els.comparisonSummary.innerHTML = "";
    return;
  }
  els.comparisonSummary.innerHTML = `
    <div class="summary-row"><span>points delta</span><strong>${comparison.pointDelta}</strong></div>
    <div class="summary-row"><span>clusters delta</span><strong>${comparison.clusterDelta}</strong></div>
    <div class="summary-row"><span>gaps delta</span><strong>${comparison.gapDelta}</strong></div>
    ${comparison.topicDrift.slice(0, 4).map((row) => `
      <div class="summary-row"><span>${escapeHtml(row.key)}</span><strong>${row.delta.toFixed(2)}</strong></div>
    `).join("")}
  `;
}

function selectIndex(index) {
  state.selectedIndex = index;
  visualization.setSelected(index);
  renderSelection();
}

function renderSelection() {
  const analysis = state.analysis;
  const index = state.selectedIndex;
  const record = analysis?.records[index];
  if (!record) {
    els.selectedRank.textContent = "none";
    els.selectionEmpty.classList.remove("hidden");
    els.selectionDetail.classList.add("hidden");
    els.selectionDetail.innerHTML = "";
    els.neighborList.innerHTML = "";
    els.neighborList.append(emptyRow("Select a vector to compute neighbors."));
    return;
  }

  const metadata = JSON.stringify(record.metadata || {}, null, 2);
  const cluster = analysis.clusters[index];
  const density = analysis.density[index];
  const gapScore = analysis.gapScores[index] || 0;
  els.selectedRank.textContent = `#${index}`;
  els.selectionEmpty.classList.add("hidden");
  els.selectionDetail.classList.remove("hidden");
  els.selectionDetail.innerHTML = `
    <div class="detail-block">
      <div class="detail-label">ID</div>
      <div class="detail-value">${escapeHtml(record.id)}</div>
    </div>
    <div class="detail-block">
      <div class="detail-label">Collection</div>
      <div class="detail-value">${escapeHtml(record.sourceCollection)}</div>
    </div>
    <div class="detail-block">
      <div class="detail-label">Cluster</div>
      <div class="detail-value"><span class="swatch" style="background:${clusterColorCss(cluster)}"></span>${cluster}</div>
    </div>
    <div class="detail-block">
      <div class="detail-label">Density / Gap</div>
      <div class="detail-value">${density} local points / ${gapScore.toFixed(3)}</div>
    </div>
    <div class="detail-block">
      <div class="detail-label">Document</div>
      <div class="detail-value">${escapeHtml(record.document || record.chunk || "No document")}</div>
    </div>
    <div class="detail-block">
      <div class="detail-label">Metadata</div>
      <pre class="detail-value">${escapeHtml(metadata)}</pre>
    </div>
  `;
  renderNeighbors(index);
}

function renderNeighbors(index) {
  const neighbors = nearestNeighbors(state.analysis, index, 8);
  els.neighborList.innerHTML = "";
  if (!neighbors.length) {
    els.neighborList.append(emptyRow("No neighbors available."));
    return;
  }

  for (const neighbor of neighbors) {
    const button = document.createElement("button");
    button.className = "list-row";
    button.type = "button";
    button.innerHTML = `
      <span class="row-title">${escapeHtml(neighbor.record.id)}</span>
      <span class="row-meta">cosine ${neighbor.similarity.toFixed(3)} | cluster ${state.analysis.clusters[neighbor.index]}</span>
    `;
    button.addEventListener("click", () => selectIndex(neighbor.index));
    els.neighborList.append(button);
  }
}

function renderHover(index, clientX, clientY) {
  const record = state.analysis?.records[index];
  if (!record) {
    els.hoverCard.classList.add("hidden");
    return;
  }
  const gap = state.analysis.gapScores[index] || 0;
  els.hoverCard.innerHTML = `
    <strong>${escapeHtml(record.id)}</strong><br>
    cluster ${state.analysis.clusters[index]} | gap ${gap.toFixed(2)}
  `;
  els.hoverCard.style.left = `${clientX + 14}px`;
  els.hoverCard.style.top = `${clientY + 14}px`;
  els.hoverCard.classList.remove("hidden");
}

function exportAnalysis() {
  if (!state.analysis) return;
  const frame = packAnalysisFrame(state.analysis);
  const blob = new Blob([frame], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `lacuna-lens-${Date.now()}.lacu`;
  link.click();
  URL.revokeObjectURL(url);
}

function statusSummary(analysis) {
  const sampled = analysis.sampled ? `sampled ${analysis.records.length.toLocaleString()} of ${analysis.totalRecords.toLocaleString()}` : `${analysis.records.length.toLocaleString()} vectors`;
  return `Analyzed ${sampled} in ${analysis.durationMs} ms. ${analysis.projection}. ${visualization.capabilities().note}`;
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("lacuna-theme", theme);
  els.themeToggle.textContent = theme === "light" ? "Dark" : "Light";
  els.themeToggle.title = theme === "light" ? "Use dark background" : "Use light background";
  visualization.setTheme(theme);
}

function setStatus(message) {
  els.status.textContent = message;
}

function showError(error) {
  const message = error instanceof Error ? error.message : String(error);
  setStatus(`Error: ${message}`);
  els.activeSubtitle.textContent = message;
}

function emptyRow(text) {
  const div = document.createElement("div");
  div.className = "empty-copy";
  div.textContent = text;
  return div;
}

function clusterColorCss(cluster) {
  const colors = [
    "oklch(73% 0.15 172)",
    "oklch(76% 0.15 42)",
    "oklch(72% 0.11 250)",
    "oklch(72% 0.14 315)",
    "oklch(80% 0.13 100)"
  ];
  return colors[Math.abs(cluster) % colors.length];
}

function debounce(fn, ms) {
  let timer = 0;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), ms);
  };
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
