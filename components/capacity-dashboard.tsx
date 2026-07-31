'use client';

import { useState } from 'react';
import { CalendarRange, Gauge } from 'lucide-react';
import {
  CapacityTrendChart,
  currentBucket,
  formatHours,
  formatRange,
  UTILIZATION_ELEVATED,
  UTILIZATION_HIGH,
  type CapacityDataPoint,
  type TimePeriod,
} from '@/components/capacity-trend-chart';
import { AnimatedProgressRing } from '@/components/ui/animated-progress-ring';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { useAccountCapacity, useCapacityHistory } from '@/lib/hooks/use-data';
import { useAuth } from '@/lib/hooks/useAuth';
import { cn } from '@/lib/utils';

type Props = {
  accountId?: string;
};

// Tailwind only picks up class names it can see in the source, so the ring keeps its own
// literals; the thresholds themselves come from the chart.
function utilizationRingColor(utilization: number) {
  if (utilization >= UTILIZATION_HIGH) return 'stroke-[var(--status-error)]';
  if (utilization >= UTILIZATION_ELEVATED) return 'stroke-[var(--status-warning)]';
  return 'stroke-[var(--status-success)]';
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-[var(--surface-1)] p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function SummarySkeleton() {
  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
      <Skeleton className="h-[104px] w-[104px] shrink-0 rounded-full" />
      <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-3">
        <Skeleton className="h-[74px]" />
        <Skeleton className="h-[74px]" />
        <Skeleton className="h-[74px]" />
      </div>
    </div>
  );
}

interface CapacitySummaryProps {
  data: CapacityDataPoint[];
  isLoading?: boolean;
  emptyMessage?: string;
}

/**
 * Headline capacity numbers for the current bucket of a trend series
 * @param props - The series from any /api/capacity route, plus loading state
 * @returns Utilization ring, hour breakdown and an allocated-vs-available bar
 */
export function CapacitySummary({
  data,
  isLoading = false,
  emptyMessage = 'No capacity recorded for this period',
}: CapacitySummaryProps) {
  if (isLoading) {
    return <SummarySkeleton />;
  }

  const point = currentBucket(data);
  if (!point) {
    return <p className="text-sm text-muted-foreground">{emptyMessage}</p>;
  }

  const allocationShare =
    point.available > 0 ? Math.round((point.allocated / point.available) * 100) : 0;
  const overAllocated = point.allocated > point.available;

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <CalendarRange className="h-3.5 w-3.5" />
        <span>{formatRange(point.startDate, point.endDate)}</span>
      </div>

      <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
        <AnimatedProgressRing
          value={point.utilization}
          size={104}
          strokeWidth={9}
          label="utilization"
          progressColor={utilizationRingColor(point.utilization)}
          className="shrink-0 self-start sm:self-auto"
        />

        <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-3">
          <Stat label="Available" value={formatHours(point.available)} />
          <Stat label="Allocated" value={formatHours(point.allocated)} />
          <Stat
            label="Logged"
            value={formatHours(point.actual)}
            hint={`${point.utilization}% of available`}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <Progress
          value={Math.min(allocationShare, 100)}
          className={cn('h-2', overAllocated && '[&>div]:bg-[var(--status-error)]')}
        />
        <p className="text-xs text-muted-foreground">
          {overAllocated
            ? `Over-allocated by ${formatHours(point.allocated - point.available)}`
            : `${allocationShare}% allocated · ${formatHours(point.available - point.allocated)} still free`}
        </p>
      </div>
    </div>
  );
}

/**
 * Capacity card for an account, or for the signed-in user when no account is given
 * @param props - Optional account/project the surrounding page is scoped to
 * @returns A card with the current period's hours and a trend chart
 */
export function CapacityDashboard({ accountId }: Props) {
  const { user, loading: authLoading } = useAuth();
  const [period, setPeriod] = useState<TimePeriod>('weekly');

  // Both hooks stay mounted so the hook order is stable; the one without an id gets a
  // null SWR key and never fires a request.
  const account = useAccountCapacity(accountId, period);
  const personal = useCapacityHistory(accountId ? undefined : user?.id, period);
  const { data, error, isLoading } = accountId ? account : personal;

  const waiting = isLoading || (!accountId && authLoading);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Gauge className="h-5 w-5" />
          Capacity
        </CardTitle>
        <CardDescription>
          {accountId
            ? 'Allocated and logged hours across everyone working on this account'
            : 'Your allocated and logged hours for the selected period'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {error ? (
          <p className="text-sm text-muted-foreground">
            Capacity data could not be loaded. Try refreshing the page.
          </p>
        ) : (
          <>
            <CapacitySummary data={data} isLoading={waiting} />
            <CapacityTrendChart
              data={data}
              period={period}
              onPeriodChange={setPeriod}
              isLoading={waiting}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}
