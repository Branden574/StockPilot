import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * WHO CAN BE OFFERED AS THE DRIVER OF A DELIVERY: the members that
 * assign_order_delivery accepts (0390), so nobody is offered and then
 * refused. The function takes a member who is accepted, whose act-as seat
 * (impersonation_expires_at) has not run out, and whose account
 * (user_profiles.disabled_at) is not disabled.
 *
 * One source for both rosters: the order page's Assign delivery dialog and
 * the phone's GET /api/v1/orders/[id]/drivers. Of the members that pass, the
 * ones marked as delivery drivers (Team page toggle) are offered; while
 * nobody passing is marked, every one is, so the picker is never empty on
 * day one. The fallback is decided after the filter: a marked member who is
 * disabled or lapsed does not hide everyone else.
 *
 * The read runs on the CALLER's client: organization_members_select lets a
 * member read the organization's membership rows, user_profiles_select_orgmates
 * lets them read an org-mate's profile, and disabled_at is in the columns
 * `authenticated` may select (0311, 0402). The rows come back in the query's
 * order; each caller sorts as it always has.
 */
export interface OrderDriver {
  userId: string;
  fullName: string | null;
  email: string;
}

interface ProfileEmbed {
  id: string;
  full_name: string | null;
  email: string;
  disabled_at?: string | null;
}

export interface OrderDriverMemberRow {
  user_id: string;
  is_delivery_driver: boolean | null;
  impersonation_expires_at?: string | null;
  user: ProfileEmbed | ProfileEmbed[] | null;
}

const MEMBER_COLUMNS =
  'user_id, is_delivery_driver, impersonation_expires_at, user:user_profiles!user_id (id, full_name, email, disabled_at)';

/** The members the assign function would accept, then the marked ones (or all). */
export function offerableOrderDrivers(rows: readonly OrderDriverMemberRow[], now: Date): OrderDriver[] {
  const active = rows.flatMap((m) => {
    const u = Array.isArray(m.user) ? m.user[0] : m.user;
    if (!u || typeof u.email !== 'string') return [];
    if (u.disabled_at != null) return [];
    if (m.impersonation_expires_at != null && Date.parse(m.impersonation_expires_at) <= now.getTime()) return [];
    return [
      {
        driver: { userId: u.id, fullName: u.full_name ?? null, email: u.email },
        isDriver: Boolean(m.is_delivery_driver),
      },
    ];
  });
  const marked = active.filter((m) => m.isDriver);
  return (marked.length > 0 ? marked : active).map((m) => m.driver);
}

export async function fetchOrderDrivers(
  supabase: Pick<SupabaseClient, 'from'>,
  organizationId: string,
  now: Date = new Date(),
): Promise<{ drivers: OrderDriver[]; failed: boolean }> {
  const { data, error } = await supabase
    .from('organization_members')
    .select(MEMBER_COLUMNS)
    .eq('organization_id', organizationId)
    .not('accepted_at', 'is', null);
  if (error) return { drivers: [], failed: true };
  return { drivers: offerableOrderDrivers((data ?? []) as unknown as OrderDriverMemberRow[], now), failed: false };
}
