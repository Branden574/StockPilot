import * as React from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { Button } from '@/components/ui/button';
import { Body } from '@/components/ui/text';
import { useSyncStatus } from '@/lib/cycle-count-sync';
import {
  CYCLE_COUNT_NOTE_MAX,
  NOTE_OFFLINE_COPY,
  checkNoteDraft,
  lineNoteLines,
  noteCounterText,
  noteErrorMessage,
  noteParagraphs,
} from '@/lib/cycle-count-notes';
import { addCycleCountNote } from '@/lib/cycle-counts-api';
import { FONT, RADIUS, space } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

/**
 * A finished (completed or canceled) count's notes on the phone, and "Add a
 * note" for a member who may (decided by the screen: cycle-count-notes.ts
 * canAddCountNote; the server enforces the real rule).
 *
 * Text only: each stamped note is its own paragraph, drawn as plain text.
 * Nothing here has a fixed height or one-line limit: at the largest text size
 * every sentence wraps and the card grows, and the body text is not capped
 * (Dynamic Type policy). Adding is a direct online call; the new note shows
 * at once from the whole notes the server answers, with no reload.
 */
export function FinishedCountNotes({
  countId,
  notes,
  canAdd,
}: {
  countId: string;
  notes: string | null;
  canAdd: boolean;
}) {
  const { c } = useTheme();
  const sync = useSyncStatus();
  // The whole notes the last add answered, kept only while the screen's own
  // value is the one it was added to (a reload that brings newer notes wins).
  const [added, setAdded] = React.useState<{ base: string | null; notes: string } | null>(null);
  const shown = added && added.base === notes ? added.notes : notes;
  const [draft, setDraft] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const paragraphs = noteParagraphs(shown);
  if (paragraphs.length === 0 && !canAdd) return null;

  async function add() {
    if (busy) return;
    const checked = checkNoteDraft(draft);
    if (!checked.ok) {
      setError(checked.message);
      return;
    }
    // The phone knows it has no connection: say so, send nothing, keep the text.
    if (sync.status === 'offline') {
      setError(NOTE_OFFLINE_COPY);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await addCycleCountNote(countId, checked.text);
      setAdded({ base: notes, notes: r.notes });
      setDraft('');
    } catch (e) {
      setError(noteErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View
      accessibilityLabel="Count notes"
      style={[styles.card, { backgroundColor: c.card, borderColor: c.hair }]}
    >
      <Body size={14} style={styles.heading} accessibilityRole="header">
        Notes
      </Body>
      {paragraphs.map((p, i) => (
        <Body key={i} size={13.5} color={c.ink2} style={styles.paragraph} selectable>
          {p}
        </Body>
      ))}
      {paragraphs.length === 0 ? (
        <Body size={13.5} muted style={styles.paragraph}>
          No notes yet.
        </Body>
      ) : null}
      {canAdd ? (
        <View style={styles.form}>
          <Body size={13.5} style={styles.heading}>
            Add a note
          </Body>
          <TextInput
            value={draft}
            onChangeText={(v) => {
              setDraft(v);
              if (error) setError(null);
            }}
            multiline
            maxLength={CYCLE_COUNT_NOTE_MAX}
            editable={!busy}
            accessibilityLabel="Add a note"
            placeholder="What should the next person know?"
            placeholderTextColor={c.ink3}
            style={[styles.input, { color: c.ink, backgroundColor: c.sunk, borderColor: c.hair2 }]}
          />
          <Body size={12.5} muted>
            {noteCounterText(draft.length)}. A note is added after the ones above and cannot be
            edited or removed afterwards.
          </Body>
          {error ? (
            <Body size={13.5} color={c.critText} accessibilityRole="alert">
              {error}
            </Body>
          ) : null}
          <Button
            variant="primary"
            wrap
            block
            disabled={busy || draft.trim().length === 0}
            onPress={() => void add()}
          >
            {busy ? 'Adding the note...' : 'Add note'}
          </Button>
        </View>
      ) : null}
    </View>
  );
}

/** What the counter wrote on one line of a finished count: its reason and its
 *  note, as plain wrapping text. Nothing when the line has neither. */
export function FinishedLineNote({
  reason,
  notes,
}: {
  reason: string | null;
  notes: string | null;
}) {
  const { c } = useTheme();
  const lines = lineNoteLines({ reason, notes });
  if (lines.length === 0) return null;
  return (
    <View style={styles.lineNote}>
      {lines.map((t) => (
        <Body key={t} size={12.5} color={c.ink2} selectable>
          {t}
        </Body>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: RADIUS.card,
    padding: space.md,
    marginBottom: space.md,
    gap: space.sm,
  },
  heading: { fontFamily: FONT.displaySemi, fontWeight: '600' },
  paragraph: { flexShrink: 1 },
  form: { gap: space.sm, marginTop: space.sm },
  // minHeight, never height: the box grows with the text and the text size.
  input: {
    minHeight: 96,
    borderWidth: 1,
    borderRadius: RADIUS.card,
    padding: 12,
    fontFamily: FONT.displayRegular,
    fontSize: 15,
    textAlignVertical: 'top',
  },
  lineNote: { marginTop: 4, gap: 2 },
});
