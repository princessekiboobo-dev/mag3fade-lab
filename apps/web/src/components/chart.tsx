"use client";

import * as React from "react";
import {
  ColorType,
  CrosshairMode,
  createChart,
  type IChartApi,
  type LineWidth,
  type UTCTimestamp,
} from "lightweight-charts";

export interface ChartPoint {
  time: string | number;
  value: number;
}

export interface ChartSeries {
  id: string;
  label: string;
  color: string;
  type: "line" | "area";
  lineWidth?: number;
  data: ChartPoint[];
  priceFormat?: { type: "price" | "percent" | "volume"; precision: number; minMove?: number };
  topColor?: string;
  bottomColor?: string;
}

function toSeconds(time: string | number): number | null {
  if (typeof time === "number") {
    if (!Number.isFinite(time)) return null;
    return time > 10_000_000_000 ? Math.floor(time / 1000) : Math.floor(time);
  }
  const ms = Date.parse(time);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function normalizeData(data: ChartPoint[]): Array<{ time: UTCTimestamp; value: number }> {
  const byTime = new Map<number, number>();
  for (const point of data) {
    if (!Number.isFinite(point.value)) continue;
    const seconds = toSeconds(point.time);
    if (seconds === null) continue;
    byTime.set(seconds, point.value);
  }
  return [...byTime.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([time, value]) => ({ time: time as UTCTimestamp, value }));
}

export function TimeSeriesChart({
  series,
  height = 280,
  valueFormatter,
  timeVisible = true,
  showLegend = true,
  className,
  fitContent = true,
}: {
  series: ChartSeries[];
  height?: number;
  valueFormatter?: (value: number) => string;
  timeVisible?: boolean;
  showLegend?: boolean;
  className?: string;
  fitContent?: boolean;
}) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [hasData, setHasData] = React.useState(false);
  const seriesSignature = React.useMemo(
    () =>
      series
        .map((s) => `${s.id}:${s.color}:${s.type}:${s.lineWidth ?? 2}:${s.data.length}:${s.data[0]?.value ?? ""}:${s.data[s.data.length - 1]?.value ?? ""}`)
        .join("|"),
    [series],
  );

  React.useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const nonEmpty = series.filter((s) => s.data.length > 0);
    setHasData(nonEmpty.length > 0);

    const chart: IChartApi = createChart(el, {
      width: Math.max(280, el.clientWidth),
      height,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#8b8d93",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        fontSize: 10,
      },
      grid: {
        vertLines: { color: "rgba(255,255,255,0.035)" },
        horzLines: { color: "rgba(255,255,255,0.035)" },
      },
      rightPriceScale: {
        borderColor: "rgba(255,255,255,0.08)",
        scaleMargins: { top: 0.12, bottom: 0.08 },
      },
      timeScale: {
        borderColor: "rgba(255,255,255,0.08)",
        timeVisible,
        secondsVisible: false,
        rightOffset: 2,
        barSpacing: 6,
        minBarSpacing: 0.5,
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "rgba(255,255,255,0.25)", labelBackgroundColor: "#272930" },
        horzLine: { color: "rgba(255,255,255,0.25)", labelBackgroundColor: "#272930" },
      },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
      localization: {
        priceFormatter: valueFormatter ? (value: number) => valueFormatter(value) : undefined,
      },
    });

    for (const spec of nonEmpty) {
      const data = normalizeData(spec.data);
      if (data.length === 0) continue;
      const priceFormat = spec.priceFormat ?? { type: "price" as const, precision: 2, minMove: 0.01 };
      if (spec.type === "area") {
        const area = chart.addAreaSeries({
          lineColor: spec.color,
          topColor: spec.topColor ?? `${spec.color}33`,
          bottomColor: spec.bottomColor ?? `${spec.color}05`,
          lineWidth: (spec.lineWidth ?? 2) as LineWidth,
          priceFormat,
          priceLineVisible: false,
          lastValueVisible: true,
          crosshairMarkerVisible: true,
        });
        area.setData(data);
      } else {
        const line = chart.addLineSeries({
          color: spec.color,
          lineWidth: (spec.lineWidth ?? 2) as LineWidth,
          priceFormat,
          priceLineVisible: false,
          lastValueVisible: true,
          crosshairMarkerVisible: true,
        });
        line.setData(data);
      }
    }

    if (fitContent && nonEmpty.length > 0) {
      chart.timeScale().fitContent();
    }

    const observer = new ResizeObserver(() => {
      if (!containerRef.current) return;
      chart.applyOptions({ width: Math.max(280, containerRef.current.clientWidth), height });
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      chart.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesSignature, height, timeVisible, fitContent]);

  return (
    <div className={className}>
      {showLegend ? (
        <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          {series.map((s) => (
            <span key={s.id} className="inline-flex items-center gap-1.5">
              <span className="inline-block h-1.5 w-3 rounded-sm" style={{ backgroundColor: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      ) : null}
      <div className="relative w-full" style={{ height }}>
        <div ref={containerRef} className="h-full w-full" />
        {!hasData ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
            No chart data for this period
          </div>
        ) : null}
      </div>
    </div>
  );
}
