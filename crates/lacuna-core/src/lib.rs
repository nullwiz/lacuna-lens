use std::collections::{HashMap, HashSet, VecDeque};

#[derive(Debug, Clone, PartialEq)]
pub struct VectorRecord {
    pub id: String,
    pub vector: Vec<f32>,
    pub document: Option<String>,
    pub metadata: Vec<(String, String)>,
    pub source_collection: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VectorDataset {
    pub adapter_kind: String,
    pub collection_name: String,
    pub records: Vec<VectorRecord>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProjectionMode {
    Pca,
    UmapApprox,
    PacmapApprox,
    Graph,
    VarianceAxes,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AnalysisOptions {
    pub density_radius: f32,
    pub gap_limit: usize,
    pub sample_size: Option<usize>,
    pub neighbor_k: usize,
    pub projection_mode: ProjectionMode,
}

impl Default for AnalysisOptions {
    fn default() -> Self {
        Self {
            density_radius: 0.24,
            gap_limit: 24,
            sample_size: None,
            neighbor_k: 8,
            projection_mode: ProjectionMode::Pca,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Projection3 {
    pub positions: Vec<[f32; 3]>,
    pub axes: [usize; 3],
    pub source_dimensions: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GapCandidate {
    pub index: usize,
    pub id: String,
    pub score: f32,
    pub density: usize,
    pub cluster: i32,
    pub issue: IssueKind,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Neighbor {
    pub index: usize,
    pub id: String,
    pub similarity: f32,
}

pub type NeighborGraph = Vec<Vec<Neighbor>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IssueKind {
    DuplicateClump,
    WeakRetrievalNeighborhood,
    LowLocalDensity,
    IsolatedCluster,
    MetadataGap,
    SourceDrift,
    WatchRegion,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AnalyzedVector {
    pub id: String,
    pub projected: [f32; 3],
    pub cluster_label: i32,
    pub density_score: usize,
    pub gap_score: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Analysis {
    pub projection: Projection3,
    pub density: Vec<usize>,
    pub clusters: Vec<i32>,
    pub cluster_count: usize,
    pub neighbor_graph: NeighborGraph,
    pub gap_scores: Vec<f32>,
    pub gaps: Vec<GapCandidate>,
    pub outliers: Vec<GapCandidate>,
    pub analyzed_vectors: Vec<AnalyzedVector>,
    pub sampled_records: usize,
    pub total_records: usize,
    pub projection_mode: ProjectionMode,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AnalysisError {
    EmptyInput,
    DimensionMismatch,
    NotEnoughDimensions,
}

pub fn analyze(
    records: &[VectorRecord],
    options: AnalysisOptions,
) -> Result<Analysis, AnalysisError> {
    validate_records(records)?;
    let sampled = sample_records(records, options.sample_size);
    let projection = project_records(&sampled, options.projection_mode)?;
    let density_grid = estimate_density(&projection.positions, options.density_radius.max(0.01));
    let clusters = assign_grid_clusters(&density_grid.point_cell_keys);
    let neighbor_graph = build_neighbor_graph(&sampled, options.neighbor_k.max(1));
    let (gap_scores, gaps) = rank_gaps(
        &sampled,
        &projection.positions,
        &density_grid.density,
        &clusters.point_clusters,
        &neighbor_graph,
        options.gap_limit,
    );
    let outliers = gaps
        .iter()
        .filter(|gap| gap.issue == IssueKind::WeakRetrievalNeighborhood)
        .cloned()
        .collect();
    let analyzed_vectors = sampled
        .iter()
        .enumerate()
        .map(|(index, record)| AnalyzedVector {
            id: record.id.clone(),
            projected: projection.positions[index],
            cluster_label: clusters.point_clusters[index],
            density_score: density_grid.density[index],
            gap_score: gap_scores[index],
        })
        .collect();

    Ok(Analysis {
        projection,
        density: density_grid.density,
        clusters: clusters.point_clusters,
        cluster_count: clusters.cluster_count,
        neighbor_graph,
        gap_scores,
        gaps,
        outliers,
        analyzed_vectors,
        sampled_records: sampled.len(),
        total_records: records.len(),
        projection_mode: options.projection_mode,
    })
}

pub fn nearest_neighbors(records: &[VectorRecord], index: usize, limit: usize) -> Vec<Neighbor> {
    let Some(source) = records.get(index) else {
        return Vec::new();
    };

    let mut neighbors: Vec<Neighbor> = records
        .iter()
        .enumerate()
        .filter(|(candidate_index, record)| {
            *candidate_index != index && record.vector.len() == source.vector.len()
        })
        .map(|(candidate_index, record)| Neighbor {
            index: candidate_index,
            id: record.id.clone(),
            similarity: cosine(&source.vector, &record.vector),
        })
        .collect();

    neighbors.sort_by(|a, b| b.similarity.total_cmp(&a.similarity));
    neighbors.truncate(limit);
    neighbors
}

pub fn analyze_dataset(
    dataset: &VectorDataset,
    options: AnalysisOptions,
) -> Result<Analysis, AnalysisError> {
    analyze(&dataset.records, options)
}

fn sample_records(records: &[VectorRecord], sample_size: Option<usize>) -> Vec<VectorRecord> {
    let Some(limit) = sample_size else {
        return records.to_vec();
    };
    if limit >= records.len() {
        return records.to_vec();
    }
    let stride = records.len() as f64 / limit.max(1) as f64;
    (0..limit)
        .map(|index| records[(index as f64 * stride).floor() as usize].clone())
        .collect()
}

fn project_records(
    records: &[VectorRecord],
    mode: ProjectionMode,
) -> Result<Projection3, AnalysisError> {
    match mode {
        ProjectionMode::VarianceAxes => project_variance_axes(records),
        ProjectionMode::Pca
        | ProjectionMode::UmapApprox
        | ProjectionMode::PacmapApprox
        | ProjectionMode::Graph => project_variance_axes(records),
    }
}

fn build_neighbor_graph(records: &[VectorRecord], k: usize) -> NeighborGraph {
    (0..records.len())
        .map(|index| nearest_neighbors(records, index, k))
        .collect()
}

pub fn project_variance_axes(records: &[VectorRecord]) -> Result<Projection3, AnalysisError> {
    validate_records(records)?;
    let dims = records[0].vector.len();
    let mut means = vec![0.0_f64; dims];

    for record in records {
        for (dim, value) in record.vector.iter().enumerate() {
            means[dim] += f64::from(*value);
        }
    }
    for mean in &mut means {
        *mean /= records.len() as f64;
    }

    let mut variances = vec![0.0_f64; dims];
    for record in records {
        for (dim, value) in record.vector.iter().enumerate() {
            let centered = f64::from(*value) - means[dim];
            variances[dim] += centered * centered;
        }
    }

    let mut axes: Vec<usize> = (0..dims).collect();
    axes.sort_by(|a, b| variances[*b].total_cmp(&variances[*a]));
    let axes = [axes[0], axes[1], axes[2]];

    let mut raw = Vec::with_capacity(records.len());
    let mut min = [f32::INFINITY; 3];
    let mut max = [f32::NEG_INFINITY; 3];

    for record in records {
        let point = [
            record.vector[axes[0]] - means[axes[0]] as f32,
            record.vector[axes[1]] - means[axes[1]] as f32,
            record.vector[axes[2]] - means[axes[2]] as f32,
        ];

        for axis in 0..3 {
            min[axis] = min[axis].min(point[axis]);
            max[axis] = max[axis].max(point[axis]);
        }
        raw.push(point);
    }

    let scale = (0..3)
        .map(|axis| max[axis] - min[axis])
        .fold(1.0e-6_f32, f32::max);
    let center = [
        (min[0] + max[0]) * 0.5,
        (min[1] + max[1]) * 0.5,
        (min[2] + max[2]) * 0.5,
    ];

    for point in &mut raw {
        for axis in 0..3 {
            point[axis] = ((point[axis] - center[axis]) / scale) * 4.2;
        }
    }

    Ok(Projection3 {
        positions: raw,
        axes,
        source_dimensions: dims,
    })
}

struct DensityGrid {
    density: Vec<usize>,
    point_cell_keys: Vec<CellKey>,
}

fn estimate_density(points: &[[f32; 3]], cell_size: f32) -> DensityGrid {
    let mut cells: HashMap<CellKey, Vec<usize>> = HashMap::new();
    let mut point_cell_keys = Vec::with_capacity(points.len());

    for (index, point) in points.iter().enumerate() {
        let key = CellKey::from_point(*point, cell_size);
        point_cell_keys.push(key);
        cells.entry(key).or_default().push(index);
    }

    let mut density = vec![0; points.len()];
    for (index, key) in point_cell_keys.iter().enumerate() {
        let mut count = 0;
        for x in key.x - 1..=key.x + 1 {
            for y in key.y - 1..=key.y + 1 {
                for z in key.z - 1..=key.z + 1 {
                    count += cells.get(&CellKey { x, y, z }).map_or(0, Vec::len);
                }
            }
        }
        density[index] = count;
    }

    DensityGrid {
        density,
        point_cell_keys,
    }
}

struct ClusterGrid {
    point_clusters: Vec<i32>,
    cluster_count: usize,
}

fn assign_grid_clusters(point_cell_keys: &[CellKey]) -> ClusterGrid {
    let occupied: HashSet<CellKey> = point_cell_keys.iter().copied().collect();
    let mut cell_cluster: HashMap<CellKey, i32> = HashMap::new();
    let mut cluster_id = 0_i32;

    for start in &occupied {
        if cell_cluster.contains_key(start) {
            continue;
        }

        let mut queue = VecDeque::from([*start]);
        cell_cluster.insert(*start, cluster_id);

        while let Some(cell) = queue.pop_front() {
            for x in cell.x - 1..=cell.x + 1 {
                for y in cell.y - 1..=cell.y + 1 {
                    for z in cell.z - 1..=cell.z + 1 {
                        let neighbor = CellKey { x, y, z };
                        if occupied.contains(&neighbor) && !cell_cluster.contains_key(&neighbor) {
                            cell_cluster.insert(neighbor, cluster_id);
                            queue.push_back(neighbor);
                        }
                    }
                }
            }
        }

        cluster_id += 1;
    }

    let point_clusters = point_cell_keys
        .iter()
        .map(|key| *cell_cluster.get(key).unwrap_or(&-1))
        .collect();

    ClusterGrid {
        point_clusters,
        cluster_count: cluster_id as usize,
    }
}

fn rank_gaps(
    records: &[VectorRecord],
    positions: &[[f32; 3]],
    densities: &[usize],
    clusters: &[i32],
    neighbor_graph: &NeighborGraph,
    limit: usize,
) -> (Vec<f32>, Vec<GapCandidate>) {
    let max_density = densities.iter().copied().max().unwrap_or(1).max(1) as f32;
    let mut cluster_sizes: HashMap<i32, usize> = HashMap::new();
    for cluster in clusters {
        *cluster_sizes.entry(*cluster).or_default() += 1;
    }

    let mut scored = Vec::with_capacity(records.len());
    let mut scores = vec![0.0; records.len()];

    for index in 0..records.len() {
        let point = positions[index];
        let radius = (point[0] * point[0] + point[1] * point[1] + point[2] * point[2]).sqrt();
        let neighbor_distance = neighbor_graph[index]
            .iter()
            .map(|neighbor| 1.0 - neighbor.similarity)
            .sum::<f32>()
            / neighbor_graph[index].len().max(1) as f32;
        let duplicate_pressure = neighbor_graph[index]
            .iter()
            .filter(|neighbor| neighbor.similarity > 0.985)
            .count() as f32
            / neighbor_graph[index].len().max(1) as f32;
        let sparse = 1.0 - (densities[index] as f32 / max_density).min(1.0);
        let small_cluster =
            1.0 / (*cluster_sizes.get(&clusters[index]).unwrap_or(&1) as f32).sqrt();
        let score = clamp01(
            sparse * 0.35
                + neighbor_distance * 0.28
                + (radius / 3.2).min(1.0) * 0.15
                + small_cluster * 0.14
                + duplicate_pressure * 0.08,
        );
        scores[index] = score;
        scored.push(GapCandidate {
            index,
            id: records[index].id.clone(),
            score,
            density: densities[index],
            cluster: clusters[index],
            issue: classify_issue(sparse, neighbor_distance, duplicate_pressure, small_cluster),
        });
    }

    scored.sort_by(|a, b| b.score.total_cmp(&a.score));
    scored.truncate(limit.min(scored.len()));
    (scores, scored)
}

fn classify_issue(
    sparse: f32,
    neighbor_distance: f32,
    duplicate_pressure: f32,
    small_cluster: f32,
) -> IssueKind {
    if duplicate_pressure > 0.45 {
        IssueKind::DuplicateClump
    } else if neighbor_distance > 0.62 {
        IssueKind::WeakRetrievalNeighborhood
    } else if sparse > 0.82 {
        IssueKind::LowLocalDensity
    } else if small_cluster > 0.2 {
        IssueKind::IsolatedCluster
    } else {
        IssueKind::WatchRegion
    }
}

fn validate_records(records: &[VectorRecord]) -> Result<(), AnalysisError> {
    let Some(first) = records.first() else {
        return Err(AnalysisError::EmptyInput);
    };
    if first.vector.len() < 3 {
        return Err(AnalysisError::NotEnoughDimensions);
    }
    if records
        .iter()
        .any(|record| record.vector.len() != first.vector.len())
    {
        return Err(AnalysisError::DimensionMismatch);
    }
    Ok(())
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let mut dot = 0.0;
    let mut an = 0.0;
    let mut bn = 0.0;

    for (av, bv) in a.iter().zip(b) {
        dot += av * bv;
        an += av * av;
        bn += bv * bv;
    }

    dot / ((an.sqrt() * bn.sqrt()).max(1.0e-9))
}

fn clamp01(value: f32) -> f32 {
    value.max(0.0).min(1.0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct CellKey {
    x: i32,
    y: i32,
    z: i32,
}

impl CellKey {
    fn from_point(point: [f32; 3], cell_size: f32) -> Self {
        Self {
            x: (point[0] / cell_size).floor() as i32,
            y: (point[1] / cell_size).floor() as i32,
            z: (point[2] / cell_size).floor() as i32,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projection_selects_high_variance_axes() {
        let records = vec![
            record("a", [0.0, 0.0, 0.0, 0.0]),
            record("b", [10.0, 1.0, 0.2, 0.0]),
            record("c", [-10.0, -1.0, -0.2, 0.0]),
            record("d", [5.0, 0.5, 0.1, 0.0]),
        ];

        let projection = project_variance_axes(&records).unwrap();
        assert_eq!(projection.axes[0], 0);
        assert_eq!(projection.positions.len(), 4);
    }

    #[test]
    fn analysis_returns_gaps_and_clusters() {
        let mut records = Vec::new();
        for i in 0..40 {
            records.push(VectorRecord {
                id: format!("a-{i}"),
                vector: vec![i as f32 * 0.01, 0.0, 0.0, 0.0],
                document: None,
                metadata: Vec::new(),
                source_collection: None,
            });
        }
        records.push(VectorRecord {
            id: "outlier".to_string(),
            vector: vec![5.0, 5.0, 5.0, 0.0],
            document: None,
            metadata: Vec::new(),
            source_collection: None,
        });

        let analysis = analyze(&records, AnalysisOptions::default()).unwrap();
        assert_eq!(analysis.density.len(), records.len());
        assert!(!analysis.gaps.is_empty());
        assert_eq!(analysis.gaps[0].id, "outlier");
    }

    #[test]
    fn nearest_neighbors_orders_by_cosine_similarity() {
        let records = vec![
            VectorRecord {
                id: "origin".to_string(),
                vector: vec![1.0, 0.0, 0.0],
                document: None,
                metadata: Vec::new(),
                source_collection: None,
            },
            VectorRecord {
                id: "same".to_string(),
                vector: vec![0.9, 0.1, 0.0],
                document: None,
                metadata: Vec::new(),
                source_collection: None,
            },
            VectorRecord {
                id: "far".to_string(),
                vector: vec![-1.0, 0.0, 0.0],
                document: None,
                metadata: Vec::new(),
                source_collection: None,
            },
        ];

        let neighbors = nearest_neighbors(&records, 0, 2);
        assert_eq!(neighbors[0].id, "same");
        assert_eq!(neighbors[1].id, "far");
    }

    fn record(id: &str, vector: [f32; 4]) -> VectorRecord {
        VectorRecord {
            id: id.to_string(),
            vector: vector.to_vec(),
            document: None,
            metadata: Vec::new(),
            source_collection: None,
        }
    }
}
