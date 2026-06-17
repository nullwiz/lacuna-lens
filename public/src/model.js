export function createVectorDataset(records, collection, adapter) {
  const normalized = records
    .filter((record) => Array.isArray(record.vector) && record.vector.length >= 3)
    .map((record, index) => ({
      index,
      id: String(record.id ?? index),
      vector: record.vector.map(Number),
      document: record.document || "",
      chunk: record.chunk || record.document || "",
      metadata: record.metadata || {},
      sourceCollection: collection?.name || record.collection || "unknown",
      adapterKind: adapter?.kind || "unknown"
    }));

  return {
    id: `${adapter?.kind || "unknown"}:${collection?.id || collection?.name || "unknown"}`,
    adapterKind: adapter?.kind || "unknown",
    adapterName: adapter?.displayName || "Vector DB",
    collection,
    records: normalized,
    dimensions: normalized[0]?.vector.length || 0,
    loadedAt: new Date().toISOString()
  };
}

export function filterDataset(dataset, query = "", metadataFilter = "") {
  const q = query.trim().toLowerCase();
  const filter = parseMetadataFilter(metadataFilter);
  if (!q && !filter) return dataset;

  const records = dataset.records.filter((record) => {
    const textMatch = !q || [
      record.id,
      record.document,
      record.sourceCollection,
      JSON.stringify(record.metadata)
    ].join(" ").toLowerCase().includes(q);

    const metadataMatch = !filter || String(record.metadata?.[filter.key] ?? "") === filter.value;
    return textMatch && metadataMatch;
  }).map((record, index) => ({ ...record, index }));

  return {
    ...dataset,
    id: `${dataset.id}:filtered:${q}:${metadataFilter}`,
    records
  };
}

export function makeCollectionComparison(leftAnalysis, rightAnalysis) {
  if (!leftAnalysis || !rightAnalysis) return null;
  const leftTopics = metadataDistribution(leftAnalysis.records, "topic");
  const rightTopics = metadataDistribution(rightAnalysis.records, "topic");
  const keys = new Set([...leftTopics.keys(), ...rightTopics.keys()]);
  const topicDrift = [...keys].map((key) => ({
    key,
    left: leftTopics.get(key) || 0,
    right: rightTopics.get(key) || 0,
    delta: Math.abs((leftTopics.get(key) || 0) - (rightTopics.get(key) || 0))
  })).sort((a, b) => b.delta - a.delta);

  return {
    left: leftAnalysis.collectionName,
    right: rightAnalysis.collectionName,
    pointDelta: rightAnalysis.records.length - leftAnalysis.records.length,
    clusterDelta: rightAnalysis.clusterCount - leftAnalysis.clusterCount,
    gapDelta: rightAnalysis.gaps.length - leftAnalysis.gaps.length,
    topicDrift: topicDrift.slice(0, 8)
  };
}

export function summarizeClusters(analysis) {
  if (!analysis) return [];
  const clusters = new Map();
  for (let index = 0; index < analysis.records.length; index += 1) {
    const cluster = analysis.clusters[index];
    const row = clusters.get(cluster) || {
      id: cluster,
      count: 0,
      avgDensity: 0,
      avgGap: 0,
      topMetadata: new Map()
    };
    row.count += 1;
    row.avgDensity += analysis.density[index] || 0;
    row.avgGap += analysis.gapScores[index] || 0;
    const metadataKey = metadataSignature(analysis.records[index].metadata);
    row.topMetadata.set(metadataKey, (row.topMetadata.get(metadataKey) || 0) + 1);
    clusters.set(cluster, row);
  }

  return [...clusters.values()]
    .map((cluster) => ({
      ...cluster,
      avgDensity: cluster.avgDensity / cluster.count,
      avgGap: cluster.avgGap / cluster.count,
      topMetadata: [...cluster.topMetadata.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "metadata sparse"
    }))
    .sort((a, b) => b.count - a.count);
}

function parseMetadataFilter(value) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const separator = trimmed.includes("=") ? "=" : trimmed.includes(":") ? ":" : null;
  if (!separator) return null;
  const [key, ...rest] = trimmed.split(separator);
  const filterValue = rest.join(separator).trim();
  if (!key.trim() || !filterValue) return null;
  return { key: key.trim(), value: filterValue };
}

function metadataDistribution(records, key) {
  const counts = new Map();
  for (const record of records) {
    const value = String(record.metadata?.[key] ?? "missing");
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  const total = Math.max(1, records.length);
  for (const [entry, count] of counts) {
    counts.set(entry, count / total);
  }
  return counts;
}

function metadataSignature(metadata = {}) {
  const keys = Object.keys(metadata).sort().slice(0, 2);
  if (!keys.length) return "metadata sparse";
  return keys.map((key) => `${key}=${metadata[key]}`).join(", ");
}
