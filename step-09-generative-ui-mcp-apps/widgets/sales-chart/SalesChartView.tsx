import type { SalesBucket, SalesChartData, SalesChartViewState } from "./data";
import { formatTotal, groupLabel, numericTotal, shortLabel } from "./data";

const CHART_HEIGHT = 220;
const PLOT_TOP = 20;
const PLOT_BOTTOM = 170;
const BAR_WIDTH = 28;
const BUCKET_SPACING = 64;
const CHART_PADDING = 24;

type BarGeometry = {
  bucket: SalesBucket;
  x: number;
  y: number;
  height: number;
  labelX: number;
};

function buildBars(data: SalesChartData): { width: number; bars: BarGeometry[] } {
  const maxTotal = data.summary.reduce(
    (highest, bucket) => Math.max(highest, numericTotal(bucket.total)),
    0,
  );
  const width = Math.max(
    320,
    data.summary.length * BUCKET_SPACING + CHART_PADDING * 2,
  );
  const bars = data.summary.map((bucket, index) => {
    const value = numericTotal(bucket.total);
    const height = maxTotal > 0 && value > 0 ? (value / maxTotal) * (PLOT_BOTTOM - PLOT_TOP) : 0;
    const x = CHART_PADDING + index * BUCKET_SPACING + (BUCKET_SPACING - BAR_WIDTH) / 2;
    return { bucket, x, y: PLOT_BOTTOM - height, height, labelX: x + BAR_WIDTH / 2 };
  });
  return { width, bars };
}

function SalesChart({ data }: { data: SalesChartData }) {
  const { width, bars } = buildBars(data);
  const group = groupLabel(data.group);

  return (
    <section className="widget-shell sales-widget" aria-label="Sales summary">
      <header className="sales-header">
        <h1>Sales summary</h1>
        <p className="sales-group">{group}</p>
      </header>

      {data.summary.length === 0 ? (
        <div className="sales-state" role="status">
          <p>No sales to chart yet.</p>
          <p className="sales-hint">
            Ask the assistant to create an order, or choose another grouping.
          </p>
        </div>
      ) : (
        <>
          <div className="sales-chart-scroll">
            <svg
              className="sales-chart"
              width={width}
              height={CHART_HEIGHT}
              viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
              role="img"
              aria-labelledby="sales-chart-title sales-chart-desc"
            >
              <title id="sales-chart-title">{`Sales totals ${group.toLowerCase()}`}</title>
              <desc id="sales-chart-desc">
                {`Bar chart with ${data.summary.length} ${
                  data.summary.length === 1 ? "group" : "groups"
                }, highest total first. The same values are listed in the table below.`}
              </desc>
              <line
                className="sales-baseline"
                x1={CHART_PADDING - 8}
                y1={PLOT_BOTTOM}
                x2={width - CHART_PADDING + 8}
                y2={PLOT_BOTTOM}
              />
              {bars.map((bar, index) => (
                <g key={`${index}-${bar.bucket.key}`}>
                  <rect
                    className="sales-bar"
                    x={bar.x}
                    y={bar.y}
                    width={BAR_WIDTH}
                    height={bar.height}
                    rx="4"
                  >
                    <title>{`${bar.bucket.key}: ${formatTotal(bar.bucket.total)}`}</title>
                  </rect>
                  <text
                    className="sales-bar-value"
                    x={bar.labelX}
                    y={Math.max(12, bar.y - 6)}
                    textAnchor="middle"
                  >
                    {formatTotal(bar.bucket.total)}
                  </text>
                  <text
                    className="sales-axis-label"
                    x={bar.labelX}
                    y={PLOT_BOTTOM + 18}
                    textAnchor="middle"
                  >
                    {shortLabel(bar.bucket.key)}
                  </text>
                </g>
              ))}
            </svg>
          </div>

          <div className="sales-table-scroll">
            <table className="sales-table">
              <caption className="sales-caption">Sales totals by {data.group}</caption>
              <thead>
                <tr>
                  <th scope="col">{group.replace("By ", "")}</th>
                  <th scope="col" className="sales-total">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.summary.map((bucket, index) => (
                  <tr key={`${index}-${bucket.key}`}>
                    <td>{bucket.key}</td>
                    <td className="sales-total">{formatTotal(bucket.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

// Presentational view for every SalesChart state. Bucket keys, totals and
// error messages are rendered only as React text children, never as HTML.
export function SalesChartView({ state }: { state: SalesChartViewState }) {
  if (state.status === "loading") {
    return (
      <section className="widget-shell sales-widget" aria-busy="true">
        <header className="sales-header">
          <h1>Sales summary</h1>
        </header>
        <div className="sales-state" role="status">
          <p>Loading sales summary…</p>
        </div>
      </section>
    );
  }

  if (state.status === "error") {
    return (
      <section className="widget-shell sales-widget">
        <header className="sales-header">
          <h1>Sales summary</h1>
        </header>
        <div className="sales-state" role="alert">
          <p className="widget-error">{state.message}</p>
        </div>
      </section>
    );
  }

  return <SalesChart data={state.data} />;
}
