"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { NAV_SECTIONS, NEW_CAMPAIGN_HREF, isNavActive, navItemsFor, type NavItem } from "./nav";
import { AriaLockup } from "./logo";
import { GraduationCap, Plus } from "lucide-react";
import { useTutorial } from "@/components/tutorial/tutorial";
import { useOutreach, useRole } from "@/lib/store";

export function Sidebar() {
  const pathname = usePathname();
  const tutorial = useTutorial();
  const role = useRole();
  const navItems = React.useMemo(() => navItemsFor(role), [role]);

  return (
    <aside className="hidden lg:flex w-[260px] shrink-0 flex-col sidebar-glass sticky top-0 h-screen print:!hidden">
      {/* Horizontal lockup: the whole nav fits a 900px-high screen. */}
      <div className="px-5 pb-3 pt-4">
        <Link
          href="/"
          className="block rounded-2xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
        >
          <AriaLockup />
        </Link>
        <Link
          href={NEW_CAMPAIGN_HREF}
          aria-current={pathname === NEW_CAMPAIGN_HREF ? "page" : undefined}
          className="mt-4 flex items-center justify-center gap-2 rounded-2xl bg-tangerine px-3 py-2 text-sm font-semibold text-white shadow-soft transition hover:bg-tangerine/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-electric"
        >
          <Plus className="h-4 w-4" aria-hidden />
          New campaign
        </Link>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 pb-3" aria-label="Primary">
        <ul className="mb-3">
          {navItems.filter((n) => n.section === "Home").map((item) => (
            <SidebarLink key={item.href} item={item} active={isNavActive(item, pathname)} />
          ))}
        </ul>
        {NAV_SECTIONS.map((section) => (
          <div key={section} className="mb-3">
            <p className="eyebrow px-3 pb-1">{section}</p>
            <ul className="space-y-0.5">
              {navItems.filter((n) => n.section === section).map((item) => (
                <SidebarLink key={item.href} item={item} active={isNavActive(item, pathname)} />
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="space-y-2 border-t border-violet/10 p-3">
        {/* The tutorial opens only from here (and the mobile menu or search). */}
        <button
          type="button"
          onClick={tutorial.openTutorial}
          aria-pressed={tutorial.open}
          className="flex w-full items-center gap-3 rounded-2xl px-3 py-2 text-sm font-semibold text-ink-soft transition hover:bg-violet/[0.06] hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
        >
          <GraduationCap className="h-[18px] w-[18px] text-muted" aria-hidden />
          <span className="flex-1 text-left">Tutorial</span>
          <span className="rounded-full bg-electric-soft px-2 py-0.5 text-[0.625rem] font-bold uppercase tracking-wide text-electric">Learn</span>
        </button>
      </div>
    </aside>
  );
}

/** Outreach messages waiting for a person: to approve, or to send by hand. */
function useOutreachWaiting(): number {
  const outreach = useOutreach();
  return React.useMemo(
    () => outreach.filter((m) => m.status === "Needs Approval" || m.status === "Pending Manual Send").length,
    [outreach],
  );
}

function SidebarLink({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = item.icon;
  const waiting = useOutreachWaiting();
  const badge = item.href === "/outreach" && waiting > 0 ? waiting : 0;
  return (
    <li>
      <Link
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={cn(
          "group flex items-center gap-3 rounded-2xl px-3 py-2 text-sm font-semibold transition-all",
          active
            ? "bg-violet/[0.10] text-ink"
            : "text-ink-soft hover:bg-violet/[0.06] hover:text-ink",
        )}
      >
        <Icon className={cn("h-[18px] w-[18px]", active ? "text-violet" : "text-muted group-hover:text-ink")} />
        <span className="flex-1">{item.label}</span>
        {badge > 0 && (
          <span
            className="min-w-[1.25rem] rounded-full bg-electric px-1.5 py-0.5 text-center text-[0.6875rem] font-bold leading-none text-white"
            aria-label={`${badge} outreach message${badge === 1 ? "" : "s"} waiting for you`}
            title="Messages to approve or to send by hand"
            data-outreach-waiting
          >
            {badge > 99 ? "99+" : badge}
          </span>
        )}
      </Link>
    </li>
  );
}
