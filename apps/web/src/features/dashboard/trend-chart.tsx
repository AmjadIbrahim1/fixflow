import { useTranslation } from 'react-i18next';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import type { DashboardTrendPoint } from './dashboard-api';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/primitives';
import { formatDate } from '@/lib/format';

export interface TrendChartProps {
  /** The last 30 days, oldest first, as the API sends them. */
  points: DashboardTrendPoint[];
  /** Resolutions inside each window, for the sentence above the chart. */
  last7: number;
  last30: number;
  language: 'ar' | 'en';
}

/** The tail of the 30-day series, which is what the chart draws. */
export function lastSevenDays(points: DashboardTrendPoint[]): DashboardTrendPoint[] {
  return points.slice(-7);
}

/**
 * Resolutions over the last week (P9-T2).
 *
 * ## Why the tail
 *
 * The API returns 30 zero-filled days in one shape, and seven-day callers read the
 * tail. Drawing all 30 would put a flat, mostly-empty month behind a headline about
 * the last week; the seven-day window is the one the card beside it counts, so the
 * chart and the card have to describe the same period or they will disagree.
 *
 * ## Accessibility
 *
 * An SVG line is not readable. Every chart on this page therefore carries the same
 * data twice in text: one sentence stating the total, and a real `<table>` of the
 * seven days that a screen reader can walk and a reviewer can check against the API.
 * The SVG itself is `aria-hidden` so the numbers are not announced twice.
 *
 * ## RTL
 *
 * Recharts lays the axis out left-to-right. Rather than flipping the SVG (which
 * breaks the tooltip's coordinate maths), the chart is wrapped in `dir="ltr"` — the
 * one place the repo's logical-property rule allows a physical direction, because a
 * time axis reads oldest-to-newest in both languages, and the surrounding copy is
 * still RTL. The dates under the axis are formatted through `Intl`, so they follow
 * the page's language.
 */
export function TrendChart({ points, last7, last30, language }: TrendChartProps) {
  const { t } = useTranslation();
  const week = lastSevenDays(points);

  const data = week.map((point) => ({
    ...point,
    label: formatDate(`${point.date}T00:00:00Z`, language),
  }));

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('dashboard.trend.title')}</CardTitle>
        <p className="text-sm text-[var(--color-ink-muted)]">
          {t('dashboard.trend.summary', { count: last7 })}
        </p>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        <div dir="ltr" className="h-48 w-full">
          <ResponsiveContainer
            width="100%"
            height="100%"
            initialDimension={{ width: 600, height: 192 }}
          >
            <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -24 }}>
              <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: 'var(--color-ink-muted)' }}
                stroke="var(--color-border-strong)"
                tickLine={false}
              />
              <YAxis
                // Whole requests only: a half-resolution gridline is a chart artefact,
                // not a measurement.
                allowDecimals={false}
                tick={{ fontSize: 11, fill: 'var(--color-ink-muted)' }}
                stroke="var(--color-border-strong)"
                tickLine={false}
                width={40}
              />
              <Tooltip
                cursor={{ stroke: 'var(--color-border-strong)' }}
                contentStyle={{
                  background: 'var(--color-surface)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-md)',
                  fontSize: 12,
                  color: 'var(--color-ink)',
                }}
                formatter={(value) => [String(value), t('dashboard.trend.resolved')]}
                labelStyle={{ color: 'var(--color-ink-muted)' }}
              />
              <Line
                type="monotone"
                dataKey="count"
                stroke="var(--color-primary)"
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4 }}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>

        {/*
          The same seven days as text. Visually hidden rather than off-screen: it is
          the chart's accessible equivalent, and a reviewer comparing the chart with
          the API payload can select the numbers without unzipping an SVG.
        */}
        <table data-testid="trend-table" className="sr-only">
          <caption>{t('dashboard.trend.tableCaption', { count: last30 })}</caption>
          <thead>
            <tr>
              <th scope="col">{t('dashboard.trend.day')}</th>
              <th scope="col">{t('dashboard.trend.resolved')}</th>
            </tr>
          </thead>
          <tbody>
            {week.map((point) => (
              <tr key={point.date}>
                <th scope="row">{point.date}</th>
                <td>{point.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}
