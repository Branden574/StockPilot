import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Typed with an explicit rest-parameter signature (`..._args: unknown[]`)
// rather than a zero-arg lambda: TS would otherwise infer a strict 0-arity
// mock, and both the wrapper's `createAction(...args)` spread below and
// `createAction.mock.calls[0][0]` further down need a real tuple type to
// index into.
const createAction = vi.fn(async (..._args: unknown[]) => ({
  ok: true as const,
  id: 'r1',
  requestNumber: 1,
  createdAt: '2026-08-05T16:15:00Z',
}));
vi.mock('@/server/actions/maintenance-requests', () => ({
  createMaintenanceRequestAction: (...args: unknown[]) => createAction(...args),
}));

// The upload code itself is the panel's and is tested there; here only that
// the form calls it, after the save, for each chosen photo.
const uploadPhoto = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock('@/components/maintenance/maintenance-photos-panel', async (importActual) => ({
  ...(await importActual<typeof import('@/components/maintenance/maintenance-photos-panel')>()),
  uploadMaintenancePhoto: (...args: unknown[]) => uploadPhoto(...args),
}));
const toastError = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a), info: vi.fn() } }));

import { MaintenanceRequestForm } from './maintenance-request-form';

const SITES = [{ id: '44444444-4444-4444-4444-444444444444', name: 'Ashton Learning Center' }];

beforeEach(() => {
  vi.clearAllMocks();
  uploadPhoto.mockImplementation(async () => undefined);
});

// The place and contact fields the web form now requires, so a test that only
// cares about something else still passes the rule.
const PLACE = {
  charterId: '44444444-4444-4444-4444-444444444444',
  category: 'Facilities',
  building: 'Main building',
  roomOrArea: 'Room 204',
  department: 'Math',
  requesterPhone: '555-010-0199',
};

function renderForm(defaults = {}, opts: { bare?: boolean; sites?: typeof SITES } = {}) {
  const onSaved = vi.fn();
  render(
    <MaintenanceRequestForm
      defaults={opts.bare ? defaults : { ...PLACE, ...defaults }}
      sites={opts.sites ?? SITES}
      categories={['Facilities', 'Other']}
      onSaved={onSaved}
    />,
  );
  return { onSaved };
}

async function fillSubjectAndDescription() {
  await userEvent.type(screen.getByLabelText('What is the issue?'), 'Air conditioner is not working in Room 204');
  await userEvent.type(
    screen.getByLabelText('Describe the maintenance issue'),
    'Blowing warm air since yesterday afternoon.',
  );
}

function pngFile(name: string) {
  return new File(['x'], name, { type: 'image/png' });
}

describe('MaintenanceRequestForm', () => {
  it('(1) subject is required with the exact label and placeholder from brief section 7', async () => {
    renderForm();
    expect(screen.getByLabelText('What is the issue?')).toHaveAttribute(
      'placeholder',
      'Example: Air conditioner is not working in Room 204',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    expect(await screen.findByText(/at least 5 characters/i)).toBeInTheDocument();
    expect(createAction).not.toHaveBeenCalled();
  });

  it('(2) description is required with its label and helper text', async () => {
    renderForm();
    expect(screen.getByLabelText('Describe the maintenance issue')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Explain what is happening, when it started, and anything the maintenance team should know before arriving.',
      ),
    ).toBeInTheDocument();
  });

  it('(3) site defaults from the provided default charter', () => {
    renderForm({ charterId: '44444444-4444-4444-4444-444444444444' });
    expect(screen.getByText('Ashton Learning Center')).toBeInTheDocument();
  });

  it('(4) related item prepopulates from launch-point defaults and is shown to the user', () => {
    renderForm({ relatedItemId: '11111111-1111-1111-1111-111111111111' });
    // M3 (fix wave 2): the banner's copy was softened from an unconditional
    // "will be included" promise to a conditional "if it matches" — the
    // server may silently null a foreign-org id (resolveRelatedId). This
    // match only pins that SOME pre-fill indicator renders, not the exact
    // wording.
    expect(screen.getByText(/related stockpilot record was pre-filled/i)).toBeInTheDocument();
  });

  it('(13) there is NO recipient field anywhere — To/CC are not user-editable', () => {
    renderForm();
    expect(screen.queryByLabelText(/to\b/i)).toBeNull();
    expect(screen.queryByDisplayValue('wh-a@sampleorg.test')).toBeNull();
    expect(screen.queryByDisplayValue('jstone@site1.test')).toBeNull();
  });

  it('submits valid values and hands the new id to onSaved', async () => {
    const { onSaved } = renderForm();
    await userEvent.type(screen.getByLabelText('What is the issue?'), 'Air conditioner is not working in Room 204');
    await userEvent.type(
      screen.getByLabelText('Describe the maintenance issue'),
      'Blowing warm air since yesterday afternoon.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('r1'));
    const submitted = createAction.mock.calls[0]![0] as Record<string, unknown>;
    expect(submitted.subject).toBe('Air conditioner is not working in Room 204');
    // No recipient keys can ride along:
    expect('to' in submitted || 'cc' in submitted).toBe(false);
  });

  it('urgent priority shows the safety guidance without claiming emergency coverage', async () => {
    renderForm();
    await userEvent.click(screen.getByLabelText('Priority'));
    await userEvent.click(await screen.findByRole('option', { name: 'Urgent' }));
    expect(
      screen.getByText(
        'For emergencies that put people in danger, follow your site emergency procedures first. StockPilot does not replace them.',
      ),
    ).toBeInTheDocument();
  });

  // --- Additional coverage for the reviewer's binding constraints ---

  it('renders category options exactly from the categories prop, never a hand-typed list', async () => {
    renderForm();
    await userEvent.click(screen.getByLabelText('Category'));
    expect(await screen.findByRole('option', { name: 'Facilities' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Other' })).toBeInTheDocument();
    // The full default twelve must NOT appear — proves the Select maps the
    // `categories` prop rather than importing MAINTENANCE_CATEGORIES itself.
    expect(screen.queryByRole('option', { name: 'Electrical' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Plumbing' })).toBeNull();
  });

  it('rejects a subject under the 5-meaningful-character minimum and never calls the action', async () => {
    renderForm();
    await userEvent.type(screen.getByLabelText('What is the issue?'), 'AC');
    await userEvent.type(
      screen.getByLabelText('Describe the maintenance issue'),
      'A valid description with enough characters.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    expect(await screen.findByText(/at least 5 characters/i)).toBeInTheDocument();
    expect(createAction).not.toHaveBeenCalled();
  });

  it('preserves intentional line breaks in the description through submit', async () => {
    renderForm();
    await userEvent.type(screen.getByLabelText('What is the issue?'), 'Air conditioner is not working in Room 204');
    const description = screen.getByLabelText('Describe the maintenance issue');
    await userEvent.type(description, 'Line one describing the issue.{Enter}Line two with more detail.');
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    await waitFor(() => expect(createAction).toHaveBeenCalled());
    const submitted = createAction.mock.calls[0]![0] as Record<string, unknown>;
    expect(submitted.description).toBe('Line one describing the issue.\nLine two with more detail.');
  });

  it('a rapid double submit (busy guard) creates only ONE request, not two', async () => {
    // The mocked action stays pending until we resolve it manually, so the
    // first submission is still in flight when the second one fires —
    // exactly the window `if (busy) return` and `disabled={busy}` exist to
    // guard.
    let resolveCreate!: (value: {
      ok: true;
      id: string;
      requestNumber: number;
      createdAt: string;
    }) => void;
    createAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );

    const { onSaved } = renderForm();
    await userEvent.type(screen.getByLabelText('What is the issue?'), 'Air conditioner is not working in Room 204');
    await userEvent.type(
      screen.getByLabelText('Describe the maintenance issue'),
      'Blowing warm air since yesterday afternoon.',
    );

    const button = screen.getByRole('button', { name: 'Save request' });
    // Two submits fired back to back, before either has a chance to
    // resolve — the second must be swallowed, not queued as a second call.
    await userEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(createAction).toHaveBeenCalled());
    resolveCreate({ ok: true, id: 'r1', requestNumber: 1, createdAt: '2026-08-05T16:15:00Z' });
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('r1'));

    expect(createAction).toHaveBeenCalledTimes(1);
  });

  it('never renders forbidden status/Zendesk vocabulary (brief section 20)', () => {
    renderForm();
    const text = document.body.textContent ?? '';
    for (const banned of ['sent', 'ticket', 'zendesk', 'notified']) {
      expect(text.toLowerCase()).not.toContain(banned);
    }
  });

  it('a related location from the launch point shows the pre-filled record notice too', () => {
    renderForm({ relatedLocationId: '55555555-5555-4555-8555-555555555555' });
    expect(screen.getByText(/related stockpilot record was pre-filled/i)).toBeInTheDocument();
  });
});

/**
 * F1-5: the escalation reuses this form with its own `submit` (saving through
 * escalateExceptionAction) and only the four fields an escalation saves. What
 * must hold: the plain create action is never called; a refusal is shown in
 * the form, not only in a toast; a `handled` answer (already escalated: the
 * person was sent to the request) never calls onSaved and never re-enables a
 * second save; a failed call says the save is unconfirmed.
 */
describe('MaintenanceRequestForm with a submit of its own (escalation)', () => {
  const ESCALATION_DEFAULTS = {
    subject: 'Inventory issue: Atlas (A1)',
    description: 'Stale in Staging: 12 units in Staging for at least 9 days. Location: Staging. Ref EX-000042.',
    priority: 'normal' as const,
  };

  function renderEscalation(submit: ReturnType<typeof vi.fn>) {
    const onSaved = vi.fn();
    render(
      <MaintenanceRequestForm
        defaults={ESCALATION_DEFAULTS}
        sites={SITES}
        categories={['Facilities', 'Other']}
        onSaved={onSaved}
        submit={submit as never}
        coreFieldsOnly
      />,
    );
    return { onSaved };
  }

  // Mutation caught: coreFieldsOnly ignored (a person could type a room or a
  // phone the escalation then silently drops).
  it('shows only subject, description, category and priority', () => {
    renderEscalation(vi.fn());
    expect(screen.getByLabelText('What is the issue?')).toHaveValue('Inventory issue: Atlas (A1)');
    expect(screen.getByLabelText('Describe the maintenance issue')).toHaveValue(ESCALATION_DEFAULTS.description);
    expect(screen.getByLabelText('Category')).toBeInTheDocument();
    expect(screen.getByLabelText('Priority')).toBeInTheDocument();
    for (const label of [
      'Site',
      'Contact phone',
      'Building',
      'Room or area',
      'Department',
      'Additional access instructions',
    ]) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
  });

  it('saves through the given submit with the parsed values, never the plain create action, and hands the id to onSaved', async () => {
    const submit = vi.fn(async (_values: unknown) => ({ id: 'r-esc' }));
    const { onSaved } = renderEscalation(submit);
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('r-esc'));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]![0]).toMatchObject(ESCALATION_DEFAULTS);
    expect(createAction).not.toHaveBeenCalled();
    // Moving on: the button stays off, so the next page load cannot be raced.
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();
  });

  it('the form rules still apply before the submit is called', async () => {
    const submit = vi.fn();
    renderEscalation(submit);
    await userEvent.clear(screen.getByLabelText('What is the issue?'));
    await userEvent.type(screen.getByLabelText('What is the issue?'), 'AC');
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    expect(await screen.findByText(/at least 5 characters/i)).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
  });

  // Mutation caught: a refusal shown only as a toast (recurring pattern #20).
  it('a refusal is shown in the form, and the person can try again', async () => {
    const submit = vi.fn(async () => ({
      error: { message: 'This exception is being escalated right now. Try again in a minute.' },
    }));
    const { onSaved } = renderEscalation(submit);
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This exception is being escalated right now. Try again in a minute.',
    );
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save request' })).toBeEnabled();
  });

  // Mutation caught: `handled` treated as a saved id (onSaved(undefined)) or
  // as a refusal (the button re-enabled for a second escalation).
  it('a handled answer (the person was sent to the existing request) calls nothing more and keeps the button off', async () => {
    const submit = vi.fn(async () => ({ handled: true as const }));
    const { onSaved } = renderEscalation(submit);
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();
  });

  it('a call that throws says the save is unconfirmed, never that nothing was saved', async () => {
    const submit = vi.fn(async () => {
      throw new Error('network');
    });
    renderEscalation(submit);
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'StockPilot did not answer, so the request may or may not have been saved.',
    );
  });

  it('two clicks in one frame save once', async () => {
    let resolve!: (v: { id: string }) => void;
    const submit = vi.fn(() => new Promise<{ id: string }>((r) => (resolve = r)));
    const { onSaved } = renderEscalation(submit);
    const button = screen.getByRole('button', { name: 'Save request' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(submit).toHaveBeenCalled());
    resolve({ id: 'r-esc' });
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('r-esc'));
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

/**
 * Redesign (P4.F3) fix: a field's error is tied to its field, so a screen
 * reader announces it on focus (it used to be a loose paragraph under the
 * box, and the box never said it was invalid).
 */
describe('field errors are tied to their fields (P4.F3)', () => {
  it('marks the subject and description invalid and points each at its message', async () => {
    renderForm();
    await userEvent.type(screen.getByLabelText('What is the issue?'), 'AC');
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    const subject = screen.getByLabelText('What is the issue?');
    await waitFor(() => expect(subject).toHaveAttribute('aria-invalid', 'true'));
    expect(subject).toHaveAccessibleDescription(expect.stringMatching(/at least 5 characters/i));

    const description = screen.getByLabelText('Describe the maintenance issue');
    expect(description).toHaveAttribute('aria-invalid', 'true');
    expect(description.getAttribute('aria-describedby')?.split(' ')).toEqual([
      'mr-description-help',
      'mr-description-error',
    ]);
    expect(createAction).not.toHaveBeenCalled();
  });

  it('a valid field is not marked invalid, and the description keeps its help text as its description', () => {
    renderForm();
    expect(screen.getByLabelText('What is the issue?')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByLabelText('Describe the maintenance issue')).toHaveAccessibleDescription(
      'Explain what is happening, when it started, and anything the maintenance team should know before arriving.',
    );
  });
});

describe('MaintenanceRequestForm: required place and contact fields', () => {
  it('marks Site, Category, Building, Room or area, Department and Contact phone as required, and the access note as not', () => {
    renderForm({}, { bare: true });
    for (const label of ['Site', 'Category', 'Building', 'Room or area', 'Department', 'Contact phone']) {
      expect(screen.getByLabelText(label)).toHaveAttribute('aria-required', 'true');
    }
    expect(screen.getByLabelText('Additional access instructions')).not.toHaveAttribute('aria-required');
    expect(screen.queryByText(/\(optional\)/i, { selector: 'label' })).toBeNull();
    expect(screen.getByLabelText('Contact phone')).toBeInTheDocument();
  });

  it('says in plain words what is missing and saves nothing', async () => {
    renderForm({}, { bare: true });
    await fillSubjectAndDescription();
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    for (const sentence of [
      'Choose the site.',
      'Choose a category.',
      'Enter the building.',
      'Enter the room or area.',
      'Enter the department.',
      /Enter a phone number where you can be reached/,
    ]) {
      expect(await screen.findByText(sentence)).toBeInTheDocument();
    }
    expect(screen.getByLabelText('Building')).toHaveAttribute('aria-invalid', 'true');
    expect(createAction).not.toHaveBeenCalled();
  });

  it('refuses a phone with fewer than 7 digits', async () => {
    renderForm({ requesterPhone: '555-01' });
    await fillSubjectAndDescription();
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    expect(await screen.findByText(/at least 7 digits/)).toBeInTheDocument();
    expect(createAction).not.toHaveBeenCalled();
  });

  it('an organization with no sites: Site is not marked required and the form still saves', async () => {
    const { onSaved } = renderForm({ charterId: undefined }, { sites: [] });
    expect(screen.getByLabelText('Site')).not.toHaveAttribute('aria-required');
    await fillSubjectAndDescription();
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('r1'));
  });

  it('the escalation form stays as it was: no star on Category, no new required field', async () => {
    const submit = vi.fn(async (_v: unknown) => ({ id: 'r-esc' }));
    const onSaved = vi.fn();
    render(
      <MaintenanceRequestForm
        defaults={{ subject: 'Inventory issue: Atlas', description: 'Stale in Staging for 9 days.' }}
        sites={[]}
        categories={['Facilities']}
        onSaved={onSaved}
        submit={submit as never}
        coreFieldsOnly
      />,
    );
    expect(screen.getByLabelText('Category')).not.toHaveAttribute('aria-required');
    expect(screen.queryByTestId('maintenance-form-photos')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('r-esc'));
  });
});

describe('MaintenanceRequestForm: photos on the New screen', () => {
  async function choose(files: File[]) {
    await userEvent.upload(screen.getByTestId('maintenance-form-photo-input'), files);
  }

  it('offers an optional Photos area using the panel file types, and a request saves with none', async () => {
    const { onSaved } = renderForm();
    expect(screen.getByText(/Photos \(optional\)/)).toBeInTheDocument();
    expect(screen.getByTestId('maintenance-form-photo-input')).toHaveAttribute(
      'accept',
      'image/jpeg,image/png,image/webp,image/heic,image/heif',
    );
    await fillSubjectAndDescription();
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('r1'));
    expect(uploadPhoto).not.toHaveBeenCalled();
  });

  it('holds chosen photos, lets one be removed, and uploads the rest after the save and before moving on', async () => {
    const order: string[] = [];
    createAction.mockImplementation(async () => {
      order.push('save');
      return { ok: true as const, id: 'r9', requestNumber: 9, createdAt: '2026-08-05T16:15:00Z' };
    });
    uploadPhoto.mockImplementation(async () => {
      order.push('upload');
    });
    const { onSaved } = renderForm();
    onSaved.mockImplementation(() => order.push('moved'));
    await choose([pngFile('a.png'), pngFile('b.png'), pngFile('c.png')]);
    expect(screen.getByText('b.png')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove b.png' }));
    expect(screen.queryByText('b.png')).toBeNull();
    expect(uploadPhoto).not.toHaveBeenCalled();
    await fillSubjectAndDescription();
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('r9'));
    expect(order).toEqual(['save', 'upload', 'upload', 'moved']);
    expect(uploadPhoto.mock.calls.map((c) => (c[1] as File).name)).toEqual(['a.png', 'c.png']);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('a photo that fails does not undo the save: the person is told which one, and still moves on', async () => {
    uploadPhoto.mockImplementation(async (...args: unknown[]) => {
      if ((args[1] as File).name === 'bad.png') throw new Error('nope');
    });
    const { onSaved } = renderForm();
    await choose([pngFile('good.png'), pngFile('bad.png')]);
    await fillSubjectAndDescription();
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('r1'));
    expect(uploadPhoto).toHaveBeenCalledTimes(2);
    const message = String(toastError.mock.calls[0]![0]);
    expect(message).toContain('Your request was saved');
    expect(message).toContain('bad.png');
    expect(message).not.toContain('good.png');
    expect(message).toContain('request page');
  });

  it('uploads nothing when the save is refused, and keeps the chosen photos', async () => {
    createAction.mockResolvedValueOnce({ error: { message: 'Choose the site.' } } as never);
    renderForm();
    await choose([pngFile('a.png')]);
    await fillSubjectAndDescription();
    await userEvent.click(screen.getByRole('button', { name: 'Save request' }));
    expect(await screen.findByText('Choose the site.')).toBeInTheDocument();
    expect(uploadPhoto).not.toHaveBeenCalled();
    expect(screen.getByText('a.png')).toBeInTheDocument();
  });

  it('refuses more photos than a request can carry', async () => {
    renderForm();
    await choose(Array.from({ length: 11 }, (_, i) => pngFile(`p${i}.png`)));
    expect(toastError).toHaveBeenCalled();
    expect(screen.queryByText('p0.png')).toBeNull();
  });
});
