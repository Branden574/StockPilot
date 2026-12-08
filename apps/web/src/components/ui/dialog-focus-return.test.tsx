import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './dropdown-menu';
import { Sheet, SheetContent, SheetTitle } from './sheet';

/**
 * Escape closes a dialog or drawer and focus goes back to the control that
 * opened it. Radix only does this for a DialogTrigger it renders itself; the
 * app opens most dialogs from a plain button with its own open state, so the
 * shared DialogContent and SheetContent remember the opener.
 */

function Controlled({ kind }: { kind: 'dialog' | 'sheet' }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open it
      </button>
      {kind === 'dialog' ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <DialogTitle>Title</DialogTitle>
            <DialogDescription>Body</DialogDescription>
            <input aria-label="Field" />
          </DialogContent>
        </Dialog>
      ) : (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent side="left">
            <SheetTitle>Title</SheetTitle>
            <input aria-label="Field" />
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}

async function openByKeyboard(user: ReturnType<typeof userEvent.setup>) {
  await user.tab();
  const opener = screen.getByRole('button', { name: 'Open it' });
  expect(opener).toHaveFocus();
  await user.keyboard('{Enter}');
  return opener;
}

describe('focus returns to the opener after Escape', () => {
  it('a dialog opened by a plain button', async () => {
    const user = userEvent.setup();
    render(<Controlled kind="dialog" />);
    const opener = await openByKeyboard(user);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('a drawer opened by a plain button', async () => {
    const user = userEvent.setup();
    render(<Controlled kind="sheet" />);
    const opener = await openByKeyboard(user);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('a dialog with its own DialogTrigger still returns to the trigger', async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger>Trigger</DialogTrigger>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Body</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    await user.tab();
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Trigger' })).toHaveFocus();
  });

  it('a dialog opened from a menu item returns to the menu button', async () => {
    const user = userEvent.setup();
    function MenuHarness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onClick={() => setOpen(true)}>Deny</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>Title</DialogTitle>
              <DialogDescription>Body</DialogDescription>
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<MenuHarness />);
    await user.tab();
    await user.keyboard('{Enter}');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actions' })).toHaveFocus();
  });

  it('when the opener is gone, focus is left alone', async () => {
    const user = userEvent.setup();
    function Gone() {
      const [state, setState] = React.useState<'idle' | 'open' | 'gone'>('idle');
      return (
        <>
          {state === 'idle' ? (
            <button type="button" onClick={() => setState('open')}>
              Open it
            </button>
          ) : null}
          <Dialog open={state === 'open'} onOpenChange={(o) => setState(o ? 'open' : 'gone')}>
            <DialogContent>
              <DialogTitle>Title</DialogTitle>
              <DialogDescription>Body</DialogDescription>
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<Gone />);
    await user.tab();
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');
    expect(document.body).toHaveFocus();
  });

  it('a dialog whose field takes focus on open still returns to the opener, in StrictMode', async () => {
    const user = userEvent.setup();
    function Auto() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open it
          </button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>Title</DialogTitle>
              <DialogDescription>Body</DialogDescription>
              <input aria-label="Field" autoFocus />
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(
      <React.StrictMode>
        <Auto />
      </React.StrictMode>,
    );
    const opener = await openByKeyboard(user);
    expect(screen.getByLabelText('Field')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});
