const MAGIC = 0x4c414355;
const VERSION = 1;
const HEADER_BYTES = 32;

export function packAnalysisFrame(analysis) {
  const count = analysis.records.length;
  const positions = analysis.positions;
  const colors = analysis.colors;
  const density = Uint32Array.from(analysis.density);
  const clusters = Int32Array.from(analysis.clusters);
  const gapScores = Float32Array.from(analysis.gapScores);
  const byteLength =
    HEADER_BYTES +
    positions.byteLength +
    colors.byteLength +
    density.byteLength +
    clusters.byteLength +
    gapScores.byteLength;
  const buffer = new ArrayBuffer(byteLength);
  const view = new DataView(buffer);
  let offset = 0;
  view.setUint32(offset, MAGIC, true); offset += 4;
  view.setUint32(offset, VERSION, true); offset += 4;
  view.setUint32(offset, count, true); offset += 4;
  view.setUint32(offset, positions.byteLength, true); offset += 4;
  view.setUint32(offset, colors.byteLength, true); offset += 4;
  view.setUint32(offset, density.byteLength, true); offset += 4;
  view.setUint32(offset, clusters.byteLength, true); offset += 4;
  view.setUint32(offset, gapScores.byteLength, true); offset += 4;
  copyBytes(buffer, offset, positions); offset += positions.byteLength;
  copyBytes(buffer, offset, colors); offset += colors.byteLength;
  copyBytes(buffer, offset, density); offset += density.byteLength;
  copyBytes(buffer, offset, clusters); offset += clusters.byteLength;
  copyBytes(buffer, offset, gapScores);
  return buffer;
}

export function unpackAnalysisFrame(buffer) {
  const view = new DataView(buffer);
  let offset = 0;
  const magic = view.getUint32(offset, true); offset += 4;
  const version = view.getUint32(offset, true); offset += 4;
  if (magic !== MAGIC || version !== VERSION) {
    throw new Error("Invalid Lacuna binary frame.");
  }
  const count = view.getUint32(offset, true); offset += 4;
  const positionBytes = view.getUint32(offset, true); offset += 4;
  const colorBytes = view.getUint32(offset, true); offset += 4;
  const densityBytes = view.getUint32(offset, true); offset += 4;
  const clusterBytes = view.getUint32(offset, true); offset += 4;
  const gapBytes = view.getUint32(offset, true); offset += 4;
  const positions = new Float32Array(buffer.slice(offset, offset + positionBytes)); offset += positionBytes;
  const colors = new Float32Array(buffer.slice(offset, offset + colorBytes)); offset += colorBytes;
  const density = new Uint32Array(buffer.slice(offset, offset + densityBytes)); offset += densityBytes;
  const clusters = new Int32Array(buffer.slice(offset, offset + clusterBytes)); offset += clusterBytes;
  const gapScores = new Float32Array(buffer.slice(offset, offset + gapBytes));
  return { count, positions, colors, density, clusters, gapScores };
}

function copyBytes(target, offset, typedArray) {
  new Uint8Array(target, offset, typedArray.byteLength).set(new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength));
}
