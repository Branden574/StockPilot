'use client';

import { useRouter } from 'next/navigation';

import type { MaintenanceRequestFormValues } from '@stockpilot/core';
import { MaintenanceRequestForm } from '@/components/maintenance/maintenance-request-form';

interface Props {
  defaults: Partial<MaintenanceRequestFormValues>;
  sites: { id: string; name: string }[];
  categories: string[];
}

/**
 * Page-specific glue, not a reusable component (unlike MaintenanceRequestForm
 * / MaintenancePhotosPanel) — kept colocated with the route it serves rather
 * than in components/maintenance. Exists because a Server Component cannot
 * pass a plain closure as a prop to a Client Component: `onSaved` has to be
 * constructed here, on the client, where `useRouter()` is available.
 *
 * Photos are chosen on the form itself and held in the browser; the form
 * uploads them right after Save succeeds (it has the new id then) and before
 * `onSaved` moves on, so the review screen and its email see them.
 */
export function NewMaintenanceRequestClient({ defaults, sites, categories }: Props) {
  const router = useRouter();

  return (
    <MaintenanceRequestForm
      defaults={defaults}
      sites={sites}
      categories={categories}
      onSaved={(id) => router.push(`/dashboard/maintenance/${id}?review=1`)}
    />
  );
}
