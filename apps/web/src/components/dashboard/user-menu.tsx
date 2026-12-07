'use client';

import { BookOpen, Gift, Keyboard, LifeBuoy, LogOut, Settings, ShieldAlert, User } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';

import { openKeyboardShortcutsOverlay } from '@/components/dashboard/keyboard-shortcuts';
import type { Density } from '@/components/dashboard/sidebar-pref';
import { forgetAppearanceAccount } from '@/components/theme/appearance-cookie';
import { liquidGlassRollout } from '@/components/theme/appearance-flag';
import {
  AppearanceDesignRadioGroup,
  useAppearanceChoice,
} from '@/components/theme/appearance-select';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { reset as resetAnalytics } from '@/lib/analytics';
import { useWarmRoute } from '@/lib/hooks/use-warm-route';
import { purgeInterruptedRuns } from '@/lib/interrupted-run';
import { forgetTourState } from '@/lib/onboarding/tour-state-cache';
import { openWhatsNew, useUpdateState } from '@/lib/updates/update-store';
import { signOutAction } from '@/server/actions/auth';

interface UserMenuProps {
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  organizationName: string;
  /** True only for platform super-admins — gates the Platform console link. */
  isPlatformAdmin?: boolean;
  /**
   * The viewer's table density and its setter. The shell passes both; the
   * Density choice is shown only when it can be changed.
   */
  density?: Density;
  onDensityChange?: (density: Density) => void;
}

/**
 * LIQUID GLASS ONLY: What's New in the account menu, for the glass phone bar
 * (stage 3 fidelity, small lane, finding 2 round 2). At 760 px and under the
 * glass bar leaves the top bar's What's New button out (shell.css), so its
 * page title has the room the board gives it (Overview-Mobile); this item
 * does what that button does (openWhatsNew, the same panel, with the same
 * unread count in its name) and is drawn only there. Rendered only in a build
 * that offers glass; hidden in Classic (visibility.css) and from 761 px
 * (shell.css), where the bar's own button is on screen. No class sets its
 * display: the wrapper is the glass-only element and the item inside it is
 * the menu's own (8.5 allowlist entry account-menu-whats-new).
 */
function GlassWhatsNewItem() {
  const { releases } = useUpdateState();
  const unread = releases?.unreadCount ?? 0;
  const label = unread > 0 ? `What’s new, ${unread} unread` : 'What’s new';
  return (
    <div data-glass-only="" data-glass="um-whats-new">
      <DropdownMenuItem aria-label={label} onSelect={() => openWhatsNew(null, 'account-menu')}>
        <Gift className="mr-2 h-4 w-4" aria-hidden />
        What’s new
        {unread > 0 ? (
          <span aria-hidden className="bg-primary ml-auto size-1.5 shrink-0 rounded-full" />
        ) : null}
      </DropdownMenuItem>
    </div>
  );
}

/** Group labels inside the menu: the same quiet uppercase as the sidebar's. */
const GROUP_LABEL =
  'text-muted-foreground px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-[0.06em]';

export function UserMenu({
  email,
  fullName,
  avatarUrl,
  organizationName,
  isPlatformAdmin,
  density,
  onDensityChange,
}: UserMenuProps) {
  const router = useRouter();
  // The Theme radio: origin/main's markup and words in every rollout. Under
  // `off` it calls next-themes directly, as origin/main does; with Liquid Glass
  // in the build it goes through the appearance provider, so the choice is the
  // person's own and is saved (plans/REVISION-DEFAULT.md R13, finding 9).
  const { theme: nextTheme, setTheme } = useTheme();
  const appearance = useAppearanceChoice();
  const glassBuild = liquidGlassRollout() !== 'off';
  const theme = glassBuild ? appearance.theme : nextTheme;
  const onThemeChange = glassBuild
    ? (value: string) => {
        if (value === 'light' || value === 'dark' || value === 'system') {
          appearance.chooseTheme(value);
        }
      }
    : setTheme;
  // NO LINK IN THE MENU PREFETCHES ITS PAGE WHEN THE MENU OPENS (PLAN 0.6). A
  // default <Link> prefetches as soon as it is on screen, so opening the menu
  // fetched Profile, Settings, Help, Support (and Platform) at once: two
  // requests each, every one a full dynamic render. Each item warms its page
  // when a person comes to it instead (hover, keyboard focus as the arrows
  // move through the menu, pointer-down), as the top bar's links do, through
  // the app's one warm-up (lib/hooks/use-warm-route.ts).
  const warmRoute = useWarmRoute();
  const warmOnApproach = (href: string) => ({
    onFocus: () => warmRoute(href),
    onPointerEnter: () => warmRoute(href),
    onPointerDown: () => warmRoute(href),
  });
  const initials = (fullName || email || 'U')
    .split(/\s+/)
    .map((s) => s[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('');

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          id="user-menu-trigger"
          variant="ghost"
          size="icon"
          aria-label={`Account menu for ${fullName ?? email}`}
          className="ring-offset-background hover:ring-border focus-visible:ring-ring @max-[358px]:ml-0 ml-1 size-8 shrink-0 rounded-full p-0 hover:bg-transparent hover:ring-2 focus-visible:ring-2 [@media(pointer:coarse)]:size-11"
        >
          <Avatar className="size-7">
            {avatarUrl && <AvatarImage src={avatarUrl} alt="" />}
            <AvatarFallback className="bg-sunk text-foreground border border-[var(--ed-line-strong)] text-[11px] font-semibold">
              {initials}
            </AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      {/* Never taller than the room below the button (Radix measures it), and
          scrolls inside: held sideways a phone has about 330-370px of page,
          less than this menu, and the page behind it is locked while it is
          open, so without this Sign out could not be reached. */}
      <DropdownMenuContent
        align="end"
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto p-0"
      >
        <DropdownMenuLabel className="border-border bg-sunk flex items-center gap-3 border-b px-3 py-3 text-[13px] font-normal normal-case tracking-normal">
          <Avatar className="size-10 shrink-0">
            {avatarUrl && <AvatarImage src={avatarUrl} alt="" />}
            <AvatarFallback className="bg-card text-foreground border border-[var(--ed-line-strong)] text-[13px] font-semibold">
              {initials}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <div className="text-foreground truncate text-[13.5px] font-medium">
              {fullName ?? email}
            </div>
            <div className="text-muted-foreground truncate text-[12px]">{email}</div>
            <div className="text-muted-foreground mt-0.5 truncate text-[12px]">
              {organizationName}
            </div>
          </div>
        </DropdownMenuLabel>
        <div className="p-1">
          <DropdownMenuItem asChild>
            <Link
              href="/dashboard/settings/profile"
              prefetch={false}
              {...warmOnApproach('/dashboard/settings/profile')}
            >
              <User className="mr-2 h-4 w-4" />
              Profile
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link
              href="/dashboard/settings"
              prefetch={false}
              {...warmOnApproach('/dashboard/settings')}
            >
              <Settings className="mr-2 h-4 w-4" />
              Settings
            </Link>
          </DropdownMenuItem>
          {/* Help, Support, Keyboard shortcuts and the theme are also top-bar
              buttons, but a narrow top bar leaves those out (topbar.tsx), so
              they are here at every width. */}
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href="/dashboard/help" prefetch={false} {...warmOnApproach('/dashboard/help')}>
              <BookOpen className="mr-2 h-4 w-4" />
              Help & Learning
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link
              href="/dashboard/support"
              prefetch={false}
              {...warmOnApproach('/dashboard/support')}
            >
              <LifeBuoy className="mr-2 h-4 w-4" />
              Support & feedback
            </Link>
          </DropdownMenuItem>
          {glassBuild ? <GlassWhatsNewItem /> : null}
          {/* The overlay "?" and the top bar's button open (B30), after
              What's New where that is shown. */}
          <DropdownMenuItem onSelect={() => openKeyboardShortcutsOverlay()}>
            <Keyboard className="mr-2 h-4 w-4" aria-hidden />
            Keyboard shortcuts
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {glassBuild ? (
            // Design first (Liquid Glass, Classic; components/theme/
            // appearance-select.tsx). Only when this build has Liquid Glass.
            // One inert wrapper that draws no box (display: contents), as in
            // the header menu (theme-toggle.tsx): the lab's parity run takes
            // the group out by this one selector; nothing styles or reads it.
            <div data-appearance-design="" className="contents">
              <DropdownMenuLabel className={GROUP_LABEL}>Design</DropdownMenuLabel>
              <AppearanceDesignRadioGroup itemClassName="pl-10" />
            </div>
          ) : null}
          <DropdownMenuLabel className={GROUP_LABEL}>Theme</DropdownMenuLabel>
          {/* One choice of three: the one in use is marked with a dot in the
              icon column (announced as checked); pl-10 lines the names up
              with the items above (icon 16 + its margin + the item's gap). */}
          <DropdownMenuRadioGroup aria-label="Theme" value={theme} onValueChange={onThemeChange}>
            <DropdownMenuRadioItem value="light" className="pl-10">
              Light
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark" className="pl-10">
              Dark
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="system" className="pl-10">
              System
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          {density && onDensityChange ? (
            <>
              <DropdownMenuLabel className={GROUP_LABEL}>Density</DropdownMenuLabel>
              {/* Table rows only: Compact trims their padding, never text,
                  checkboxes or touch targets, and phones keep Comfortable. */}
              <DropdownMenuRadioGroup
                aria-label="Density"
                value={density}
                onValueChange={(value) =>
                  onDensityChange(value === 'compact' ? 'compact' : 'comfortable')
                }
              >
                <DropdownMenuRadioItem value="comfortable" className="pl-10">
                  Comfortable
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="compact" className="pl-10">
                  Compact
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </>
          ) : null}
          {isPlatformAdmin && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href="/platform" prefetch={false} {...warmOnApproach('/platform')}>
                  <ShieldAlert className="mr-2 h-4 w-4" />
                  Platform admin
                </Link>
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={async () => {
              // Clear the PostHog identity before tearing down the session.
              // No-op when analytics is unconfigured.
              resetAnalytics();
              // And this person's tour state, kept for the browser session
              // (sign-out is a soft navigation, so module state survives it).
              forgetTourState();
              // And the appearance's account sync record (the device keeps its
              // appearance, as it keeps its theme): nothing that names this
              // account outlives the session (Liquid Glass plan 3.3).
              forgetAppearanceAccount();
              // And what an interrupted run kept in this tab
              // (lib/interrupted-run): a sign-out on purpose leaves none of it.
              // Before the request, which answers with a redirect.
              purgeInterruptedRuns();
              await signOutAction();
              router.refresh();
            }}
          >
            <LogOut className="mr-2 h-4 w-4" />
            Sign out
          </DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
