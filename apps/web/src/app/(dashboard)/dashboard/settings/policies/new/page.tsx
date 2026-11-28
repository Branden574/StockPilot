import type { Metadata } from 'next';

import { POLICY_ADMIN_COPY, POLICY_PAGE_COPY, POLICY_STARTERS } from '@stockpilot/core';

import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { sendAwayFromPolicyAdmin } from '@/components/policies/admin-page-gate';
import { PolicyEditor } from '@/components/policies/policy-editor';
import { SettingsPage, SettingsPanel } from '@/components/settings/settings-nav';
import { POLICY_ADMIN_NEW_PATH, POLICY_ADMIN_PATH } from '@/lib/policies/policy-links';
import { withContext } from '@/server/services/context';
import { assertMayManagePolicies, PolicyAdminService } from '@/server/services/policies';

// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css): every rule is scoped to this area's [data-glass-page] root
// and to glass, so Classic never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'New policy — Settings' };

/**
 * A NEW POLICY, for owners and admins (part 8 of the security tools): the
 * editor on a blank page, or on one of core's two examples
 * (?starter=acceptable_use | data_handling), which open with core's note that
 * they are a starting point and not legal advice. Nothing is saved until Save
 * draft is pressed. The same gate as the list page; a support (act-as)
 * session gets no editor.
 */
export default async function NewPolicyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await withContext();
  try {
    assertMayManagePolicies(ctx);
  } catch (e) {
    sendAwayFromPolicyAdmin(e, POLICY_ADMIN_NEW_PATH, '/dashboard/settings');
  }
  const seat = await new PolicyAdminService(ctx).seat();
  const starterKind = (await searchParams).starter;
  const starter = POLICY_STARTERS.find((s) => s.kind === starterKind) ?? null;

  return (
    <SettingsPage width="wide">
      <PageHeader
        title={POLICY_ADMIN_COPY.newPolicy}
        subline={starter ? POLICY_PAGE_COPY.starterBadge : undefined}
        back={<PageHeaderBackLink href={POLICY_ADMIN_PATH}>← {POLICY_PAGE_COPY.backToPolicies}</PageHeaderBackLink>}
      />
      {seat !== 'member' ? (
        <p role="note" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-[13.5px]">
          {seat === 'support' ? POLICY_ADMIN_COPY.actAsReadOnly : POLICY_PAGE_COPY.seatUnknown}
        </p>
      ) : (
        <SettingsPanel title={POLICY_ADMIN_COPY.newPolicy} description={POLICY_ADMIN_COPY.whatItRecords}>
          <PolicyEditor
            policyId={null}
            initial={{
              kind: starter?.kind ?? 'other',
              title: starter?.title ?? '',
              body: starter?.body ?? '',
            }}
            saved={null}
            savedHash={null}
            published={false}
            currentTitle={null}
            currentKind={null}
            counts={{ members: 0, invited: 0, acknowledged: 0 }}
          />
        </SettingsPanel>
      )}
    </SettingsPage>
  );
}
