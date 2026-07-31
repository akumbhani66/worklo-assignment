'use client';

import { useState } from 'react';
import { Building2 } from 'lucide-react';
import { CapacityDashboard, CapacitySummary } from '@/components/capacity-dashboard';
import { CapacityTrendChart, type TimePeriod } from '@/components/capacity-trend-chart';
import { RoleGuard, usePermissionCheck } from '@/components/role-guard';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useOrganizationCapacity } from '@/lib/hooks/use-data';
import { Permission } from '@/lib/permissions';

/** Org-wide rollup — renders nothing while the permission is unknown, or without it. */
function OrganizationCapacity() {
  const [period, setPeriod] = useState<TimePeriod>('weekly');
  const { hasPermission: canViewOrg, loading } = usePermissionCheck(Permission.VIEW_ALL_CAPACITY);

  // /api/capacity/organization answers 403 without the override, so gate the request itself
  const { data, error, isLoading } = useOrganizationCapacity(period, canViewOrg === true);

  if (loading || !canViewOrg) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Building2 className="h-5 w-5" />
          Organization
        </CardTitle>
        <CardDescription>Every department combined, week by week</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {error ? (
          <p className="text-sm text-muted-foreground">
            Organization capacity could not be loaded. Try refreshing the page.
          </p>
        ) : (
          <>
            <CapacitySummary data={data} isLoading={isLoading} />
            <CapacityTrendChart
              data={data}
              period={period}
              onPeriodChange={setPeriod}
              isLoading={isLoading}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Standalone weekly capacity page — the viewer's own hours, plus the org rollup when allowed
 * @returns The page, open to any assigned user; the org rollup gates itself
 */
export default function CapacityPage() {
  // No permission requirement: this page shows the viewer their OWN hours, and
  // /api/capacity/history is already self-scoped server-side (it skips the permission branch
  // entirely when userId === the caller). Demanding view_team_capacity here locked people out
  // of their own data - only Project Manager holds it among the seeded roles.
  return (
    <RoleGuard>
      <div className="container mx-auto space-y-6 p-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Capacity</h1>
          <p className="mt-1 text-muted-foreground">
            Weekly allocated versus available hours, and how much of it was actually logged
          </p>
        </div>

        <CapacityDashboard />
        <OrganizationCapacity />
      </div>
    </RoleGuard>
  );
}
