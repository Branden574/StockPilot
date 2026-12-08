'use client';

import { CheckCircle2 } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import { liquidGlassRollout } from '@/components/theme/appearance-flag';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { isControlFlow } from '@/lib/control-flow';
import { isActionOutOfDate, requestUnconfirmedMessage } from '@/lib/request-failure';
import { createSupportTicketAction } from '@/server/actions/support-tickets';

/**
 * What the form says when Send ticket got no answer (B40; the owner's
 * sentence for this one place, 2026-12-07). The ticket may have been sent, a
 * second send makes a second ticket, and a visitor has nowhere to look.
 */
export const SUPPORT_TICKET_UNCONFIRMED_COPY =
  "We couldn't confirm that your ticket was sent. If you don't hear from us in 2 business days, send it again.";

const CATEGORIES: Array<{ value: string; label: string }> = [
  { value: 'bug', label: "Something's broken" },
  { value: 'account', label: 'Account / sign-in' },
  { value: 'billing', label: 'Billing' },
  { value: 'feature', label: 'Feature request' },
  { value: 'other', label: 'Other' },
];
const PRIORITIES: Array<{ value: string; label: string }> = [
  { value: 'low', label: 'Low' },
  { value: 'normal', label: 'Normal' },
  { value: 'high', label: 'High' },
  { value: 'urgent', label: 'Urgent — blocking my team' },
];

// A native select drawn like the shared Input (P5.1): the stronger hairline,
// 40 px on desktop, and 44 px with 16 px text below sm.
const selectClass =
  'bg-card focus-visible:ring-ring focus-visible:ring-offset-background h-10 w-full rounded-md border border-line-strong px-2.5 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 max-sm:h-11 max-sm:text-base';

/**
 * The draft across a Design switch (Liquid Glass, plans/REVISION-DEFAULT.md
 * R8). /support is served by two route trees, the classic page and its glass
 * twin, so choosing the other Design there unmounts this form and mounts the
 * other one. What was typed waits in sessionStorage for that one remount:
 * written when the form unmounts while the address is still the one it
 * mounted on (never after leaving the page, never after the ticket was sent,
 * never the honeypot), read and removed by the next form on the same address
 * within two minutes. Under the `off` rollout there is no twin and nothing is
 * stored. The first render is unchanged: the server has no draft, and one is
 * applied only after mount.
 */
export const SUPPORT_DRAFT_KEY = 'stockpilot:support-draft:v1';
export const SUPPORT_DRAFT_MAX_AGE_MS = 2 * 60 * 1000;

interface SupportDraft {
  name: string;
  email: string;
  category: string;
  priority: string;
  subject: string;
  message: string;
}

const EMPTY_DRAFT: SupportDraft = {
  name: '',
  email: '',
  category: 'bug',
  priority: 'normal',
  subject: '',
  message: '',
};

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.slice(0, max) : '';
const oneOf = (value: unknown, options: Array<{ value: string }>, fallback: string) =>
  options.some((o) => o.value === value) ? (value as string) : fallback;

/** The draft left for this address, once: removed as it is read. */
function takeSupportDraft(path: string, now: number): SupportDraft | null {
  try {
    const raw = window.sessionStorage.getItem(SUPPORT_DRAFT_KEY);
    if (raw === null) return null;
    window.sessionStorage.removeItem(SUPPORT_DRAFT_KEY);
    const stored: unknown = JSON.parse(raw);
    if (typeof stored !== 'object' || stored === null) return null;
    const d = stored as Record<string, unknown>;
    if (d.path !== path || typeof d.savedAt !== 'number') return null;
    if (now - d.savedAt > SUPPORT_DRAFT_MAX_AGE_MS || d.savedAt > now) return null;
    return {
      name: text(d.name, 120),
      email: text(d.email, 254),
      category: oneOf(d.category, CATEGORIES, EMPTY_DRAFT.category),
      priority: oneOf(d.priority, PRIORITIES, EMPTY_DRAFT.priority),
      subject: text(d.subject, 200),
      message: text(d.message, 8000),
    };
  } catch {
    return null;
  }
}

function leaveSupportDraft(path: string, draft: SupportDraft) {
  const typed = (Object.keys(EMPTY_DRAFT) as Array<keyof SupportDraft>).some(
    (key) => draft[key] !== EMPTY_DRAFT[key],
  );
  if (!typed) return;
  try {
    window.sessionStorage.setItem(
      SUPPORT_DRAFT_KEY,
      JSON.stringify({ path, savedAt: Date.now(), ...draft }),
    );
  } catch {
    /* storage full or blocked: the switch simply starts an empty form */
  }
}

export function SupportForm() {
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const [name, setName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [category, setCategory] = React.useState('bug');
  const [priority, setPriority] = React.useState('normal');
  const [subject, setSubject] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [company, setCompany] = React.useState(''); // honeypot

  // The draft across a Design switch (see SUPPORT_DRAFT_KEY).
  const keepsDraft = liquidGlassRollout() !== 'off';
  const latest = React.useRef({ done, draft: EMPTY_DRAFT });
  React.useEffect(() => {
    latest.current = { done, draft: { name, email, category, priority, subject, message } };
  });
  React.useEffect(() => {
    if (!keepsDraft) return;
    const path = window.location.pathname;
    const draft = takeSupportDraft(path, Date.now());
    if (draft) {
      /* eslint-disable react-hooks/set-state-in-effect -- applied once after mount: the server render has no draft */
      setName(draft.name);
      setEmail(draft.email);
      setCategory(draft.category);
      setPriority(draft.priority);
      setSubject(draft.subject);
      setMessage(draft.message);
      /* eslint-enable react-hooks/set-state-in-effect */
    }
    return () => {
      // Still on the same address: the page is being swapped (a Design
      // switch or a refresh), not left.
      if (latest.current.done || window.location.pathname !== path) return;
      leaveSupportDraft(path, latest.current.draft);
    };
  }, [keepsDraft]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    let res: Awaited<ReturnType<typeof createSupportTicketAction>>;
    try {
      res = await createSupportTicketAction({
        name: name.trim() || undefined,
        email: email.trim(),
        category: category as never,
        priority: priority as never,
        subject: subject.trim(),
        message: message.trim(),
        pageUrl: typeof document !== 'undefined' ? document.referrer || undefined : undefined,
        company: company || undefined,
      });
    } catch (e) {
      // A redirect is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, and the ticket may have been sent. The form
      // keeps what was typed. A page older than the server sent nothing.
      toast.error(
        isActionOutOfDate(e)
          ? requestUnconfirmedMessage(e, 'your ticket was sent', 'your email')
          : SUPPORT_TICKET_UNCONFIRMED_COPY,
      );
      return;
    } finally {
      setBusy(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    latest.current = { ...latest.current, done: true };
    setDone(true);
  }

  if (done) {
    return (
      <div className="border-border bg-card rounded-lg border px-6 py-8 text-center">
        <span
          aria-hidden
          className="bg-success-wash text-success mx-auto grid size-11 place-items-center rounded-full"
        >
          <CheckCircle2 className="h-5 w-5" strokeWidth={1.75} />
        </span>
        <h2 className="mt-3 font-display text-[20px] font-medium tracking-[-0.02em]">
          Ticket received
        </h2>
        <p className="text-muted-foreground mx-auto mt-1.5 max-w-sm text-[13.5px] leading-relaxed">
          Thanks — we&apos;ve logged your ticket and emailed our team. We&apos;ll reply to the email
          you provided, usually within 1–2 business days.
        </p>
        <Button
          variant="outline"
          className="mt-5"
          onClick={() => {
            setDone(false);
            setSubject('');
            setMessage('');
          }}
        >
          Submit another
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="sup-name">Name</Label>
          <Input
            id="sup-name"
            className="sm:h-10"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            autoComplete="name"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="sup-email">
            Email <span className="text-destructive">*</span>
          </Label>
          <Input
            id="sup-email"
            className="sm:h-10"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            maxLength={254}
            autoComplete="email"
            placeholder="you@company.com"
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="sup-category">What&apos;s this about?</Label>
          <select
            id="sup-category"
            className={selectClass}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            {CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="sup-priority">Priority</Label>
          <select
            id="sup-priority"
            className={selectClass}
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          >
            {PRIORITIES.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="sup-subject">
          Subject <span className="text-destructive">*</span>
        </Label>
        <Input
          id="sup-subject"
          className="sm:h-10"
          required
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          maxLength={200}
          placeholder="Short summary"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="sup-message">
          Details <span className="text-destructive">*</span>
        </Label>
        <Textarea
          id="sup-message"
          required
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          rows={6}
          maxLength={8000}
          placeholder="What happened? What did you expect? If it's broken, what were you doing when it broke?"
        />
      </div>

      {/* Honeypot — visually hidden, off-screen, not announced. Bots fill it. */}
      <div
        aria-hidden
        className="pointer-events-none absolute -left-[9999px] h-0 w-0 overflow-hidden"
      >
        <label htmlFor="sup-company">Company</label>
        <input
          id="sup-company"
          tabIndex={-1}
          autoComplete="off"
          value={company}
          onChange={(e) => setCompany(e.target.value)}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <p className="text-muted-foreground text-xs">We&apos;ll only use your email to reply.</p>
        <Button type="submit" disabled={busy} className="h-10 px-5 max-sm:h-11 max-sm:w-full">
          {busy ? 'Sending…' : 'Send ticket'}
        </Button>
      </div>
    </form>
  );
}
