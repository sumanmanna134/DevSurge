/**
 * Copyright (c) 2026 Suman Manna <manna.suman134@gmail.com>
 */

import React, { useEffect, useState } from 'react';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  ArcElement,
  Title,
  Tooltip,
  Legend,
  Filler
} from 'chart.js';
import { Line, Doughnut } from 'react-chartjs-2';
import type { RunStats } from '../../../src/types';

ChartJS.register(
  CategoryScale, LinearScale, PointElement, LineElement,
  ArcElement, Title, Tooltip, Legend, Filler
);

// ── Types ─────────────────────────────────────────────────────────────────────

interface MetricsDashboardProps {
  stats: RunStats;
  isRunning: boolean;
}

interface TimeSeriesPoint {
  label: string;
  rps: number;
  avgRps: number;
  p50: number;
  p95: number;
  p99: number;
}

const MAX_DATA_POINTS = 120;

// ── Google palette ─────────────────────────────────────────────────────────────

const G = {
  blue:   '#1a73e8',
  green:  '#34a853',
  red:    '#ea4335',
  yellow: '#fbbc04',
  blueA:  'rgba(26,115,232,0.12)',
};

// ── Component ─────────────────────────────────────────────────────────────────

export function MetricsDashboard({ stats, isRunning }: MetricsDashboardProps): React.ReactElement {
  const [timeSeries, setTimeSeries] = useState<TimeSeriesPoint[]>([]);

  useEffect(() => {
    const elapsed = stats.elapsedSeconds;
    const mm = Math.floor(elapsed / 60).toString().padStart(2, '0');
    const ss = Math.floor(elapsed % 60).toString().padStart(2, '0');

    setTimeSeries(prev => {
      const next: TimeSeriesPoint = {
        label: `${mm}:${ss}`,
        rps: parseFloat(stats.currentRps.toFixed(1)),
        avgRps: parseFloat(stats.avgRps.toFixed(1)),
        p50: stats.p50,
        p95: stats.p95,
        p99: stats.p99
      };
      const updated = [...prev, next];
      return updated.length > MAX_DATA_POINTS ? updated.slice(updated.length - MAX_DATA_POINTS) : updated;
    });
  }, [stats]);

  const labels = timeSeries.map(p => p.label);

  // ── Chart datasets ─────────────────────────────────────────────────────────

  const rpsChartData = {
    labels,
    datasets: [
      {
        label: 'Current RPS',
        data: timeSeries.map(p => p.rps),
        borderColor: G.blue,
        backgroundColor: G.blueA,
        fill: true,
        tension: 0.4,
        pointRadius: 0,
        borderWidth: 2
      },
      {
        label: 'Avg RPS',
        data: timeSeries.map(p => p.avgRps),
        borderColor: G.yellow,
        backgroundColor: 'transparent',
        tension: 0.4,
        pointRadius: 0,
        borderWidth: 1.5,
        borderDash: [5, 4]
      }
    ]
  };

  const latencyChartData = {
    labels,
    datasets: [
      {
        label: 'P99',
        data: timeSeries.map(p => p.p99),
        borderColor: G.red,
        backgroundColor: 'transparent',
        tension: 0.4,
        pointRadius: 0,
        borderWidth: 2
      },
      {
        label: 'P95',
        data: timeSeries.map(p => p.p95),
        borderColor: G.yellow,
        backgroundColor: 'transparent',
        tension: 0.4,
        pointRadius: 0,
        borderWidth: 1.5
      },
      {
        label: 'P50',
        data: timeSeries.map(p => p.p50),
        borderColor: G.green,
        backgroundColor: 'transparent',
        tension: 0.4,
        pointRadius: 0,
        borderWidth: 1.5
      }
    ]
  };

  // Status code doughnut
  const statusEntries = Object.entries(stats.statusCodeDistribution).sort(([a], [b]) => a.localeCompare(b));

  const statusColor = (code: string): string => {
    const n = parseInt(code, 10);
    if (n >= 200 && n < 300) return G.green;
    if (n >= 300 && n < 400) return G.blue;
    if (n >= 400 && n < 500) return G.yellow;
    if (n >= 500) return G.red;
    return '#9aa0a6';
  };

  const statusChartData = {
    labels: statusEntries.map(([code]) => `HTTP ${code}`),
    datasets: [{
      data: statusEntries.map(([, count]) => count),
      backgroundColor: statusEntries.map(([code]) => statusColor(code)),
      borderWidth: 0,
      hoverOffset: 4
    }]
  };

  const chartTextColor = 'var(--text-muted)';
  const gridColor = 'rgba(148,163,184,0.15)';

  const commonLineOptions = {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 0 },
    interaction: { intersect: false, mode: 'index' as const },
    scales: {
      x: {
        ticks: { maxTicksLimit: 6, color: chartTextColor, font: { size: 11 } },
        grid: { color: gridColor },
        border: { color: gridColor }
      },
      y: {
        beginAtZero: true,
        ticks: { color: chartTextColor, font: { size: 11 } },
        grid: { color: gridColor },
        border: { color: gridColor }
      }
    },
    plugins: {
      legend: {
        labels: { color: chartTextColor, boxWidth: 12, font: { size: 11 }, padding: 12 }
      },
      tooltip: {
        backgroundColor: 'rgba(32,33,36,0.92)',
        titleColor: '#fff',
        bodyColor: 'rgba(255,255,255,0.8)',
        padding: 10,
        cornerRadius: 8,
        titleFont: { size: 12 },
        bodyFont: { size: 11 }
      }
    }
  };

  // ── Derived metrics ─────────────────────────────────────────────────────────

  const errorRate = stats.totalRequests > 0
    ? ((stats.errorCount / stats.totalRequests) * 100).toFixed(2)
    : '0.00';

  const throughputMB = (stats.totalBytesReceived / 1024 / 1024).toFixed(2);
  const errorRateNum = parseFloat(errorRate);

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="metrics-dashboard">

      {/* Status strip */}
      {isRunning && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '10px 14px',
          background: 'var(--accent-subtle)',
          border: '1px solid var(--accent-border)',
          borderRadius: 8,
          fontSize: 12,
          color: 'var(--accent)',
          fontWeight: 500
        }}>
          <span style={{
            width: 7, height: 7, borderRadius: '50%',
            background: 'var(--accent)',
            animation: 'pulse-dot 1.4s ease-in-out infinite',
            display: 'inline-block',
            flexShrink: 0
          }} />
          Live — metrics updating in real time
        </div>
      )}

      {/* ── Summary Cards ────────────────────────────────────────────────── */}
      <div>
        <div className="dashboard-section-title">Summary</div>
        <div className="summary-grid">
          <MetricCard label="Total Requests" value={stats.totalRequests.toLocaleString()} />
          <MetricCard label="Current RPS" value={stats.currentRps.toFixed(1)} accent="blue" />
          <MetricCard label="Avg RPS" value={stats.avgRps.toFixed(1)} accent="blue" />
          <MetricCard
            label="Error Rate"
            value={`${errorRate}%`}
            accent={errorRateNum > 5 ? 'red' : errorRateNum > 1 ? 'yellow' : 'green'}
          />
          <MetricCard label="P99 Latency" value={`${stats.p99} ms`} accent={stats.p99 > 1000 ? 'red' : undefined} />
          <MetricCard label="P95 Latency" value={`${stats.p95} ms`} />
          <MetricCard label="P50 Latency" value={`${stats.p50} ms`} accent="green" />
          <MetricCard label="Success" value={stats.successCount.toLocaleString()} accent="green" />
          <MetricCard label="Errors" value={stats.errorCount.toLocaleString()} accent={stats.errorCount > 0 ? 'red' : undefined} />
          <MetricCard label="Received" value={`${throughputMB} MB`} />
        </div>
      </div>

      {/* ── RPS Timeline ─────────────────────────────────────────────────── */}
      <div className="chart-card">
        <div className="chart-header">
          <div>
            <div className="chart-title">Throughput</div>
            <div className="chart-subtitle">Requests per second over time</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11, color: 'var(--on-surface-muted)' }}>
            <LegendDot color={G.blue} label="Current" />
            <LegendDot color={G.yellow} label="Average" dashed />
          </div>
        </div>
        <div className="chart-container">
          <Line data={rpsChartData} options={commonLineOptions as any} />
        </div>
      </div>

      {/* ── Latency Timeline ─────────────────────────────────────────────── */}
      <div className="chart-card">
        <div className="chart-header">
          <div>
            <div className="chart-title">Latency Percentiles</div>
            <div className="chart-subtitle">Milliseconds over time</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11, color: 'var(--on-surface-muted)' }}>
            <LegendDot color={G.red} label="P99" />
            <LegendDot color={G.yellow} label="P95" />
            <LegendDot color={G.green} label="P50" />
          </div>
        </div>
        <div className="chart-container">
          <Line data={latencyChartData} options={commonLineOptions as any} />
        </div>
      </div>

      {/* ── Status Code Distribution ──────────────────────────────────────── */}
      {statusEntries.length > 0 && (
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
          <div className="chart-card chart-card--half" style={{ flex: '1 1 280px' }}>
            <div className="chart-header">
              <div>
                <div className="chart-title">Status Codes</div>
                <div className="chart-subtitle">Response distribution</div>
              </div>
            </div>
            <div className="chart-container chart-container--doughnut">
              <Doughnut
                data={statusChartData}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  animation: { duration: 200 },
                  cutout: '60%',
                  plugins: {
                    legend: {
                      position: 'bottom',
                      labels: {
                        color: chartTextColor,
                        boxWidth: 12,
                        font: { size: 11 },
                        padding: 10
                      }
                    },
                    tooltip: {
                      backgroundColor: 'rgba(32,33,36,0.92)',
                      titleColor: '#fff',
                      bodyColor: 'rgba(255,255,255,0.8)',
                      padding: 10,
                      cornerRadius: 8
                    }
                  }
                }}
              />
            </div>
          </div>

          {/* Status code breakdown table */}
          <div className="chart-card" style={{ flex: '1 1 200px' }}>
            <div className="chart-header">
              <div className="chart-title">Breakdown</div>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ color: 'var(--on-surface-muted)' }}>
                  <th style={{ textAlign: 'left', padding: '4px 0', fontWeight: 500 }}>Code</th>
                  <th style={{ textAlign: 'right', padding: '4px 0', fontWeight: 500 }}>Count</th>
                  <th style={{ textAlign: 'right', padding: '4px 0', fontWeight: 500 }}>%</th>
                </tr>
              </thead>
              <tbody>
                {statusEntries.map(([code, count]) => (
                  <tr key={code} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ padding: '6px 0', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ width: 10, height: 10, borderRadius: 2, background: statusColor(code), flexShrink: 0 }} />
                      <span style={{ fontWeight: 500 }}>HTTP {code}</span>
                    </td>
                    <td style={{ textAlign: 'right', padding: '6px 0', fontVariantNumeric: 'tabular-nums' }}>
                      {count.toLocaleString()}
                    </td>
                    <td style={{ textAlign: 'right', padding: '6px 0', color: 'var(--on-surface-muted)', fontVariantNumeric: 'tabular-nums' }}>
                      {stats.totalRequests > 0 ? ((count / stats.totalRequests) * 100).toFixed(1) : '0.0'}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Sub-components ─────────────────────────────────────────────────────────────

interface MetricCardProps {
  label: string;
  value: string;
  accent?: 'blue' | 'red' | 'green' | 'yellow';
}

function MetricCard({ label, value, accent }: MetricCardProps): React.ReactElement {
  return (
    <div className={`summary-card${accent ? ` summary-card--${accent}` : ''}`}>
      <span className="summary-card__label">{label}</span>
      <span className="summary-card__value">{value}</span>
    </div>
  );
}

function LegendDot({ color, label, dashed }: { color: string; label: string; dashed?: boolean }) {
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      <span style={{
        display: 'inline-block',
        width: 20,
        height: 2,
        background: dashed ? 'none' : color,
        backgroundImage: dashed ? `repeating-linear-gradient(90deg,${color} 0,${color} 4px,transparent 4px,transparent 8px)` : undefined,
        borderRadius: 1
      }} />
      {label}
    </span>
  );
}
