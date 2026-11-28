import { POLICY_ADMIN_COPY, POLICY_ACK_METHOD_LABELS, POLICY_PAGE_COPY, policyPersonLabel } from '@stockpilot/core';

import { csvFilename, csvMetaLine, toCsv } from '@/lib/csv';

/**
 * Policy sign-off: the record of a policy as a CSV file, for an owner or admin
 * to keep as evidence. Names, emails and titles are people's own text, so
 * every cell goes through csv.ts's spreadsheet-formula guard (toCsv, csvCell)
 * and the two lines above the table through csvMetaLine. Times are ISO 8601
 * in UTC, as the database gives them.
 */

/** The fields of one acknowledgement the file needs (server/services/policies.ts PolicyRecordRow). */
export interface PolicyRecordCsvRow {
  acknowledgementId: string;
  versionNumber: number;
  acknowledgementRound: number;
  versionTitle: string;
  textHash: string;
  name: string | null;
  accountDeleted: boolean;
  currentMember: boolean;
  email: string | null;
  memberSince: string | null;
  method: 'web' | 'phone' | null;
  acknowledgedAt: string;
  currentVersionNumber: number | null;
  sinceAcknowledged: 'unchanged' | 'corrected' | 'new_version';
}

export const POLICY_RECORD_CSV_HEADER = [
  'acknowledged_at',
  'person',
  'account_deleted',
  'current_member',
  'email',
  'member_since',
  'version_number',
  'version_title',
  'acknowledgement_round',
  'text_hash',
  'where',
  'since_acknowledged',
  'current_version_number',
  'acknowledgement_id',
];

const SINCE_WORDS: Record<PolicyRecordCsvRow['sinceAcknowledged'], string> = {
  unchanged: 'unchanged: the current version is the one acknowledged',
  corrected: 'corrected: the current text is a later correction of it',
  new_version: 'new_version: a later version asked everyone again',
};

/** The file's text: two lines that say what it is, then the header and one row per acknowledgement. */
export function policyRecordCsv(title: string, rows: readonly PolicyRecordCsvRow[]): string {
  const table = toCsv(
    POLICY_RECORD_CSV_HEADER,
    rows.map((r) => ({
      acknowledged_at: r.acknowledgedAt,
      person: policyPersonLabel({ name: r.name, accountDeleted: r.accountDeleted }),
      account_deleted: r.accountDeleted ? 'yes' : 'no',
      current_member: r.currentMember ? 'yes' : 'no',
      email: r.email ?? '',
      member_since: r.memberSince ?? '',
      version_number: r.versionNumber,
      version_title: r.versionTitle,
      acknowledgement_round: r.acknowledgementRound,
      text_hash: r.textHash,
      where: r.method ? POLICY_ACK_METHOD_LABELS[r.method] : '',
      since_acknowledged: SINCE_WORDS[r.sinceAcknowledged],
      current_version_number: r.currentVersionNumber ?? '',
      acknowledgement_id: r.acknowledgementId,
    })),
  );
  return [
    csvMetaLine('Policy', title),
    // What an acknowledgement records, and what "where" is (review 8-web S1).
    csvMetaLine(`${POLICY_ADMIN_COPY.whatItRecords} ${POLICY_PAGE_COPY.whereExplain}`),
    table,
  ].join('\n');
}

/** "policy-record-acceptable-use-2026-11-27.csv" (letters and digits of the title only). */
export function policyRecordFilename(title: string): string {
  // No normalising (a title is people's text): anything but ASCII letters and digits is a hyphen.
  // A title with no such letter (Korean, say) is named "policy".
  const slug = title
    .slice(0, 120)
    .replace(/[^A-Za-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+/, '')
    .replace(/-+$/, '');
  return csvFilename(`policy-record-${slug || 'policy'}`);
}
