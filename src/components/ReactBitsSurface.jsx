export function ReactBitsSurface({ theme }) {
  return (
    <div className="bits-surface" aria-hidden="true" data-theme={theme}>
      <div className="bits-scan" />
      <div className="bits-vignette" />
    </div>
  );
}
