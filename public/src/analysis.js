const PALETTE = [
  [0.26, 0.84, 0.72],
  [0.96, 0.62, 0.28],
  [0.53, 0.74, 0.98],
  [0.84, 0.56, 0.96],
  [0.84, 0.86, 0.36],
  [0.96, 0.43, 0.43],
  [0.54, 0.88, 0.48],
  [0.46, 0.64, 0.96],
  [0.92, 0.70, 0.43],
  [0.72, 0.76, 0.86]
];

export function analyzeDataset(dataset, options = {}) {
  const records = dataset.records || [];
  if (!records.length) return emptyAnalysis(dataset);
  const started = performance.now();
  const sampledRecords = sampleRecords(records, Number(options.sampleSize || records.length));
  const projection = projectRecords(sampledRecords, options.projectionMode || "pca");
  const neighborGraph = buildNeighborGraph(sampledRecords, Number(options.neighborK || 8));
  const density = estimateDensity(projection.positions, Number(options.densityRadius || 24));
  const clusters = assignGridClusters(density.cellKeys);
  const pointClusters = density.pointCellKeys.map((key) => clusters.cellCluster.get(key) ?? -1);
  const suspicious = rankSuspiciousRegions(sampledRecords, projection.positions, density.localDensity, pointClusters, neighborGraph);
  const colors = makeColors(pointClusters, density.localDensity, suspicious.scores, options.colorMode || "cluster");

  return {
    datasetId: dataset.id,
    adapterKind: dataset.adapterKind,
    collectionName: dataset.collection?.name || "unknown",
    records: sampledRecords,
    totalRecords: records.length,
    sampled: sampledRecords.length < records.length,
    sampleRatio: sampledRecords.length / Math.max(1, records.length),
    positions: projection.positions,
    projectedCoordinates: projection.positions,
    colors,
    density: density.localDensity,
    densityScores: density.localDensity,
    clusters: pointClusters,
    clusterLabels: pointClusters,
    clusterCount: new Set(pointClusters.filter((id) => id >= 0)).size,
    neighborGraph,
    gaps: suspicious.candidates,
    gapScores: suspicious.scores,
    outliers: suspicious.outliers,
    issues: suspicious.issues,
    extents: projection.extents,
    durationMs: Math.round(performance.now() - started),
    projectionMode: projection.mode,
    projection: projection.description,
    lod: makeLodPlan(sampledRecords.length, records.length)
  };
}

export function recolorAnalysis(analysis, mode) {
  if (!analysis.records.length) return analysis;
  return {
    ...analysis,
    colors: makeColors(analysis.clusters, analysis.density, analysis.gapScores, mode)
  };
}

export function highlightClusterColors(analysis, clusterId, mode = "cluster") {
  if (!analysis.records.length) return new Float32Array();
  const base = makeColors(analysis.clusters, analysis.density, analysis.gapScores, mode);
  if (clusterId === null || clusterId === undefined) return base;
  const colors = new Float32Array(base.length);
  for (let i = 0; i < analysis.clusters.length; i += 1) {
    const active = analysis.clusters[i] === clusterId;
    const factor = active ? 1.25 : 0.16;
    const floor = active ? 0 : 0.035;
    colors[i * 3] = Math.min(1, base[i * 3] * factor + floor);
    colors[i * 3 + 1] = Math.min(1, base[i * 3 + 1] * factor + floor);
    colors[i * 3 + 2] = Math.min(1, base[i * 3 + 2] * factor + floor);
  }
  return colors;
}

export function highlightRecordColors(analysis, indices = [], mode = "cluster") {
  if (!analysis.records.length) return new Float32Array();
  const active = new Set(indices);
  const base = makeColors(analysis.clusters, analysis.density, analysis.gapScores, mode);
  if (!active.size) return base;
  const colors = new Float32Array(base.length);
  for (let i = 0; i < analysis.records.length; i += 1) {
    if (active.has(i)) {
      colors[i * 3] = 1;
      colors[i * 3 + 1] = 0.92;
      colors[i * 3 + 2] = 0.18;
    } else {
      colors[i * 3] = Math.min(1, base[i * 3] * 0.14 + 0.03);
      colors[i * 3 + 1] = Math.min(1, base[i * 3 + 1] * 0.14 + 0.03);
      colors[i * 3 + 2] = Math.min(1, base[i * 3 + 2] * 0.14 + 0.03);
    }
  }
  return colors;
}

export function nearestNeighbors(analysis, index, limit = 8) {
  if (!analysis.records[index]) return [];
  const graphRow = analysis.neighborGraph?.[index] || [];
  if (graphRow.length) {
    return graphRow.slice(0, limit).map((row) => ({
      index: row.index,
      similarity: row.similarity,
      distance: row.distance,
      record: analysis.records[row.index]
    }));
  }

  const source = analysis.records[index].vector;
  const rows = [];
  for (let i = 0; i < analysis.records.length; i += 1) {
    if (i === index) continue;
    rows.push({
      index: i,
      similarity: cosine(source, analysis.records[i].vector),
      record: analysis.records[i]
    });
  }
  rows.sort((a, b) => b.similarity - a.similarity);
  return rows.slice(0, limit);
}

function emptyAnalysis(dataset) {
  return {
    datasetId: dataset?.id || "empty",
    collectionName: dataset?.collection?.name || "empty",
    records: [],
    totalRecords: 0,
    sampled: false,
    sampleRatio: 1,
    positions: new Float32Array(),
    projectedCoordinates: new Float32Array(),
    colors: new Float32Array(),
    density: [],
    densityScores: [],
    clusters: [],
    clusterLabels: [],
    clusterCount: 0,
    neighborGraph: [],
    gaps: [],
    gapScores: [],
    outliers: [],
    issues: [],
    extents: { min: [0, 0, 0], max: [0, 0, 0] },
    durationMs: 0,
    projectionMode: "none",
    projection: "none",
    lod: { tier: "empty", renderPoints: 0, strategy: "empty" }
  };
}

function sampleRecords(records, maxSamples) {
  const limit = Math.max(1, Math.min(records.length, maxSamples || records.length));
  if (limit >= records.length) return records;
  const stride = records.length / limit;
  const sampled = [];
  for (let i = 0; i < limit; i += 1) {
    sampled.push(records[Math.floor(i * stride)]);
  }
  return sampled.map((record, index) => ({ ...record, index }));
}

function projectRecords(records, mode) {
  if (mode === "graph") return graphProjection(records);
  if (mode === "umap") return neighborhoodProjection(records, "umap");
  if (mode === "pacmap") return neighborhoodProjection(records, "pacmap");
  if (mode === "variance") return varianceAxisProjection(records);
  return pcaProjection(records);
}

function pcaProjection(records) {
  const dims = records[0].vector.length;
  const means = vectorMeans(records, dims);
  const axes = [];
  let previousAxes = [];
  for (let component = 0; component < 3; component += 1) {
    const axis = powerIteration(records, means, previousAxes);
    axes.push(axis);
    previousAxes = [...previousAxes, axis];
  }
  return projectOnAxes(records, means, axes, `PCA 3D, ${dims} source dimensions`, "pca");
}

function varianceAxisProjection(records) {
  const dims = records[0].vector.length;
  const means = vectorMeans(records, dims);
  const variances = new Float64Array(dims);
  for (const record of records) {
    for (let d = 0; d < dims; d += 1) {
      const centered = Number(record.vector[d] || 0) - means[d];
      variances[d] += centered * centered;
    }
  }
  const axes = [...Array(dims).keys()]
    .sort((a, b) => variances[b] - variances[a])
    .slice(0, 3)
    .map((dimension) => {
      const axis = new Float64Array(dims);
      axis[dimension] = 1;
      return axis;
    });
  return projectOnAxes(records, means, axes, `variance axes ${axes.map((axis) => axis.findIndex((v) => v === 1) + 1).join(", ")}`, "variance");
}

function neighborhoodProjection(records, mode) {
  const base = pcaProjection(records);
  const positions = new Float32Array(base.positions);
  const graph = buildNeighborGraph(records, mode === "umap" ? 10 : 16);
  const iterations = mode === "umap" ? 18 : 26;
  const attraction = mode === "umap" ? 0.018 : 0.026;
  const repel = mode === "umap" ? 0.0009 : 0.0012;

  for (let iter = 0; iter < iterations; iter += 1) {
    for (let i = 0; i < records.length; i += 1) {
      for (const neighbor of graph[i] || []) {
        const j = neighbor.index;
        const dx = positions[j * 3] - positions[i * 3];
        const dy = positions[j * 3 + 1] - positions[i * 3 + 1];
        const dz = positions[j * 3 + 2] - positions[i * 3 + 2];
        positions[i * 3] += dx * attraction * neighbor.similarity;
        positions[i * 3 + 1] += dy * attraction * neighbor.similarity;
        positions[i * 3 + 2] += dz * attraction * neighbor.similarity;
      }
      const j = (i * 15485863 + iter * 32452843) % records.length;
      if (j !== i) {
        const dx = positions[j * 3] - positions[i * 3];
        const dy = positions[j * 3 + 1] - positions[i * 3 + 1];
        const dz = positions[j * 3 + 2] - positions[i * 3 + 2];
        const dist = Math.max(0.03, Math.hypot(dx, dy, dz));
        positions[i * 3] -= (dx / dist) * repel;
        positions[i * 3 + 1] -= (dy / dist) * repel;
        positions[i * 3 + 2] -= (dz / dist) * repel;
      }
    }
  }

  return normalizePositions(positions, `${mode.toUpperCase()}-style neighbor projection from PCA seed`, mode);
}

function graphProjection(records) {
  const graph = buildNeighborGraph(records, 10);
  const positions = pcaProjection(records).positions;
  for (let iter = 0; iter < 36; iter += 1) {
    for (let i = 0; i < records.length; i += 1) {
      for (const neighbor of graph[i]) {
        const j = neighbor.index;
        const dx = positions[j * 3] - positions[i * 3];
        const dy = positions[j * 3 + 1] - positions[i * 3 + 1];
        const dz = positions[j * 3 + 2] - positions[i * 3 + 2];
        positions[i * 3] += dx * 0.011 * neighbor.similarity;
        positions[i * 3 + 1] += dy * 0.011 * neighbor.similarity;
        positions[i * 3 + 2] += dz * 0.011 * neighbor.similarity;
      }
    }
  }
  return normalizePositions(positions, "raw similarity graph layout", "graph");
}

function buildNeighborGraph(records, k = 8) {
  const targetCandidates = records.length <= 10000 ? 420 : 260;
  const stride = Math.max(1, Math.floor(records.length / targetCandidates));
  const dims = Math.min(records[0]?.vector.length || 0, records.length <= 10000 ? 96 : 64);
  return records.map((record, index) => {
    const rows = [];
    for (let i = 0; i < records.length; i += stride) {
      if (i === index) continue;
      const similarity = cosine(record.vector, records[i].vector, dims);
      rows.push({
        index: i,
        similarity,
        distance: 1 - similarity
      });
    }
    rows.sort((a, b) => b.similarity - a.similarity);
    return rows.slice(0, k);
  });
}

function estimateDensity(positions, radius) {
  const n = positions.length / 3;
  const cellSize = radius / 100;
  const cells = new Map();
  const pointCellKeys = new Array(n);
  const localDensity = new Array(n).fill(0);

  for (let i = 0; i < n; i += 1) {
    const key = pointCellKey(positions, i, cellSize);
    pointCellKeys[i] = key;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(i);
  }

  for (let i = 0; i < n; i += 1) {
    const [cx, cy, cz] = decodeKey(pointCellKeys[i]);
    let count = 0;
    for (let x = cx - 1; x <= cx + 1; x += 1) {
      for (let y = cy - 1; y <= cy + 1; y += 1) {
        for (let z = cz - 1; z <= cz + 1; z += 1) {
          count += cells.get(encodeKey(x, y, z))?.length || 0;
        }
      }
    }
    localDensity[i] = count;
  }

  return {
    cellSize,
    cellKeys: [...cells.keys()],
    pointCellKeys,
    localDensity,
    cells
  };
}

function assignGridClusters(cellKeys) {
  const occupied = new Set(cellKeys);
  const cellCluster = new Map();
  let clusterId = 0;

  for (const start of cellKeys) {
    if (cellCluster.has(start)) continue;
    const queue = [start];
    cellCluster.set(start, clusterId);
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const [cx, cy, cz] = decodeKey(queue[cursor]);
      for (let x = cx - 1; x <= cx + 1; x += 1) {
        for (let y = cy - 1; y <= cy + 1; y += 1) {
          for (let z = cz - 1; z <= cz + 1; z += 1) {
            const key = encodeKey(x, y, z);
            if (occupied.has(key) && !cellCluster.has(key)) {
              cellCluster.set(key, clusterId);
              queue.push(key);
            }
          }
        }
      }
    }
    clusterId += 1;
  }

  return { cellCluster, clusterCount: clusterId };
}

function rankSuspiciousRegions(records, positions, densities, clusters, neighborGraph) {
  const maxDensity = Math.max(...densities, 1);
  const clusterSizes = new Map();
  const sourceCounts = new Map();
  const metadataCounts = new Map();

  for (let i = 0; i < records.length; i += 1) {
    clusterSizes.set(clusters[i], (clusterSizes.get(clusters[i]) || 0) + 1);
    const source = sourceKey(records[i]);
    sourceCounts.set(source, (sourceCounts.get(source) || 0) + 1);
    const metadata = metadataKey(records[i]);
    metadataCounts.set(metadata, (metadataCounts.get(metadata) || 0) + 1);
  }

  const scored = records.map((record, index) => {
    const radius = Math.hypot(
      positions[index * 3],
      positions[index * 3 + 1],
      positions[index * 3 + 2]
    );
    const neighbors = neighborGraph[index] || [];
    const avgNeighborDistance = neighbors.reduce((sum, row) => sum + row.distance, 0) / Math.max(1, neighbors.length);
    const duplicatePressure = neighbors.filter((row) => row.similarity > 0.985).length / Math.max(1, neighbors.length);
    const sparse = 1 - Math.min(1, densities[index] / maxDensity);
    const smallCluster = 1 / Math.sqrt(clusterSizes.get(clusters[index]) || 1);
    const isolatedSource = 1 / Math.sqrt(sourceCounts.get(sourceKey(record)) || 1);
    const metadataRare = 1 / Math.sqrt(metadataCounts.get(metadataKey(record)) || 1);
    const score = clamp01(
      sparse * 0.30 +
      avgNeighborDistance * 0.24 +
      Math.min(1, radius / 3.2) * 0.13 +
      smallCluster * 0.13 +
      isolatedSource * 0.08 +
      metadataRare * 0.07 +
      duplicatePressure * 0.05
    );
    const issue = classifyIssue({ sparse, avgNeighborDistance, duplicatePressure, isolatedSource, metadataRare, smallCluster });
    return {
      index,
      score,
      density: densities[index],
      cluster: clusters[index],
      avgNeighborDistance,
      duplicatePressure,
      issue,
      record
    };
  });

  scored.sort((a, b) => b.score - a.score);
  const outliers = scored.filter((row) => row.issue.kind === "outlier").slice(0, 24);
  const issues = summarizeIssues(scored);
  return {
    scores: scored.reduce((acc, row) => {
      acc[row.index] = row.score;
      return acc;
    }, new Array(records.length).fill(0)),
    candidates: scored.slice(0, Math.min(32, scored.length)),
    outliers,
    issues
  };
}

function classifyIssue(metrics) {
  if (metrics.duplicatePressure > 0.45) return { kind: "duplicate-clump", label: "duplicate clump" };
  if (metrics.avgNeighborDistance > 0.62) return { kind: "outlier", label: "weak retrieval neighborhood" };
  if (metrics.sparse > 0.82) return { kind: "coverage-gap", label: "low local density" };
  if (metrics.smallCluster > 0.2) return { kind: "isolated-cluster", label: "isolated cluster" };
  if (metrics.metadataRare > 0.24) return { kind: "metadata-gap", label: "rare metadata coverage" };
  if (metrics.isolatedSource > 0.24) return { kind: "source-drift", label: "isolated source chunks" };
  return { kind: "watch", label: "watch region" };
}

function summarizeIssues(scored) {
  const counts = new Map();
  for (const row of scored.slice(0, Math.min(scored.length, 250))) {
    counts.set(row.issue.label, (counts.get(row.issue.label) || 0) + 1);
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
}

function makeLodPlan(renderedPoints, totalPoints) {
  if (totalPoints <= 10000) return { tier: "10k", renderPoints: renderedPoints, strategy: "render all points" };
  if (totalPoints <= 100000) return { tier: "100k", renderPoints: renderedPoints, strategy: "sample points, keep picking" };
  if (totalPoints <= 1000000) return { tier: "1M", renderPoints: renderedPoints, strategy: "sample first, density grid" };
  return { tier: "10M+", renderPoints: renderedPoints, strategy: "show aggregates first" };
}

function makeColors(clusters, densities, gapScores, mode) {
  const colors = new Float32Array(clusters.length * 3);
  const maxDensity = Math.max(...densities, 1);
  for (let i = 0; i < clusters.length; i += 1) {
    let color;
    if (mode === "density") {
      color = heat(densities[i] / maxDensity);
    } else if (mode === "gap") {
      color = heat(gapScores[i] || 0, true);
    } else {
      color = PALETTE[Math.abs(clusters[i]) % PALETTE.length];
    }
    colors[i * 3] = color[0];
    colors[i * 3 + 1] = color[1];
    colors[i * 3 + 2] = color[2];
  }
  return colors;
}

function vectorMeans(records, dims) {
  const means = new Float64Array(dims);
  for (const record of records) {
    for (let d = 0; d < dims; d += 1) means[d] += Number(record.vector[d] || 0);
  }
  for (let d = 0; d < dims; d += 1) means[d] /= records.length || 1;
  return means;
}

function powerIteration(records, means, previousAxes) {
  const dims = means.length;
  let axis = new Float64Array(dims);
  for (let d = 0; d < dims; d += 1) axis[d] = Math.sin((d + 1) * 12.9898) * 0.5 + 0.5;
  axis = orthonormalize(axis, previousAxes);

  for (let iter = 0; iter < 18; iter += 1) {
    const next = new Float64Array(dims);
    for (const record of records) {
      let dot = 0;
      for (let d = 0; d < dims; d += 1) dot += (Number(record.vector[d] || 0) - means[d]) * axis[d];
      for (let d = 0; d < dims; d += 1) next[d] += (Number(record.vector[d] || 0) - means[d]) * dot;
    }
    axis = orthonormalize(next, previousAxes);
  }
  return axis;
}

function orthonormalize(axis, previousAxes) {
  for (const previous of previousAxes) {
    let dot = 0;
    for (let d = 0; d < axis.length; d += 1) dot += axis[d] * previous[d];
    for (let d = 0; d < axis.length; d += 1) axis[d] -= dot * previous[d];
  }
  let norm = 0;
  for (let d = 0; d < axis.length; d += 1) norm += axis[d] * axis[d];
  norm = Math.sqrt(norm) || 1;
  for (let d = 0; d < axis.length; d += 1) axis[d] /= norm;
  return axis;
}

function projectOnAxes(records, means, axes, description, mode) {
  const raw = new Float32Array(records.length * 3);
  for (let i = 0; i < records.length; i += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      let value = 0;
      for (let d = 0; d < means.length; d += 1) {
        value += (Number(records[i].vector[d] || 0) - means[d]) * axes[axis][d];
      }
      raw[i * 3 + axis] = value;
    }
  }
  return normalizePositions(raw, description, mode);
}

function normalizePositions(raw, description, mode) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < raw.length / 3; i += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = raw[i * 3 + axis];
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    }
  }

  const scale = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 1e-6);
  const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  for (let i = 0; i < raw.length / 3; i += 1) {
    raw[i * 3] = ((raw[i * 3] - center[0]) / scale) * 4.2;
    raw[i * 3 + 1] = ((raw[i * 3 + 1] - center[1]) / scale) * 4.2;
    raw[i * 3 + 2] = ((raw[i * 3 + 2] - center[2]) / scale) * 4.2;
  }

  return {
    positions: raw,
    extents: { min, max },
    mode,
    description
  };
}

function pointCellKey(positions, index, cellSize) {
  return encodeKey(
    Math.floor(positions[index * 3] / cellSize),
    Math.floor(positions[index * 3 + 1] / cellSize),
    Math.floor(positions[index * 3 + 2] / cellSize)
  );
}

function encodeKey(x, y, z) {
  return `${x},${y},${z}`;
}

function decodeKey(key) {
  return key.split(",").map(Number);
}

function sourceKey(record) {
  return String(record.metadata?.source || record.metadata?.file || record.metadata?.document_id || record.id.split("-").slice(0, -1).join("-") || record.sourceCollection);
}

function metadataKey(record) {
  const metadata = record.metadata || {};
  return String(metadata.topic || metadata.category || metadata.type || metadata.kind || "metadata-missing");
}

function heat(value, reverse = false) {
  const v = clamp01(reverse ? value : 1 - value);
  const cold = [0.23, 0.48, 0.92];
  const mid = [0.24, 0.82, 0.70];
  const hot = [0.96, 0.58, 0.22];
  if (v < 0.5) return lerpColor(cold, mid, v * 2);
  return lerpColor(mid, hot, (v - 0.5) * 2);
}

function lerpColor(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t
  ];
}

function cosine(a, b, maxDims = Math.min(a.length, b.length)) {
  let dot = 0;
  let an = 0;
  let bn = 0;
  const length = Math.min(a.length, b.length, maxDims);
  for (let i = 0; i < length; i += 1) {
    const av = Number(a[i] || 0);
    const bv = Number(b[i] || 0);
    dot += av * bv;
    an += av * av;
    bn += bv * bv;
  }
  return dot / (Math.sqrt(an) * Math.sqrt(bn) || 1);
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}
