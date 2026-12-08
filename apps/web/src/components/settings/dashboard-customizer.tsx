'use client';

import { ArrowDown, ArrowUp, Eye, EyeOff } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { SERVER_UNREACHABLE_COPY } from '@/lib/request-failure-copy';
import { cn } from '@/lib/utils';
import { setDashboardLayoutAction } from '@/server/actions/dashboard-settings';

import { type DashboardLayout } from '@stockpilot/core';

// ---------------------------------------------------------------------------
// Types passed from the server page.
// ---------------------------------------------------------------------------

interface WidgetDef {
  id: string;
  title: string;
}

interface DashboardCustomizerProps {
  /** The full widget catalog (DASHBOARD_WIDGETS), in canonical order. */
  widgets: WidgetDef[];
  /** Currently-saved layout (v1) or null. */
  initialLayout: DashboardLayout | null;
}

// ---------------------------------------------------------------------------
// Local editor state. An ordered list of widgets (matching what
// `resolveDashboardWidgets` honors): order = array order, visibility = !hidden.
// We serialize back to a DashboardLayout payload on save.
// ---------------------------------------------------------------------------

interface EditableWidget {
  id: string;
  title: string;
  hidden: boolean;
}

/**
 * Build the editor's ordered widget list from the catalog + saved layout. The
 * ordering rule mirrors `resolveDashboardWidgets`:
 *   - widgets listed in the saved layout come first, in saved order, carrying
 *     their saved `hidden` flag (unknown ids in the layout are dropped — they
 *     aren't in the catalog);
 *   - any catalog widget missing from the layout is appended at the end,
 *     visible (so a newly-shipped widget always shows up).
 * A null/garbage layout => catalog order, all visible.
 */
function buildInitialState(widgets: WidgetDef[], layout: DashboardLayout | null): EditableWidget[] {
  const byId = new Map(widgets.map((w) => [w.id, w]));
  const out: EditableWidget[] = [];
  const placed = new Set<string>();

  const layoutWidgets =
    layout && layout.v === 1 && Array.isArray(layout.widgets) ? layout.widgets : [];

  for (const w of layoutWidgets) {
    if (!w || typeof w.id !== 'string') continue;
    const def = byId.get(w.id);
    if (!def) continue; // drop unknown / retired ids
    if (placed.has(def.id)) continue; // dedupe
    placed.add(def.id);
    out.push({ id: def.id, title: def.title, hidden: w.hidden === true });
  }

  // Append catalog widgets missing from the saved layout, visible, in order.
  for (const def of widgets) {
    if (placed.has(def.id)) continue;
    out.push({ id: def.id, title: def.title, hidden: false });
  }

  return out;
}

export function DashboardCustomizer({ widgets, initialLayout }: DashboardCustomizerProps) {
  const [items, setItems] = React.useState<EditableWidget[]>(() =>
    buildInitialState(widgets, initialLayout),
  );
  const [saving, startTransition] = React.useTransition();
  // Reset to default asks first (B54); a refusal shows inside the question.
  const [resetOpen, setResetOpen] = React.useState(false);
  const [resetError, setResetError] = React.useState<string | null>(null);

  function toggleHidden(id: string) {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, hidden: !it.hidden } : it)));
  }

  function move(index: number, dir: -1 | 1) {
    setItems((prev) => {
      const arr = [...prev];
      const target = index + dir;
      if (target < 0 || target >= arr.length) return prev;
      const a = arr[index];
      const b = arr[target];
      if (!a || !b) return prev;
      arr[index] = b;
      arr[target] = a;
      return arr;
    });
  }

  /**
   * Serialize the editor list into a DashboardLayout payload. We always emit
   * every widget (carrying its `hidden` flag) so order AND visibility round-trip
   * exactly through `resolveDashboardWidgets` — what you see here is what the
   * dashboard renders.
   */
  function buildLayout(): DashboardLayout {
    return {
      v: 1,
      widgets: items.map((it) => (it.hidden ? { id: it.id, hidden: true } : { id: it.id })),
    };
  }

  function save() {
    const layout = buildLayout();
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof setDashboardLayoutAction>>;
      try {
        res = await setDashboardLayoutAction(layout);
      } catch (e) {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return;
        // No answer came back. The layout is set to what is on screen, so
        // saving it again changes nothing more. The editor keeps the layout
        // as arranged.
        toast.error(requestFailedMessage(e, 'save the dashboard'));
        return;
      }
      if (res.ok) {
        toast.success('Dashboard saved.');
      } else {
        toast.error(res.error.message);
      }
    });
  }

  function askReset() {
    setResetError(null);
    setResetOpen(true);
  }

  function reset() {
    setResetError(null);
    startTransition(async () => {
      try {
        const res = await setDashboardLayoutAction(null);
        if (res.ok) {
          setResetOpen(false);
          setItems(buildInitialState(widgets, null));
          toast.success('Dashboard reset to default.');
        } else {
          // Shown inside the open dialog: a toast would sit behind it.
          setResetError(res.error.message);
        }
      } catch (e) {
        // A redirect (the session ended): the router is already navigating.
        if (isControlFlow(e)) return;
        // The action answers every refusal with a result: a rejection is no
        // answer, never words to show (B107).
        setResetError(SERVER_UNREACHABLE_COPY);
      }
    });
  }

  return (
    <div className="space-y-6">
      <section className="bg-card overflow-hidden rounded-lg border">
        <div className="divide-border divide-y">
          {items.map((it, idx) => (
            <div
              key={it.id}
              className={cn(
                'flex min-h-[52px] items-center gap-3 px-[18px] py-2.5',
                it.hidden && 'opacity-50',
              )}
            >
              <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{it.title}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  aria-label={`Move ${it.title} up`}
                  disabled={idx === 0 || saving}
                  onClick={() => move(idx, -1)}
                >
                  <ArrowUp className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  aria-label={`Move ${it.title} down`}
                  disabled={idx === items.length - 1 || saving}
                  onClick={() => move(idx, 1)}
                >
                  <ArrowDown className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  aria-label={it.hidden ? `Show ${it.title}` : `Hide ${it.title}`}
                  aria-pressed={it.hidden}
                  disabled={saving}
                  onClick={() => toggleHidden(it.id)}
                >
                  {it.hidden ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </Button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={save} disabled={saving}>
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
        <Button type="button" variant="outline" onClick={askReset} disabled={saving}>
          Reset to default
        </Button>
      </div>

      <DestructiveConfirm
        open={resetOpen}
        onOpenChange={setResetOpen}
        title="Reset the dashboard to default?"
        description="Your saved layout is replaced with the standard one."
        confirmLabel="Reset"
        cancelLabel="Keep my layout"
        pending={saving}
        error={resetError}
        onConfirm={reset}
      />
    </div>
  );
}
