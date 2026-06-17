export function computeDiagnostics(analysis) {
  if (!analysis?.records?.length) return [];

  const records = analysis.records;
  const diagnostics = [];
  const densities = analysis.density || [];
  const gapScores = analysis.gapScores || [];
  const clusters = analysis.clusters || [];
  const neighborGraph = analysis.neighborGraph || [];

  const metadataKeys = new Map();
  const sourceCounts = new Map();
  const docLengths = [];
  let emptyDocs = 0;
  let duplicateLike = 0;
  let weakNeighborhoods = 0;

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    const metadata = record.metadata || {};
    for (const key of Object.keys(metadata)) metadataKeys.set(key, (metadataKeys.get(key) || 0) + 1);
    const source = metadata.source || metadata.file || metadata.document_id || metadata.session_id || "unknown";
    sourceCounts.set(source, (sourceCounts.get(source) || 0) + 1);
    const length = String(record.document || record.chunk || "").length;
    docLengths.push(length);
    if (length < 24) emptyDocs += 1;
    const neighbors = neighborGraph[index] || [];
    if (neighbors.some((neighbor) => neighbor.similarity > 0.985)) duplicateLike += 1;
    const avgDistance = neighbors.reduce((sum, row) => sum + row.distance, 0) / Math.max(1, neighbors.length);
    if (avgDistance > 0.62) weakNeighborhoods += 1;
  }

  const clusterCounts = countMap(clusters);
  const smallClusters = [...clusterCounts.values()].filter((count) => count <= 3).length;
  const sparsePoints = densities.filter((value) => value <= percentile(densities, 0.12)).length;
  const highGap = gapScores.filter((value) => value >= percentile(gapScores, 0.9)).length;
  const medianDocLength = percentile(docLengths, 0.5);
  const p95DocLength = percentile(docLengths, 0.95);
  const topMetadataCoverage = [...metadataKeys.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const sourceSkew = maxValue(sourceCounts) / Math.max(1, records.length);

  pushDiagnostic(diagnostics, {
    label: "Weak retrieval neighborhoods",
    value: weakNeighborhoods,
    severity: weakNeighborhoods / records.length,
    detail: "High neighbor distance. Queries near these points may need higher recall, hybrid retrieval, or reranking."
  });

  pushDiagnostic(diagnostics, {
    label: "Sparse regions",
    value: sparsePoints,
    severity: sparsePoints / records.length,
    detail: "Low local density. Good candidate areas for missing coverage or bad chunk boundaries."
  });

  pushDiagnostic(diagnostics, {
    label: "Duplicate pressure",
    value: duplicateLike,
    severity: duplicateLike / records.length,
    detail: "Near-identical vectors. Check repeated chunks, boilerplate, or duplicate ingestion."
  });

  pushDiagnostic(diagnostics, {
    label: "Cluster fragmentation",
    value: smallClusters,
    severity: smallClusters / Math.max(1, clusterCounts.size),
    detail: "Many tiny clusters. Check mixed embedding models, inconsistent preprocessing, or noisy chunks."
  });

  pushDiagnostic(diagnostics, {
    label: "Document text gaps",
    value: emptyDocs,
    severity: emptyDocs / records.length,
    detail: "Vectors with little text attached. Debugging retrieval is harder without source text."
  });

  pushDiagnostic(diagnostics, {
    label: "Long chunk tail",
    value: Math.round(p95DocLength),
    severity: p95DocLength > Math.max(1600, medianDocLength * 4) ? 0.7 : 0.15,
    detail: `Median ${Math.round(medianDocLength)} chars, p95 ${Math.round(p95DocLength)} chars. Large spread can blur embeddings.`
  });

  pushDiagnostic(diagnostics, {
    label: "Metadata coverage",
    value: topMetadataCoverage.length,
    severity: topMetadataCoverage.length < 2 ? 0.8 : 0.2,
    detail: topMetadataCoverage.length
      ? topMetadataCoverage.map(([key, count]) => `${key}: ${Math.round((count / records.length) * 100)}%`).join(", ")
      : "No useful metadata keys found. Filters and collection comparison will be weak."
  });

  pushDiagnostic(diagnostics, {
    label: "Source skew",
    value: `${Math.round(sourceSkew * 100)}%`,
    severity: sourceSkew > 0.75 ? 0.65 : 0.2,
    detail: "One source dominates the sample. Compare coverage by source before trusting cluster shape."
  });

  pushDiagnostic(diagnostics, {
    label: "High gap candidates",
    value: highGap,
    severity: highGap / records.length,
    detail: "Highest scoring records combine sparse density, neighbor distance, or isolated clusters."
  });

  return diagnostics.sort((a, b) => b.severity - a.severity);
}

function pushDiagnostic(rows, row) {
  rows.push({
    ...row,
    severityLabel: row.severity >= 0.65 ? "high" : row.severity >= 0.35 ? "medium" : "low"
  });
}

function countMap(values) {
  const map = new Map();
  for (const value of values) map.set(value, (map.get(value) || 0) + 1);
  return map;
}

function maxValue(map) {
  return Math.max(0, ...map.values());
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))];
}
