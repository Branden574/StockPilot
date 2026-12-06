import { DetailSection, DetailSectionMeta } from '@/components/patterns/detail-section';
import {
  readUploadScanCard,
  UPLOAD_SCAN_CARD_DAYS,
  UPLOAD_SCAN_LIBRARY_WARN_DAYS,
  type UploadScanCardView,
  type UploadScanCountVerdict,
  type UploadScanSummary,
} from '@/server/services/platform/upload-scans';
import type { UploadScannerProblem, UploadScannerRefusal } from '@/server/security/upload-scan-client';

/**
 * THE KNOWN-MALWARE SCAN on the console's Security page (part 6, stage 6e-2,
 * record only), its own card, rendered inside the held files' section
 * (platform-held-uploads-section.tsx) in a <Suspense> of its own, so the
 * page itself and its Liquid Glass pins are unchanged and nothing above it
 * waits for it. Rendered only by the gated page /platform/security, after
 * requirePlatformAdmin() has answered.
 *
 * It says, in this order: that the scan only records; the scanner's state
 * (not configured, set but unusable, or on); the last seven days by verdict,
 * with the reasons a file was unscannable or not scanned, the daily ceilings
 * called out (how many organizations reached their own), and the days the
 * record itself reached its daily bound; and the newest engine and virus
 * library date, with a plain warning when the library is older than three
 * days. Before migration 0488 is applied it says the record is not available
 * yet. Never a file, a name, a path, a link or an organization: the summary
 * holds none.
 */
export async function PlatformUploadScanCard() {
  const view = await readUploadScanCard();
  return <UploadScanCardBody view={view} now={Date.now()} />;
}

export const UPLOAD_SCAN_CARD_WORDS = {
  title: 'Known-malware scan',
  recordOnly:
    'Record only: files that passed the app’s own checks are sent to the scanner after they are saved. Nothing is blocked or held on its answer, and organizations are not told.',
  off: 'Not configured. No file is sent to the scanner until its address and secret are set in the app’s settings.',
  unreadable: 'The scan record could not be read just now. Refresh to try again.',
  notAvailableYet:
    'The scan record is not available yet: its database change has not been applied, so no scan can be recorded or shown.',
  recordCap: 'The record reached its own daily limit',
  none: `No files were sent to the scanner in the last ${UPLOAD_SCAN_CARD_DAYS} days.`,
  noLibrary: 'No answer has named a virus library date yet.',
} as const;

const PROBLEM_WORDS: Readonly<Record<UploadScannerProblem, string>> = {
  address_missing: 'the secret is set but the address is not',
  secret_missing: 'the address is set but the secret is not',
  address_unusable: 'the address is not a plain https address',
  address_not_https: 'the address is not https',
  secret_too_weak: 'the secret is too short or too plain',
};

const REFUSAL_WORDS: Readonly<Record<UploadScannerRefusal, string>> = {
  address_host_not_public:
    'its host is not a public name (an IP address, localhost, a single word, or a name under .internal or .local)',
};

const VERDICT_WORDS: Readonly<Record<UploadScanCountVerdict, string>> = {
  clean: 'Clean',
  found: 'Found',
  unscannable: 'Unscannable',
  not_scanned: 'Not scanned',
};

/** Plain words for the reasons a file was not scanned; any other reason is shown as its code. */
const NOT_SCANNED_WORDS: Readonly<Record<string, string>> = {
  organization_ceiling: 'one organization’s daily ceiling was reached',
  global_ceiling: 'the daily ceiling for everyone was reached',
  ceiling_unavailable: 'the ceilings could not be counted',
  too_large: 'larger than 64 MiB, never sent',
  misconfigured: 'the scanner’s settings could not be used',
  link_failed: 'no link to the file could be made',
  no_answer: 'no answer in time',
  unreachable: 'the scanner could not be reached',
  scanner_refused: 'the scanner refused the request',
  scanner_redirect: 'the scanner’s address redirected',
  scanner_status: 'the scanner answered with an unexpected status',
  bad_answer: 'the scanner’s answer was not readable',
  busy: 'the scanner was busy',
  engine_not_ready: 'the scanner was starting',
  library_stale: 'the scanner’s virus library was too old to scan',
  timeout: 'the scanner ran out of time',
  fetch_failed: 'the scanner could not fetch the file',
  fetch_status: 'storage did not hand the scanner the file',
  url_refused: 'the scanner refused the link',
  engine_error: 'the scanner’s engine failed',
  bad_request: 'the scanner did not accept the request',
  redirect: 'storage redirected the scanner',
  record_invalid: 'the record was not in the expected form',
};

const DAY_MS = 24 * 60 * 60_000;

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

export function UploadScanCardBody({ view, now }: { view: UploadScanCardView; now: number }) {
  const W = UPLOAD_SCAN_CARD_WORDS;
  return (
    <DetailSection
      title={W.title}
      headingLevel={3}
      data-slot="platform-upload-scan"
      aside={<DetailSectionMeta>{`Last ${UPLOAD_SCAN_CARD_DAYS} days`}</DetailSectionMeta>}
    >
      <div className="space-y-3 text-[13px]">
        <p className="text-muted-foreground max-w-3xl text-[12.5px]">{W.recordOnly}</p>
        {view.state === 'off' ? (
          <p data-slot="upload-scan-state">{W.off}</p>
        ) : view.state === 'refused' ? (
          <p data-slot="upload-scan-state" role="status" className="text-warning">
            {`Set, but the address is refused: ${REFUSAL_WORDS[view.refusal]}. Treated as not configured: no file is sent or recorded until it is a public name.`}
          </p>
        ) : (
          <>
            {view.state === 'misconfigured' ? (
              <p data-slot="upload-scan-state" role="status" className="text-warning">
                {`Set, but not usable: ${PROBLEM_WORDS[view.problem]}. Each file is recorded as not scanned until this is fixed.`}
              </p>
            ) : null}
            {view.record.state === 'read' ? (
              <SummaryBlock summary={view.record.summary} now={now} />
            ) : view.record.state === 'not_available_yet' ? (
              <p data-slot="upload-scan-not-available" role="status" className="text-warning">
                {W.notAvailableYet}
              </p>
            ) : (
              <p data-slot="upload-scan-unreadable">{W.unreadable}</p>
            )}
          </>
        )}
      </div>
    </DetailSection>
  );
}

function SummaryBlock({ summary, now }: { summary: UploadScanSummary; now: number }) {
  const W = UPLOAD_SCAN_CARD_WORDS;
  const total = Object.values(summary.verdicts).reduce((n, c) => n + c, 0);
  const globalCeiling = summary.reasons.find((r) => r.verdict === 'not_scanned' && r.reason === 'global_ceiling');
  const orgCeiling = summary.reasons.find((r) => r.verdict === 'not_scanned' && r.reason === 'organization_ceiling');
  return (
    <div className="space-y-3">
      {total === 0 ? (
        <p data-slot="upload-scan-none">{W.none}</p>
      ) : (
        <dl data-slot="upload-scan-verdicts" className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
          {(Object.keys(VERDICT_WORDS) as UploadScanCountVerdict[]).map((v) => (
            <div key={v} className="min-w-0">
              <dt className="text-muted-foreground text-[12px]">{VERDICT_WORDS[v]}</dt>
              <dd className="font-mono tabular-nums">{summary.verdicts[v].toLocaleString('en-US')}</dd>
            </div>
          ))}
        </dl>
      )}
      {globalCeiling ? (
        <p data-slot="upload-scan-global-ceiling" role="status" className="text-warning">
          {`The daily ceiling for everyone was reached: ${plural(globalCeiling.count, 'file was', 'files were')} not scanned.`}
        </p>
      ) : null}
      {orgCeiling ? (
        <p data-slot="upload-scan-organization-ceiling" className="text-warning">
          {summary.organizationsAtCeiling > 0
            ? `${plural(summary.organizationsAtCeiling, 'organization', 'organizations')} reached ${summary.organizationsAtCeiling === 1 ? 'its' : 'their'} own daily ceiling: ${plural(orgCeiling.count, 'file was', 'files were')} not scanned.`
            : `An organization reached its own daily ceiling: ${plural(orgCeiling.count, 'file was', 'files were')} not scanned.`}
        </p>
      ) : null}
      {summary.recordCapDays > 0 ? (
        <p data-slot="upload-scan-record-cap" role="status" className="text-warning">
          {`${W.recordCap} on ${plural(summary.recordCapDays, 'day', 'days')}: some scans were not recorded.`}
        </p>
      ) : null}
      {summary.reasons.length > 0 ? (
        <ul data-slot="upload-scan-reasons" className="text-muted-foreground space-y-0.5 text-[12.5px]">
          {summary.reasons.map((r) => (
            <li key={`${r.verdict}:${r.reason}`}>
              <span className="text-foreground">{VERDICT_WORDS[r.verdict]}</span>
              {', '}
              {r.verdict === 'not_scanned' && NOT_SCANNED_WORDS[r.reason] ? (
                NOT_SCANNED_WORDS[r.reason]
              ) : (
                <span className="font-mono text-[12px]">{r.reason}</span>
              )}
              {`: ${r.count.toLocaleString('en-US')}`}
            </li>
          ))}
        </ul>
      ) : null}
      {summary.newestEngine !== null ? (
        <p data-slot="upload-scan-engine">{`Newest engine: ${summary.newestEngine}.`}</p>
      ) : null}
      <LibraryLine date={summary.newestLibraryDate} now={now} />
    </div>
  );
}

function LibraryLine({ date, now }: { date: string | null; now: number }) {
  if (date === null) {
    return <p data-slot="upload-scan-library">{UPLOAD_SCAN_CARD_WORDS.noLibrary}</p>;
  }
  const at = Date.parse(date);
  const days = Math.max(0, Math.floor((now - at) / DAY_MS));
  const day = new Date(at).toISOString().slice(0, 10);
  const old = now - at > UPLOAD_SCAN_LIBRARY_WARN_DAYS * DAY_MS;
  return (
    <div className="space-y-1">
      <p data-slot="upload-scan-library">
        {`Newest virus library: ${day} (${days === 0 ? 'today' : plural(days, 'day', 'days') + ' old'}).`}
      </p>
      {old ? (
        <p data-slot="upload-scan-library-old" role="status" className="text-warning">
          {`The virus library is more than ${UPLOAD_SCAN_LIBRARY_WARN_DAYS} days old: the scanner’s daily rebuild may be failing, and new malware may not be known to it.`}
        </p>
      ) : null}
    </div>
  );
}
