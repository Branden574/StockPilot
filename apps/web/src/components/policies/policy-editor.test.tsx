import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  POLICY_ADMIN_COPY,
  POLICY_BODY_RAW_MAX,
  POLICY_CHANGE_LABELS,
  POLICY_KIND_LABELS,
  POLICY_PAGE_COPY,
  POLICY_STARTERS,
  POLICY_TEXT_PROBLEM_COPY,
  policyBodyCounter,
  policyLineCount,
  policyPublishOutcomeLine,
  policyPublishWho,
  policyRawTooLongCounter,
  policyTextLength,
  policyTitleCounter,
} from '@stockpilot/core';

import { POLICY_ADMIN_PATH, policyAdminPath } from '@/lib/policies/policy-links';

const h = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  ensure: vi.fn(),
  save: vi.fn(),
  publish: vi.fn(),
  discard: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: h.push, refresh: h.refresh }) }));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: h.ensure, modal: null }),
}));
vi.mock('@/server/actions/policies', () => ({
  savePolicyDraftAction: (...a: unknown[]) => h.save(...a),
  publishPolicyAction: (...a: unknown[]) => h.publish(...a),
  discardPolicyDraftAction: (...a: unknown[]) => h.discard(...a),
}));

import { PolicyEditor } from './policy-editor';

const ID = '3f2b8c1e-5d4a-4e7b-9a6c-1d2e3f4a5b6c';
const AAL2 = { ok: false, error: { code: 'forbidden', message: 'step up', details: { reason: 'aal2_required' } } };
const COUNTS = { members: 12, invited: 2, acknowledged: 9 };
const FIELDS = { kind: 'acceptable_use' as const, title: 'Laptop rules', body: '# Laptops\n\nKeep them locked.' };

type Props = React.ComponentProps<typeof PolicyEditor>;

function setup(over: Partial<Props> = {}) {
  const props: Props = {
    policyId: ID,
    initial: FIELDS,
    saved: FIELDS,
    savedHash: 'hash-1',
    published: false,
    currentTitle: null,
    currentKind: null,
    counts: COUNTS,
    ...over,
  };
  return render(<PolicyEditor {...props} />);
}

const title = () => screen.getByLabelText('Title') as HTMLInputElement;
const body = () => screen.getByLabelText('Policy text') as HTMLTextAreaElement;
const typeTitle = (v: string) => fireEvent.change(title(), { target: { value: v } });
const typeBody = (v: string) => fireEvent.change(body(), { target: { value: v } });
const saveBtn = () => screen.getByRole('button', { name: POLICY_ADMIN_COPY.saveDraft });

beforeEach(() => {
  vi.clearAllMocks();
  h.ensure.mockResolvedValue(true);
});

describe('the live preview', () => {
  it('draws through the policy renderer: a "# " line is a heading, a "- " line a bullet', () => {
    setup({ policyId: null, initial: { kind: 'other', title: '', body: '' }, saved: null, savedHash: null });
    expect(screen.getByText(POLICY_PAGE_COPY.previewEmpty)).toBeInTheDocument();
    typeBody('# Passwords\n\nUse a manager.\n\n- Long ones\n- Unique ones');
    expect(screen.getByRole('heading', { level: 3, name: 'Passwords' })).toBeInTheDocument();
    expect(screen.getByText('Use a manager.')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Long ones', 'Unique ones']);
    expect(screen.queryByText(POLICY_PAGE_COPY.previewEmpty)).toBeNull();
  });

  it('shows the title in a bdi as it is typed', () => {
    setup({ policyId: null, initial: { kind: 'other', title: '', body: '' }, saved: null, savedHash: null });
    typeTitle('Phones at work');
    const bdi = screen.getByText('Phones at work', { selector: 'bdi' });
    expect(bdi).toBeInTheDocument();
  });

  it('draws a script tag and a markdown link as text only: no script, no anchor', () => {
    setup({ policyId: null, initial: { kind: 'other', title: '', body: '' }, saved: null, savedHash: null });
    typeBody('Do not run <script>alert(1)</script> here.\n\nSee [the site](https://example.test/page).');
    const preview = document.querySelector('[data-policy-text]')!;
    expect(preview.textContent).toContain('<script>alert(1)</script>');
    expect(preview.textContent).toContain('[the site](https://example.test/page)');
    expect(preview.querySelector('script')).toBeNull();
    expect(preview.querySelector('a')).toBeNull();
  });
});

describe('the counters and the live problem words', () => {
  it('the title counter and the body counter follow what is typed', () => {
    setup({ policyId: null, initial: { kind: 'other', title: '', body: '' }, saved: null, savedHash: null });
    typeTitle('Phones');
    typeBody('One\n\nTwo');
    expect(screen.getByText(policyTitleCounter(policyTextLength('Phones')))).toBeInTheDocument();
    expect(screen.getByText(policyBodyCounter(policyTextLength('One\n\nTwo'), policyLineCount('One\n\nTwo')))).toBeInTheDocument();
  });

  // Review 8-web S4: the counter counts what is saved (the normal form), so a
  // body pasted decomposed (Korean jamo: three code points per syllable) is
  // not said to be over the limit while it saves.
  it('a text pasted decomposed is counted as it is saved, not as typed', () => {
    setup({ policyId: null, initial: { kind: 'other', title: '', body: '' }, saved: null, savedHash: null });
    const syllable = '\u1112\u1161\u11ab'; // decomposed; saved as one character
    typeTitle(syllable.repeat(50));
    typeBody(syllable.repeat(12_000));
    expect(screen.getByText(policyTitleCounter(50))).toBeInTheDocument();
    expect(screen.getByText(policyBodyCounter(12_000, 1))).toBeInTheDocument();
    expect(screen.queryByText(policyBodyCounter(36_000, 1))).toBeNull();
    expect(body().getAttribute('aria-invalid')).toBeNull();
  });

  it('a title that is too long gets core\'s words, live, and the field is marked invalid', () => {
    setup({ policyId: null, initial: { kind: 'other', title: '', body: '' }, saved: null, savedHash: null });
    expect(title().getAttribute('aria-invalid')).toBeNull();
    typeTitle('x'.repeat(121));
    expect(screen.getByText(POLICY_TEXT_PROBLEM_COPY.too_long)).toBeInTheDocument();
    expect(title().getAttribute('aria-invalid')).toBe('true');
    typeTitle('x'.repeat(120));
    expect(screen.queryByText(POLICY_TEXT_PROBLEM_COPY.too_long)).toBeNull();
    expect(title().getAttribute('aria-invalid')).toBeNull();
  });

  it('a body with too many lines gets core\'s words', () => {
    setup({ policyId: null, initial: { kind: 'other', title: '', body: '' }, saved: null, savedHash: null });
    typeBody(Array.from({ length: 601 }, (_, i) => `line ${i}`).join('\n'));
    expect(screen.getByText(POLICY_TEXT_PROBLEM_COPY.too_many_lines)).toBeInTheDocument();
    expect(body().getAttribute('aria-invalid')).toBe('true');
  });

  it('nothing typed yet shows no problem words (an empty field is not an error until saved)', () => {
    setup({ policyId: null, initial: { kind: 'other', title: '', body: '' }, saved: null, savedHash: null });
    expect(screen.queryByText(POLICY_TEXT_PROBLEM_COPY.empty)).toBeNull();
  });
});

describe('saving', () => {
  it('Save draft is off when nothing differs from the saved draft, on after a change', () => {
    setup();
    expect(saveBtn()).toBeDisabled();
    typeBody(FIELDS.body + ' More.');
    expect(saveBtn()).toBeEnabled();
    expect(screen.getByText(POLICY_PAGE_COPY.unsavedChanges)).toBeInTheDocument();
  });

  it('a new policy: the first save sends policyId null, then goes to that policy\'s page', async () => {
    h.save.mockResolvedValue({ ok: true, data: { policyId: ID, draftVersionId: 'v', textHash: 'h', updatedAt: null, created: true } });
    setup({ policyId: null, initial: { kind: 'data_handling', title: 'Data', body: 'Text.' }, saved: null, savedHash: null });
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.publish })).toBeNull();
    fireEvent.click(saveBtn());
    await waitFor(() => expect(h.push).toHaveBeenCalledWith(`${policyAdminPath(ID)}?saved=1`));
    expect(h.save).toHaveBeenCalledWith({ policyId: null, kind: 'data_handling', title: 'Data', body: 'Text.' });
  });

  it('the page a first save opens says "Draft saved."', () => {
    setup({ justSaved: true });
    expect(screen.getByRole('status')).toHaveTextContent(POLICY_PAGE_COPY.saved);
  });

  it('a body over the raw limit says which limit, not "of 30,000 characters"', () => {
    setup();
    typeBody('a'.repeat(100_001));
    expect(screen.getByText(policyRawTooLongCounter(100_001, POLICY_BODY_RAW_MAX))).toBeInTheDocument();
    expect(screen.queryByText(/of 30,000 characters/)).toBeNull();
  });

  it('Save draft is off while the text holds a forbidden character, with the same words as the server', () => {
    setup();
    typeBody('Keep it locked.\u202E');
    expect(saveBtn()).toBeDisabled();
    expect(screen.getByText(POLICY_TEXT_PROBLEM_COPY.forbidden_character)).toBeInTheDocument();
    typeBody('Keep it locked.');
    expect(saveBtn()).toBeEnabled();
  });

  it('an existing policy: saves, says so, refreshes, and Publish becomes possible for the new hash', async () => {
    h.save.mockResolvedValue({ ok: true, data: { policyId: ID, draftVersionId: 'v', textHash: 'hash-2', updatedAt: null, created: false } });
    setup();
    typeBody('# Laptops\n\nLock them.');
    expect(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish })).toBeDisabled();
    fireEvent.click(saveBtn());
    expect(await screen.findByText(POLICY_PAGE_COPY.saved)).toBeInTheDocument();
    expect(h.save).toHaveBeenCalledWith({ policyId: ID, kind: 'acceptable_use', title: 'Laptop rules', body: '# Laptops\n\nLock them.' });
    expect(h.refresh).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish })).toBeEnabled();
    expect(screen.queryByText(POLICY_PAGE_COPY.unsavedChanges)).toBeNull();
  });

  it('a refusal about the title is shown at the title, in the server\'s words', async () => {
    h.save.mockResolvedValue({ ok: false, error: { code: 'validation_error', message: 'Title words from the server.', details: { field: 'title' } } });
    setup();
    typeTitle('Another');
    fireEvent.click(saveBtn());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Title words from the server.');
    expect(alert.id).toBe('policy-title-problem');
  });

  it('any other refusal is shown as an alert and nothing is marked saved', async () => {
    h.save.mockResolvedValue({ ok: false, error: { code: 'conflict', message: 'Someone else saved.' } });
    setup();
    typeTitle('Another');
    fireEvent.click(saveBtn());
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else saved.');
    expect(saveBtn()).toBeEnabled();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  // Review 8-web S2: the save may have landed before the answer was lost.
  it('a request that never got an answer says it cannot tell, never that nothing was saved', async () => {
    h.save.mockRejectedValue(new Error('network'));
    setup();
    typeTitle('Another');
    fireEvent.click(saveBtn());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(POLICY_PAGE_COPY.answerLost);
    expect(alert).not.toHaveTextContent(POLICY_PAGE_COPY.nothingSaved);
  });

  it('aal2_required asks for the step-up, then sends the same save again', async () => {
    h.save
      .mockResolvedValueOnce(AAL2)
      .mockResolvedValueOnce({ ok: true, data: { policyId: ID, draftVersionId: 'v', textHash: 'h', updatedAt: null, created: false } });
    setup();
    typeTitle('Another');
    fireEvent.click(saveBtn());
    expect(await screen.findByText(POLICY_PAGE_COPY.saved)).toBeInTheDocument();
    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.save.mock.calls[1]![0]).toEqual(h.save.mock.calls[0]![0]);
  });

  it('a cancelled step-up sends nothing more and shows no error', async () => {
    h.ensure.mockResolvedValue(false);
    h.save.mockResolvedValue(AAL2);
    setup();
    typeTitle('Another');
    fireEvent.click(saveBtn());
    await waitFor(() => expect(h.ensure).toHaveBeenCalled());
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('publishing', () => {
  it('a policy never published: Publish opens a confirm that says who is asked, then publishes the saved hash', async () => {
    h.publish.mockResolvedValue({
      ok: true,
      data: { policyId: ID, versionNumber: 1, change: 'new_version', asked: 12, noticesSent: 11, noticesFailed: 1, noticesPending: 0 },
    });
    setup();
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(policyPublishWho({ change: 'new_version', ...COUNTS }))).toBeInTheDocument();
    expect(h.publish).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    await waitFor(() => expect(h.publish).toHaveBeenCalledWith({ policyId: ID, change: 'new_version', textHash: 'hash-1' }));
    expect(
      await screen.findByText(policyPublishOutcomeLine({ asked: 12, sent: 11, failed: 1, pending: 0 })),
    ).toBeInTheDocument();
    expect(h.refresh).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  // Review 8-web S2: the answer is truthful in every case.
  it('notices still being sent after the answer: says so', async () => {
    h.publish.mockResolvedValue({
      ok: true,
      data: { policyId: ID, versionNumber: 1, change: 'new_version', asked: 300, noticesSent: 64, noticesFailed: 0, noticesPending: 236 },
    });
    setup();
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    expect(await screen.findByText('Published. Notices are still being sent.')).toBeInTheDocument();
  });

  it('a publish whose answer never arrived says it cannot tell, never that nothing was saved', async () => {
    h.publish.mockRejectedValue(new Error('network'));
    setup();
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(POLICY_PAGE_COPY.answerLost);
    expect(alert).not.toHaveTextContent(POLICY_PAGE_COPY.nothingSaved);
  });

  it('Cancel in the confirm publishes nothing', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_PAGE_COPY.confirmCancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.publish).not.toHaveBeenCalled();
  });

  it('with unsaved changes Publish is not offered', () => {
    setup();
    typeBody('changed');
    expect(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish })).toBeDisabled();
  });

  it('with nothing saved yet Publish is not offered', () => {
    setup({ saved: null, savedHash: null });
    expect(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish })).toBeDisabled();
  });

  it('a published policy offers a new version and a correction, each explained in a sentence', () => {
    setup({ published: true, currentTitle: FIELDS.title, currentKind: FIELDS.kind });
    expect(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.new_version.label })).toBeEnabled();
    expect(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.correction.label })).toBeEnabled();
    expect(screen.getByText(`${POLICY_CHANGE_LABELS.new_version.label}: ${POLICY_CHANGE_LABELS.new_version.explain}`)).toBeInTheDocument();
    expect(screen.getByText(`${POLICY_CHANGE_LABELS.correction.label}: ${POLICY_CHANGE_LABELS.correction.explain}`)).toBeInTheDocument();
  });

  it('a new version asks every member again (the confirm says so)', async () => {
    h.publish.mockResolvedValue({
      ok: true,
      data: { policyId: ID, versionNumber: 4, change: 'new_version', asked: 12, noticesSent: 12, noticesFailed: 0, noticesPending: 0 },
    });
    setup({ published: true, currentTitle: FIELDS.title, currentKind: FIELDS.kind });
    fireEvent.click(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.new_version.label }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(policyPublishWho({ change: 'new_version', ...COUNTS }))).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    await waitFor(() => expect(h.publish).toHaveBeenCalledWith({ policyId: ID, change: 'new_version', textHash: 'hash-1' }));
  });

  it('a correction asks nobody again (the confirm says so) and sends change correction', async () => {
    h.publish.mockResolvedValue({
      ok: true,
      data: { policyId: ID, versionNumber: 4, change: 'correction', asked: 0, noticesSent: 0, noticesFailed: 0, noticesPending: 0 },
    });
    setup({ published: true, currentTitle: FIELDS.title, currentKind: FIELDS.kind });
    fireEvent.click(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.correction.label }));
    const dialog = await screen.findByRole('dialog');
    const words = policyPublishWho({ change: 'correction', ...COUNTS });
    expect(within(dialog).getByText(words)).toBeInTheDocument();
    expect(words).not.toBe(policyPublishWho({ change: 'new_version', ...COUNTS }));
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    await waitFor(() => expect(h.publish).toHaveBeenCalledWith({ policyId: ID, change: 'correction', textHash: 'hash-1' }));
    expect(
      await screen.findByText(policyPublishOutcomeLine({ asked: 0, sent: 0, failed: 0, pending: 0 })),
    ).toBeInTheDocument();
  });

  it('a correction is not offered while there are unsaved changes (a new version waits too)', () => {
    setup({ published: true, currentTitle: FIELDS.title, currentKind: FIELDS.kind });
    typeBody('changed again');
    expect(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.correction.label })).toBeDisabled();
    expect(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.new_version.label })).toBeDisabled();
  });

  it('a correction is not offered when the saved title differs from the published one, and the words say why', () => {
    const changed = { ...FIELDS, title: 'Laptop rules, 2027' };
    setup({ published: true, initial: changed, saved: changed, currentTitle: FIELDS.title, currentKind: FIELDS.kind });
    expect(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.correction.label })).toBeDisabled();
    expect(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.new_version.label })).toBeEnabled();
    expect(screen.getByText(POLICY_ADMIN_COPY.correctionChangesTitle)).toBeInTheDocument();
  });

  it('a correction is not offered when the kind differs from the published one, and the words say why', () => {
    const changed = { ...FIELDS, kind: 'data_handling' as const };
    setup({ published: true, initial: changed, saved: changed, currentTitle: FIELDS.title, currentKind: FIELDS.kind });
    expect(screen.getByRole('button', { name: POLICY_CHANGE_LABELS.correction.label })).toBeDisabled();
    expect(screen.getByText(POLICY_ADMIN_COPY.correctionChangesKind)).toBeInTheDocument();
    expect(screen.queryByText(POLICY_ADMIN_COPY.correctionChangesTitle)).toBeNull();
  });

  it('aal2_required asks for the step-up, then sends the same publish again', async () => {
    h.publish
      .mockResolvedValueOnce(AAL2)
      .mockResolvedValueOnce({
        ok: true,
        data: { policyId: ID, versionNumber: 1, change: 'new_version', asked: 3, noticesSent: 3, noticesFailed: 0, noticesPending: 0 },
      });
    setup();
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    expect(
      await screen.findByText(policyPublishOutcomeLine({ asked: 3, sent: 3, failed: 0, pending: 0 })),
    ).toBeInTheDocument();
    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(h.publish).toHaveBeenCalledTimes(2);
  });

  it('a refusal stays in the confirm, in the server words', async () => {
    h.publish.mockResolvedValue({ ok: false, error: { code: 'conflict', message: 'The draft changed.' } });
    setup();
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The draft changed.');
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('a draft that still holds the starter note shows the badge and the warning in the confirm', async () => {
    const starter = POLICY_STARTERS[0]!;
    const f = { kind: starter.kind, title: starter.title, body: starter.body };
    setup({ initial: f, saved: f });
    expect(screen.getByText(POLICY_PAGE_COPY.starterBadge, { selector: 'span, div' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(POLICY_ADMIN_COPY.starterStillThere)).toBeInTheDocument();
  });

  it('without the starter note there is no badge and no warning', async () => {
    setup();
    expect(screen.queryByText(POLICY_PAGE_COPY.starterBadge, { selector: 'span, div' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.publish }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(POLICY_ADMIN_COPY.starterStillThere)).toBeNull();
  });
});

describe('discarding', () => {
  it('a published policy with a saved draft: Discard draft has a confirm, then clears the draft', async () => {
    h.discard.mockResolvedValue({ ok: true, data: { discarded: 'draft' } });
    setup({ published: true, currentTitle: FIELDS.title, currentKind: FIELDS.kind });
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.discardDraft }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(POLICY_PAGE_COPY.discardConfirmBody)).toBeInTheDocument();
    expect(h.discard).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_ADMIN_COPY.discardDraft }));
    await waitFor(() => expect(h.discard).toHaveBeenCalledWith({ policyId: ID }));
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
    expect(h.push).not.toHaveBeenCalled();
  });

  it('a policy never published: it offers to delete it, and goes to the list after', async () => {
    h.discard.mockResolvedValue({ ok: true, data: { discarded: 'policy' } });
    setup();
    fireEvent.click(screen.getByRole('button', { name: POLICY_ADMIN_COPY.deletePolicy }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(POLICY_PAGE_COPY.deleteConfirmBody)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: POLICY_ADMIN_COPY.deletePolicy }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith(POLICY_ADMIN_PATH));
  });

  it('a published policy with no saved draft has nothing to discard', () => {
    setup({ published: true, saved: null, savedHash: null, currentTitle: FIELDS.title, currentKind: FIELDS.kind });
    expect(screen.queryByRole('button', { name: POLICY_ADMIN_COPY.discardDraft })).toBeNull();
  });
});

describe('the kind', () => {
  it('lists every kind by its label and sends the chosen one', async () => {
    h.save.mockResolvedValue({ ok: true, data: { policyId: ID, draftVersionId: 'v', textHash: 'h', updatedAt: null, created: false } });
    setup();
    const select = screen.getByLabelText('Kind') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      POLICY_KIND_LABELS.acceptable_use,
      POLICY_KIND_LABELS.data_handling,
      POLICY_KIND_LABELS.other,
    ]);
    fireEvent.change(select, { target: { value: 'other' } });
    fireEvent.click(saveBtn());
    await waitFor(() => expect(h.save).toHaveBeenCalledWith(expect.objectContaining({ kind: 'other' })));
  });
});
