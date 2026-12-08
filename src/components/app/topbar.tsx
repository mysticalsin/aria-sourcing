"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { Bell, ChevronDown, RotateCcw, ShieldCheck, Check, LogOut, Menu, Plus, Sparkles, X, GraduationCap, UserRound } from "lucide-react";
import { useTutorial } from "@/components/tutorial/tutorial";
import { cn } from "@/lib/utils";
import { CommandSearch } from "./command-search";
import { AriaLockup, AriaWordmark } from "./logo";
import { NAV_SECTIONS, NEW_CAMPAIGN_HREF, isNavActive, navItemsFor } from "./nav";
import {
  useActions,
  useActiveCampaign,
  useCampaigns,
  useWorkspaceStateGetter,
  useHydrated,
  useRecommendations,
  useRole,
  useSeats,
  useSettings,
} from "@/lib/store";
import { useToast, useConfirm } from "@/components/ui";
import { supabaseEnabled, demoLoginEnabled } from "@/lib/supabase/config";
import { getCurrentUser, type CurrentUser } from "@/lib/supabase/workspace";
import { UserAvatar } from "@/components/account/user-avatar";
import { ACCOUNT_CHANGED_EVENT } from "@/lib/account/model";
import { ROLE_LABEL } from "@/lib/rbac";
import { beginAriaLiveRun } from "@/lib/demo/aria-live";
import { AriaLiveHost } from "@/components/demo/aria-live-host";

/**
 * Keyboard handler shared by both dropdown menus.
 * Escape closes the menu and restores focus to the trigger.
 * ArrowDown/ArrowUp cycle focus among role="menuitem" descendants.
 */
function menuKeyHandler(
  e: React.KeyboardEvent<HTMLDivElement>,
  close: () => void,
  triggerRef: React.RefObject<HTMLButtonElement | null>
) {
  const items = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')
  );
  const idx = items.indexOf(document.activeElement as HTMLElement);
  if (e.key === "Escape") {
    e.preventDefault();
    close();
    triggerRef.current?.focus();
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    items[(idx + 1) % items.length]?.focus();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    items[(idx - 1 + items.length) % items.length]?.focus();
  }
}

export function TopBar() {
  const router = useRouter();
  const pathname = usePathname();
  const role = useRole();
  const navItems = React.useMemo(() => navItemsFor(role), [role]);
  const campaigns = useCampaigns();
  const active = useActiveCampaign();
  const recommendations = useRecommendations();
  const settings = useSettings();
  const tutorial = useTutorial();
  const actions = useActions();
  const { setActiveCampaign, resetDemo } = actions;
  const getWorkspaceState = useWorkspaceStateGetter();
  const hydrated = useHydrated();
  const seats = useSeats();
  const { toast } = useToast();
  const confirm = useConfirm();

  const playAriaLive = React.useCallback(() => {
    const result = beginAriaLiveRun({
      actions,
      state: getWorkspaceState(),
      campaigns,
      activeCampaignId: active?.id ?? null,
      seats,
    });
    if (!result.ok) {
      toast({ title: "Can't start Aria Live", description: result.reason, variant: "warning" });
    }
  }, [actions, getWorkspaceState, campaigns, active, seats, toast]);

  const [notifOpen, setNotifOpen] = React.useState(false);
  const [userOpen, setUserOpen] = React.useState(false);
  const [mobileNavOpen, setMobileNavOpen] = React.useState(false);
  const [authUser, setAuthUser] = React.useState<CurrentUser | null>(null);

  // Close the mobile nav on route change.
  React.useEffect(() => {
    setMobileNavOpen(false);
  }, [pathname]);

  // When the mobile nav opens, move focus into the panel; restore focus to the
  // trigger when it closes (modal focus contract for the aria-modal sheet).
  React.useEffect(() => {
    if (mobileNavOpen && mobileNavPanelRef.current) {
      const first = mobileNavPanelRef.current.querySelector<HTMLElement>(
        'button, [href], [tabindex]:not([tabindex="-1"])',
      );
      (first ?? mobileNavPanelRef.current).focus();
    } else if (!mobileNavOpen) {
      mobileNavTriggerRef.current?.focus();
    }
  }, [mobileNavOpen]);

  // Escape closes the sheet; Tab cycles focus within it (focus trap).
  const onMobileNavKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setMobileNavOpen(false);
      return;
    }
    if (e.key !== "Tab") return;
    const focusable = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.offsetParent !== null);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  // Refs for trigger buttons (focus restoration on close) and menu panels (focus-in on open).
  const notifTriggerRef = React.useRef<HTMLButtonElement>(null);
  const notifMenuRef = React.useRef<HTMLDivElement>(null);
  const userTriggerRef = React.useRef<HTMLButtonElement>(null);
  const userMenuRef = React.useRef<HTMLDivElement>(null);
  const mobileNavTriggerRef = React.useRef<HTMLButtonElement>(null);
  const mobileNavPanelRef = React.useRef<HTMLElement>(null);

  React.useEffect(() => {
    if (!supabaseEnabled) return;
    const refresh = () => void getCurrentUser().then(setAuthUser);
    refresh();
    // My account saved a name, title or photo: the menu follows at once.
    window.addEventListener(ACCOUNT_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(ACCOUNT_CHANGED_EVENT, refresh);
  }, []);

  // Move focus to the first menuitem when the notification panel opens.
  // Fall back to the panel itself (tabIndex=-1) when the list is empty.
  React.useEffect(() => {
    if (notifOpen && notifMenuRef.current) {
      const first = notifMenuRef.current.querySelector<HTMLElement>('[role="menuitem"]');
      (first ?? notifMenuRef.current).focus();
    }
  }, [notifOpen]);

  // Move focus to the first menuitem when the user panel opens.
  React.useEffect(() => {
    if (userOpen && userMenuRef.current) {
      const first = userMenuRef.current.querySelector<HTMLElement>('[role="menuitem"]');
      (first ?? userMenuRef.current).focus();
    }
  }, [userOpen]);

  const displayName = authUser?.name ?? settings.operatorName;
  const displayInitials = displayName
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  // Same derived, ranked queue the dashboard's Priority queue panel renders --
  // top 3 here so the bell and the panel can never show conflicting priorities.
  const notifications = recommendations.slice(0, 3).map((rec) => ({ label: rec.title, href: rec.href }));
  const canRunSyntheticDemo = hydrated && !supabaseEnabled;
  const canResetSyntheticDemo = !supabaseEnabled;

  return (
    <>
    <header className="sticky top-0 z-40 topbar-glass print:hidden">
      <div className="flex h-16 items-center gap-3 px-4 sm:px-6">
        {/* Mobile / tablet nav trigger — exposes the full nav below lg. */}
        <button
          ref={mobileNavTriggerRef}
          type="button"
          onClick={() => setMobileNavOpen(true)}
          aria-label="Open navigation menu"
          aria-expanded={mobileNavOpen}
          className="rounded-full p-2.5 text-ink-soft hover:bg-ink/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>

        <Link href="/" className="lg:hidden">
          <AriaWordmark compact />
        </Link>

        <div className="hidden flex-1 sm:block">
          <CommandSearch />
        </div>

        {/* Active campaign switcher */}
        {campaigns.length > 0 && (
          <div className="relative hidden md:block">
            <label htmlFor="campaign-switcher" className="sr-only">
              Active campaign
            </label>
            <select
              id="campaign-switcher"
              value={active?.id ?? ""}
              onChange={(e) => setActiveCampaign(e.target.value)}
              className="h-10 max-w-[200px] appearance-none truncate rounded-full border border-violet/10 bg-surface/80 backdrop-blur-sm pl-4 pr-9 text-sm font-semibold text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          </div>
        )}

        {/* The one mode indicator: data source and send mode in a single chip.
            Pages and the sidebar no longer repeat it. */}
        <span
          data-tour="mode-chip"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-success-soft/80 px-2.5 py-1.5 text-xs font-bold text-success ring-1 ring-success/15 lg:px-3"
          title={[
            supabaseEnabled ? "Live workspace data." : "Synthetic demo data, not real people.",
            settings.dryRunMode ? "Dry-run: nothing leaves the system." : null,
            "Human approval is required for every external message.",
          ].filter(Boolean).join(" ")}
        >
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
          <span className="lg:hidden">{supabaseEnabled ? "Live" : "Demo"}</span>
          <span className="hidden lg:inline">
            {supabaseEnabled ? "Live" : "Synthetic demo"}
            {settings.dryRunMode ? " · dry-run" : " · approval on"}
          </span>
        </span>

        {/* Synthetic demo director — plays the whole hire funnel hands-free
            with camera cuts (~20s): source -> draft -> approve -> reply ->
            book -> report. Fully reverted on close (see aria-live.ts). */}
        {canRunSyntheticDemo && (
          <button
            type="button"
            onClick={playAriaLive}
            className="hidden items-center gap-1.5 rounded-full border border-violet/20 bg-surface/80 px-3 py-1.5 text-xs font-bold text-ink-soft transition hover:border-violet/40 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric disabled:opacity-50 lg:inline-flex"
            title="Play the synthetic demo hire funnel (~20s)"
          >
            <Sparkles className="h-3.5 w-3.5 text-violet" aria-hidden />
            Play demo
          </button>
        )}


        <div className="relative">
          <button
            ref={notifTriggerRef}
            onClick={() => {
              setNotifOpen((o) => !o);
              setUserOpen(false);
            }}
            aria-label={`Notifications (${notifications.length})`}
            aria-expanded={notifOpen}
            aria-haspopup="menu"
            className="relative rounded-full p-2.5 text-ink-soft hover:bg-ink/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
          >
            <Bell className="h-5 w-5" />
            {notifications.length > 0 && (
              <span className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-tangerine ring-2 ring-paper" />
            )}
          </button>
          {notifOpen && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setNotifOpen(false)} aria-hidden />
              <div
                ref={notifMenuRef}
                role="menu"
                aria-label="Notifications"
                tabIndex={-1}
                onKeyDown={(e) => menuKeyHandler(e, () => setNotifOpen(false), notifTriggerRef)}
                className="absolute right-0 z-20 mt-2 w-80 overflow-hidden rounded-3xl glass-dropdown animate-scale-in"
              >
                <p className="border-b border-violet/10 px-4 py-3 text-sm font-bold text-ink">Priority queue</p>
                {notifications.length === 0 ? (
                  <p className="px-4 py-6 text-center text-sm text-muted">All clear. Nothing needs you.</p>
                ) : (
                  <ul className="p-2">
                    {notifications.map((n, i) => (
                      <li key={i}>
                        <button
                          role="menuitem"
                          onClick={() => {
                            router.push(n.href);
                            setNotifOpen(false);
                          }}
                          className="flex w-full items-start gap-2 rounded-2xl px-3 py-2.5 text-left text-sm text-ink-soft hover:bg-ink/5"
                        >
                          <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-tangerine" />
                          {n.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>

        <div className="relative">
          <button
            ref={userTriggerRef}
            onClick={() => {
              setUserOpen((o) => !o);
              setNotifOpen(false);
            }}
            aria-label="User menu"
            aria-expanded={userOpen}
            aria-haspopup="menu"
            className="flex items-center gap-2 rounded-full p-1 pr-2 hover:bg-ink/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
          >
            {authUser ? (
              <UserAvatar
                userId={authUser.id}
                name={authUser.name}
                email={authUser.email}
                photoVersion={authUser.photoVersion}
                size={36}
                tone="gradient-purple text-white shadow-soft"
              />
            ) : (
              <span className="flex h-9 w-9 items-center justify-center rounded-full gradient-purple text-sm font-bold text-white shadow-soft">
                {displayInitials}
              </span>
            )}
            <ChevronDown className="hidden h-4 w-4 text-muted sm:block" />
          </button>
          {userOpen && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setUserOpen(false)} aria-hidden />
              <div
                ref={userMenuRef}
                role="menu"
                aria-label="Account menu"
                tabIndex={-1}
                onKeyDown={(e) => menuKeyHandler(e, () => setUserOpen(false), userTriggerRef)}
                className="absolute right-0 z-20 mt-2 w-60 overflow-hidden rounded-3xl glass-dropdown animate-scale-in"
              >
                <div className="border-b border-violet/10 px-4 py-3">
                  <p className="truncate text-sm font-bold text-ink">{displayName}</p>
                  {authUser?.jobTitle && <p className="truncate text-xs font-semibold text-ink-soft">{authUser.jobTitle}</p>}
                  <p className="truncate text-xs text-muted">{authUser?.email ?? "Sourcing Operator"}</p>
                </div>
                <div className="p-2">
                  {supabaseEnabled && (
                    <Link
                      href="/account"
                      role="menuitem"
                      onClick={() => setUserOpen(false)}
                      className="flex items-center gap-2 rounded-2xl px-3 py-2.5 text-sm text-ink-soft hover:bg-ink/5"
                    >
                      <UserRound className="h-4 w-4" /> My account
                    </Link>
                  )}
                  <Link
                    href="/settings"
                    role="menuitem"
                    onClick={() => setUserOpen(false)}
                    className="flex items-center gap-2 rounded-2xl px-3 py-2.5 text-sm text-ink-soft hover:bg-ink/5"
                  >
                    <ShieldCheck className="h-4 w-4" /> Settings & compliance
                  </Link>
                  {canResetSyntheticDemo && (
                    <button
                      role="menuitem"
                      onClick={async () => {
                        setUserOpen(false);
                        const ok = await confirm({
                          title: "Reset synthetic demo?",
                          description:
                            "This discards local demo changes and restores the synthetic demo data. It is not available in live workspaces.",
                          confirmLabel: "Reset demo",
                          danger: true,
                        });
                        if (!ok) return;
                        resetDemo();
                        toast({ title: "Synthetic demo reset", description: "Local demo data was restored. No live workspace was changed.", variant: "info" });
                        // Full reload (not router.push) so the seeded in-memory state is
                        // discarded before any debounced persist can overwrite a live
                        // shared workspace. In live mode this control is hidden.
                        window.location.href = "/";
                      }}
                      className="flex w-full items-center gap-2 rounded-2xl px-3 py-2.5 text-left text-sm text-ink-soft hover:bg-ink/5"
                    >
                      <RotateCcw className="h-4 w-4" /> Reset synthetic demo
                    </button>
                  )}
                  {(supabaseEnabled || demoLoginEnabled) && (
                    <a
                      href="/auth/signout"
                      role="menuitem"
                      className="flex w-full items-center gap-2 rounded-2xl px-3 py-2.5 text-left text-sm text-danger hover:bg-danger-soft"
                    >
                      <LogOut className="h-4 w-4" /> Sign out
                    </a>
                  )}
                </div>
                <div className="flex items-center gap-1.5 border-t border-violet/10 px-4 py-2.5 text-xs text-muted">
                  {supabaseEnabled ? (
                    <>
                      <ShieldCheck className="h-3.5 w-3.5 text-success" /> {authUser ? ROLE_LABEL[authUser.role] : "Signed in"}
                    </>
                  ) : (
                    <>
                      <Check className="h-3.5 w-3.5 text-success" /> Synthetic data · dry-run
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="px-4 pb-3 sm:hidden">
        <CommandSearch />
      </div>

      {/* Mobile / tablet full-nav sheet (all routes reachable below lg). */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation"
          onKeyDown={onMobileNavKeyDown}
        >
          <div
            className="absolute inset-0 bg-ink/30 backdrop-blur-sm animate-fade-in"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden
          />
          <nav
            ref={mobileNavPanelRef}
            className="sidebar-glass absolute left-0 top-0 flex h-full w-[17rem] max-w-[82%] flex-col overflow-y-auto pb-[calc(5rem+env(safe-area-inset-bottom))] animate-fade-in shadow-lift"
          >
            <div className="flex items-center justify-between px-5 py-4">
              <AriaLockup />
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation menu"
                className="rounded-full p-2 text-ink-soft hover:bg-ink/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="px-3 pb-1">
              <Link
                href={NEW_CAMPAIGN_HREF}
                className="flex items-center justify-center gap-2 rounded-2xl bg-tangerine px-3 py-2.5 text-sm font-semibold text-white shadow-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric"
              >
                <Plus className="h-4 w-4" aria-hidden />
                New campaign
              </Link>
            </div>
            {(["Home", ...NAV_SECTIONS] as const).map((section) => (
              <div key={section} className="px-3 py-2">
                {section !== "Home" && (
                  <p className="px-3 pb-1.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-muted">
                    {section}
                  </p>
                )}
                <ul className="space-y-0.5">
                  {navItems.filter((n) => n.section === section).map((item) => {
                    const active = isNavActive(item, pathname);
                    const Icon = item.icon;
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-semibold transition",
                            active ? "bg-electric-soft text-electric" : "text-ink-soft hover:bg-ink/5",
                          )}
                        >
                          <Icon className={cn("h-5 w-5 shrink-0", active ? "text-electric" : "text-muted")} />
                          <span className="truncate">{item.label}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            <div className="border-t border-line px-3 py-3">
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  tutorial.openTutorial();
                }}
                className="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-semibold text-ink-soft transition hover:bg-ink/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
              >
                <GraduationCap className="h-5 w-5 shrink-0 text-muted" aria-hidden />
                <span className="flex-1 text-left">Tutorial</span>
                <span className="rounded-full bg-electric-soft px-2 py-0.5 text-[0.625rem] font-bold uppercase tracking-wide text-electric">Learn</span>
              </button>
            </div>
          </nav>
        </div>
      )}
    </header>
    <AriaLiveHost />
    </>
  );
}
