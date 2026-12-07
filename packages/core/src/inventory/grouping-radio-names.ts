import { GROUP_COPY, groupingRecordLine, type GroupingRecordLineFacts } from './grouping-contract';

/**
 * RADIO NAMES THAT TELL RECORDS APART (redesign Stage 6).
 *
 * The grouping reviews name a record's radio for its record: the Ungroup
 * review's "Keeps SKU X: <name>", and the Group review's "Move it into this
 * group: <name>" and "Leave it out: <name>". Records that share a name (three
 * Wireless Mouse records on three racks) were radios with one name, so a
 * screen reader could not tell them apart.
 *
 * A radio's name now goes on, after the record's name, with the parts of the
 * record's own line (core groupingRecordLine: its SKU, ISBN, size, charter,
 * rack or placement, warehouse and on hand) that are not on every line of the
 * records it is told apart from, in the line's own words. Records whose names
 * and lines still read the same end with "record N of M", where they are
 * listed. The visible words and the outcome (the radio's description) do not
 * change.
 *
 * Here in core so the web and the phone can name radios with one rule and one
 * set of tests. The web's two reviews use it; the phone still names its
 * Ungroup radios with its own copy of the rule (apps/mobile
 * keepsSkuRadioLabels), which compares letter for letter.
 */

/** A record as its radio names it: its id, its name and its line's facts. */
export type RadioRecord = GroupingRecordLineFacts & { id: string; name: string };

/** How a record's line joins its parts (core groupingRecordLine). */
const RECORD_LINE_SEPARATOR = ' · ';

/**
 * A name as a screen reader says it: letter case, runs of spaces and how an
 * accented letter is stored make no difference, so "Wireless Mouse",
 * "Wireless mouse" and "Wireless  Mouse" are one name.
 */
const spokenName = (name: string) =>
  name.normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase();

/**
 * The name of one record's radio: `lead` gives the words it starts with for
 * the record's name (core's choice and the name), then come the parts of the
 * record's line that are not on every one of the peers' lines, and "record N
 * of M" when another peer would still read the same. `peers` are the records
 * the radio is told apart from, the record included, in the order listed.
 *
 * "Read the same" is as a screen reader says the two names (spokenName):
 * compared letter for letter, "Wireless Mouse" and "Wireless mouse" on lines
 * that read the same were two radios that sound alike with no position.
 */
export function recordRadioName(
  lead: (name: string) => string,
  record: RadioRecord,
  peers: readonly RadioRecord[],
  view: 'items' | 'books',
): string {
  const parts = (r: RadioRecord) => groupingRecordLine(r, view).split(RECORD_LINE_SEPARATOR);
  const lines = peers.map(parts);
  const onEvery = new Set((lines[0] ?? []).filter((p) => lines.every((l) => l.includes(p))));
  const named = (r: RadioRecord) =>
    [lead(r.name), ...parts(r).filter((p) => !onEvery.has(p))].join(', ');
  const label = named(record);
  const at = peers.findIndex((p) => p.id === record.id);
  const spoken = spokenName(label);
  const readsTheSame = peers.some((p) => p.id !== record.id && spokenName(named(p)) === spoken);
  return at >= 0 && readsTheSame ? `${label}, record ${at + 1} of ${peers.length}` : label;
}

/**
 * The Ungroup review's "keeps the SKU" radio (Stage 6, UNGROUP-WEB-RADIO-NAMES):
 * core's choice ("Keeps SKU X") and the record's name, told apart from the
 * SKU's other records with a radio: `rows` are the review's records in the
 * order listed, `skuRecords` the SKU's records that each carry a radio (core's
 * group.selected).
 */
export function keepsSkuRadioLabel(
  choice: string,
  record: RadioRecord,
  rows: readonly RadioRecord[],
  skuRecords: readonly { id: string }[],
  view: 'items' | 'books',
): string {
  const withRadio = new Set(skuRecords.map((s) => s.id));
  return recordRadioName(
    (name) => `${choice}: ${name}`,
    record,
    rows.filter((r) => withRadio.has(r.id)),
    view,
  );
}

/**
 * The Group review's two radios for a record already in another group (Stage
 * 6, GROUP-REVIEW-RADIO-NAMES): core's "Move it into this group: <name>" and
 * "Leave it out: <name>", told apart, by the same rule, from the other records
 * with these radios whose names a screen reader says the same way (spokenName),
 * each still in its record's own words. A record whose name no other such
 * record has keeps core's words alone (recheck R2-5). `withChoice` are the
 * review's records whose rows carry the two radios, in the order listed.
 */
export function groupChoiceRadioNames(
  record: RadioRecord,
  withChoice: readonly RadioRecord[],
  view: 'items' | 'books',
): { move: string; leave: string } {
  const spoken = spokenName(record.name);
  const sameName = withChoice.filter((r) => spokenName(r.name) === spoken);
  return {
    move: recordRadioName(GROUP_COPY.moveOneFor, record, sameName, view),
    leave: recordRadioName(GROUP_COPY.leaveOutOneFor, record, sameName, view),
  };
}
