'use client';

import { useId, useMemo } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { format, parseISO } from 'date-fns';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn, formatLocalDate } from '@/lib/utils';

/**
 * Bucket granularity accepted by the `period` search param on every /api/capacity/* route.
 * Anything outside this union falls through getDateRanges() there and yields an empty series.
 */
export type TimePeriod = 'daily' | 'weekly' | 'monthly' | 'quarterly';

/** A single bucket from GET /api/capacity/history — hours are absolute, utilization is a percent. */
export interface CapacityDataPoint {
  label: string;
  startDate: string;
  endDate: string;
  available: number;
  allocated: number;
  actual: number;
  utilization: number;
}

interface CapacityTrendChartProps {
  data: CapacityDataPoint[];
  period?: TimePeriod;
  onPeriodChange?: (period: TimePeriod) => void;
  isLoading?: boolean;
  height?: number;
  emptyMessage?: string;
  className?: string;
}

const PERIOD_OPTIONS: { value: TimePeriod; label: string }[] = [
  { value: 'daily', label: 'Day' },
  { value: 'weekly', label: 'Week' },
  { value: 'monthly', label: 'Month' },
  { value: 'quarterly', label: 'Quarter' },
];

export function formatHours(value: number) {
  return `${Math.round((Number(value) || 0) * 10) / 10}h`;
}

export function formatRange(startDate: string, endDate: string) {
  const start = parseISO(startDate);
  if (startDate === endDate) {
    return format(start, 'EEEE, MMM d yyyy');
  }
  return `${format(start, 'MMM d')} – ${format(parseISO(endDate), 'MMM d, yyyy')}`;
}

// The dashboard colours its ring off these too, so a given number reads the same app-wide.
// Each caller keeps its own literal class names because Tailwind only scans literals.
export const UTILIZATION_HIGH = 90;
export const UTILIZATION_ELEVATED = 75;

/**
 * The bucket covering today, or the last one when the series ends in the past.
 * Bucket dates are YYYY-MM-DD, so a string compare is enough to find it.
 */
export function currentBucket(data: CapacityDataPoint[]): CapacityDataPoint | null {
  if (!data || data.length === 0) return null;
  const today = formatLocalDate(new Date());
  return (
    data.find((point) => point.startDate <= today && today <= point.endDate) ??
    data[data.length - 1]
  );
}

function utilizationColor(utilization: number) {
  if (utilization >= UTILIZATION_HIGH) return 'text-[var(--status-error)]';
  if (utilization >= UTILIZATION_ELEVATED) return 'text-[var(--status-warning)]';
  return 'text-[var(--status-success)]';
}

// Recharts' default tooltip is hard-coded to a light surface, so it is unreadable on this theme
function CapacityTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null;

  const point: CapacityDataPoint = payload[0].payload;

  return (
    <div className="min-w-[11rem] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-[var(--shadow-md)]">
      <p className="text-sm font-semibold">{point.label}</p>
      <p className="mb-2 text-xs text-muted-foreground">
        {formatRange(point.startDate, point.endDate)}
      </p>

      <div className="space-y-1">
        {payload.map((entry: any) => (
          <div key={entry.dataKey} className="flex items-center justify-between gap-6 text-xs">
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-full" style={{ backgroundColor: entry.color }} />
              <span className="text-muted-foreground">{entry.name}</span>
            </span>
            <span className="font-medium tabular-nums">{formatHours(entry.value)}</span>
          </div>
        ))}
      </div>

      <div className="mt-2 flex items-center justify-between gap-6 border-t border-border pt-2 text-xs">
        <span className="text-muted-foreground">Utilization</span>
        <span className={cn('font-semibold tabular-nums', utilizationColor(point.utilization))}>
          {point.utilization}%
        </span>
      </div>
    </div>
  );
}

/**
 * Capacity trend over time — available hours as a filled band, allocated and logged hours on top.
 * @param props - Data points from /api/capacity/*, plus optional period controls and sizing
 * @returns The chart, or a same-height loading/empty placeholder so the layout does not jump
 */
export function CapacityTrendChart({
  data,
  period,
  onPeriodChange,
  isLoading = false,
  height = 280,
  emptyMessage = 'No capacity data for this period',
  className,
}: CapacityTrendChartProps) {
  const rawId = useId();
  // useId() emits colons, which break the url(#...) gradient reference
  const gradientId = `capacity-available-${rawId.replace(/:/g, '')}`;

  // The API returns future buckets as well as past ones, so mark where the forecast starts.
  // YYYY-MM-DD strings sort lexicographically, so no Date parsing is needed to find the bucket.
  const currentLabel = useMemo(() => {
    const today = formatLocalDate(new Date());
    const current = data.find((point) => point.startDate <= today && today <= point.endDate);
    return current?.label ?? null;
  }, [data]);

  return (
    <div className={cn('w-full', className)}>
      {onPeriodChange && (
        <div className="mb-3 flex items-center justify-end gap-1">
          {PERIOD_OPTIONS.map((option) => (
            <Button
              key={option.value}
              type="button"
              size="sm"
              variant={option.value === period ? 'secondary' : 'ghost'}
              aria-pressed={option.value === period}
              onClick={() => onPeriodChange(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      )}

      {isLoading || data.length === 0 ? (
        <div className="flex items-center justify-center" style={{ height }}>
          {isLoading ? (
            <Skeleton className="h-full w-full" />
          ) : (
            <p className="text-sm text-muted-foreground">{emptyMessage}</p>
          )}
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={height}>
          <ComposedChart
            accessibilityLayer
            data={data}
            margin={{ top: 16, right: 12, left: -12, bottom: 0 }}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--chart-2)" stopOpacity={0.3} />
                <stop offset="100%" stopColor="var(--chart-2)" stopOpacity={0} />
              </linearGradient>
            </defs>

            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="label"
              interval="preserveStartEnd"
              minTickGap={16}
              tickLine={false}
              axisLine={{ stroke: 'var(--border)' }}
              tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
            />
            <YAxis
              width={52}
              tickLine={false}
              axisLine={false}
              tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
              tickFormatter={(value: number) => `${value}h`}
            />
            <Tooltip
              content={<CapacityTooltip />}
              cursor={{ stroke: 'var(--border)', strokeWidth: 1 }}
            />
            <Legend
              verticalAlign="top"
              align="right"
              height={28}
              iconType="plainline"
              iconSize={12}
              formatter={(value: string) => (
                <span className="text-xs text-muted-foreground">{value}</span>
              )}
            />

            {currentLabel && (
              <ReferenceLine
                x={currentLabel}
                stroke="var(--primary)"
                strokeDasharray="4 4"
                label={{
                  value: 'Now',
                  position: 'top',
                  fill: 'var(--muted-foreground)',
                  fontSize: 10,
                }}
              />
            )}

            <Area
              type="monotone"
              dataKey="available"
              name="Available"
              stroke="var(--chart-2)"
              strokeWidth={1.5}
              fill={`url(#${gradientId})`}
              activeDot={{ r: 3 }}
            />
            <Line
              type="monotone"
              dataKey="allocated"
              name="Allocated"
              stroke="var(--chart-4)"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
            />
            <Line
              type="monotone"
              dataKey="actual"
              name="Logged"
              stroke="var(--chart-1)"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
