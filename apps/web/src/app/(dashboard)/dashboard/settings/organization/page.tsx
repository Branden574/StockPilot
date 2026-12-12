import Link from 'next/link';
import { redirect } from 'next/navigation';

import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { StatePanel } from '@/components/patterns/state-panel';
import { OrgLogoUploader } from '@/components/settings/org-logo-uploader';
import { OrgNameEditor } from '@/components/settings/org-name-editor';
import { OrgTimezoneEditor } from '@/components/settings/org-timezone-editor';
import { PoTermsEditor } from '@/components/settings/po-terms-editor';
import { SettingsPage, SettingsPanel } from '@/components/settings/settings-nav';
import { SettingsReadFailed } from '@/components/settings/settings-read-failed';
import { TerminologyEditor } from '@/components/settings/terminology-editor';
import { requireOrgContext } from '@/lib/auth/session';
import { reportError } from '@/lib/error-reporter';
import { createClient } from '@/lib/supabase/server';

import {
  canEditOrganizationSetup,
  DEFAULT_TERMINOLOGY,
  resolveTerminology,
} from '@stockpilot/core';

// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css): every rule is scoped to this area's [data-glass-page] root
// and to glass, so Classic never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';

export default async function OrganizationSettingsPage() {
  const ctx = await requireOrgContext();
  if (ctx.role !== 'owner' && ctx.role !== 'admin') {
    redirect('/dashboard/settings');
  }
  if (!canEditOrganizationSetup(ctx)) {
    return (
      <SettingsPage>
        <StatePanel
          kind="forbidden"
          size="page"
          headingLevel={1}
          title="Organization"
          description={
            <>
              You need the “Edit organization details” permission to change the organization’s
              settings. Ask an owner or admin to grant it under Settings → Roles &amp; permissions.
            </>
          }
          action={
            <Link
              href="/dashboard/settings"
              className="text-accent hover:text-foreground text-[13px] transition-colors hover:underline"
            >
              ← Back to settings
            </Link>
          }
        />
      </SettingsPage>
    );
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from('organizations')
    .select('terminology, name, logo_url, po_terms, timezone')
    .eq('id', ctx.organizationId)
    .maybeSingle();

  // A failed read is not "nothing set". The labels editor saves the whole
  // terminology object and the PO terms editor the whole text, so editors
  // seeded from defaults here would write them over the stored values once
  // reads work again. Say the page could not be read and offer Try again.
  if (error) {
    void reportError(new Error('organization settings page read failed'), {
      tag: 'settings.organization.read_failed',
      level: 'warning',
      organizationId: ctx.organizationId,
      extra: { code: error.code || 'unknown' },
    });
    return (
      <SettingsPage>
        <PageHeader
          title="Organization"
          back={
            <PageHeaderBackLink href="/dashboard/settings">← Back to settings</PageHeaderBackLink>
          }
        />
        <SettingsReadFailed />
      </SettingsPage>
    );
  }

  const current = resolveTerminology(
    (data?.terminology as Partial<typeof DEFAULT_TERMINOLOGY>) ?? null,
  );

  return (
    <SettingsPage>
      <PageHeader
        title="Organization"
        subline={
          <>
            Organization name, labels for {current.charter_plural.toLowerCase()} and{' '}
            {current.warehouse_plural.toLowerCase()}.
          </>
        }
        back={
          <PageHeaderBackLink href="/dashboard/settings">← Back to settings</PageHeaderBackLink>
        }
      />

      <SettingsPanel
        title="Logo"
        description="Square or wordmark, max 5 MB. Shown in the sidebar, on printed orders and shared order links."
      >
        <OrgLogoUploader
          organizationId={ctx.organizationId}
          initialUrl={(data?.logo_url as string | null) ?? null}
        />
      </SettingsPanel>

      <SettingsPanel
        title="Name"
        description="The display name of your organization. Shows in the sidebar header and on outbound emails."
      >
        <OrgNameEditor current={(data?.name as string | null) ?? ''} />
      </SettingsPanel>

      <SettingsPanel
        title="Timezone"
        description="Pin every date and time the system renders — pick slips, packing slips, reports, schedule, dashboard — to your warehouse's local time."
      >
        <OrgTimezoneEditor current={(data?.timezone as string | null) ?? null} />
      </SettingsPanel>

      <SettingsPanel
        title="Labels"
        description="Rename the top-level grouping and physical-site terms to match how your organization talks about them. Applies everywhere in the app."
      >
        <TerminologyEditor current={current} defaults={DEFAULT_TERMINOLOGY} />
      </SettingsPanel>

      <SettingsPanel
        title="Purchase order terms"
        description="Free-form text printed at the bottom of every PO PDF you send to suppliers. Leave blank to omit the section entirely."
      >
        <PoTermsEditor current={(data?.po_terms as string | null) ?? null} />
      </SettingsPanel>
    </SettingsPage>
  );
}
