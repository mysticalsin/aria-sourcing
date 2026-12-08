import {
  LayoutDashboard,
  Target,
  Users,
  Send,
  MessageSquareReply,
  CalendarDays,
  Settings,
  BarChart3,
  Workflow,
  Mail,
  History,
  Brain,
  Coins,
  UserCog,
  Bot,
  type LucideIcon,
} from "lucide-react";
import { can, type Permission } from "@/lib/rbac";
import type { Role } from "@/lib/types";

export type NavSection = "Home" | "Recruit" | "Engage" | "Analyze" | "System";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  section: NavSection;
  description: string;
  /** Other routes that belong to this entry (its tabs), so it stays lit there. */
  match?: string[];
  /** Shown only to roles holding this permission (the page checks it too). */
  permission?: Permission;
}

/** The one way to create a campaign, for one role or several. */
export const NEW_CAMPAIGN_HREF = "/campaigns/new";

/** Sections with a heading, in order. Home sits above them on its own. */
export const NAV_SECTIONS = ["Recruit", "Engage", "Analyze", "System"] as const;

/**
 * Live POC scope (owner, 2026-11-12). These pages need something this install
 * does not run (sender mailboxes, a calendar, an email inbox, the careers
 * site) or data that only those produce, so the navigation, the tabs and the
 * search leave them out. The routes still work by URL. Empty the set to bring
 * them all back.
 */
export const OUT_OF_POC_SCOPE: ReadonlySet<string> = new Set([
  "/applicants", // careers-site chatbox applications
  "/vivier", // talent pool: fed by closed roles and applicants
  "/replies", // email replies; LinkedIn replies live in the candidate's conversation
  "/calendar", // needs Microsoft Graph / Teams
  "/reports", // learning loop: needs reply and booking outcomes
  "/winlog", // booked wins: needs bookings
  "/trust", // ROI calculator and compliance posture
  "/fleet", // sender mailboxes (email seats)
  "/skills", // playbooks and their learning loop
]);

export const inPocScope = (href: string) => !OUT_OF_POC_SCOPE.has(href);

/** Pages reached through one nav entry and switched with tabs (see SectionTabs). */
export const CANDIDATE_TABS = [
  { href: "/candidates", label: "All candidates" },
  { href: "/applicants", label: "Applicants" },
  { href: "/vivier", label: "Talent pool" },
];

export const REPORT_TABS = [
  { href: "/exec", label: "Overview" },
  { href: "/reports", label: "Learning loop" },
  { href: "/winlog", label: "Wins" },
  { href: "/trust", label: "Trust & ROI" },
];

/** Tab groups as shown: in-scope tabs only, and no tab bar for a lone page. */
export const SECTION_TABS = [CANDIDATE_TABS, REPORT_TABS]
  .map((tabs) => tabs.filter((t) => inPocScope(t.href)))
  .filter((tabs) => tabs.length > 1);

// Grouped around the recruiter's day: find people, talk to them, then measure.
const ALL_NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Home", icon: LayoutDashboard, section: "Home", description: "Today's action queue" },
  { href: "/campaigns", label: "Campaigns", icon: Target, section: "Recruit", description: "Sourcing campaigns" },
  {
    href: "/candidates",
    label: "Candidates",
    icon: Users,
    section: "Recruit",
    description: "All candidates, applicants and the talent pool",
    match: CANDIDATE_TABS.map((t) => t.href),
  },
  { href: "/funnel", label: "Pipeline", icon: Workflow, section: "Recruit", description: "Hiring pipeline by stage" },
  {
    href: "/autopilot",
    label: "Autopilot",
    icon: Bot,
    section: "Recruit",
    description: "Scheduled searches and first messages, per campaign",
    permission: "outreach",
  },
  { href: "/outreach", label: "Outreach", icon: Send, section: "Engage", description: "Messages awaiting approval" },
  { href: "/replies", label: "Replies", icon: MessageSquareReply, section: "Engage", description: "Candidate replies" },
  { href: "/calendar", label: "Calendar", icon: CalendarDays, section: "Engage", description: "Interview bookings" },
  {
    href: "/exec",
    label: "Reports",
    icon: BarChart3,
    section: "Analyze",
    description: "KPIs, learning loop, wins and ROI",
    match: REPORT_TABS.map((t) => t.href),
  },
  { href: "/costs", label: "AI costs", icon: Coins, section: "Analyze", description: "What Claude costs, by activity" },
  { href: "/fleet", label: "Mailboxes", icon: Mail, section: "System", description: "Sender mailboxes & suppression" },
  { href: "/skills", label: "Skills", icon: Brain, section: "System", description: "Learned playbooks" },
  { href: "/sessions", label: "History", icon: History, section: "System", description: "Candidate journeys & audit pack" },
  {
    href: "/users",
    label: "Users",
    icon: UserCog,
    section: "System",
    description: "Accounts, invitations, AI quotas and activity",
    permission: "manage_roles",
  },
  { href: "/settings", label: "Settings", icon: Settings, section: "System", description: "Integrations & compliance" },
];

export const NAV_ITEMS: NavItem[] = ALL_NAV_ITEMS
  .filter((item) => inPocScope(item.href))
  .map((item) => (item.match ? { ...item, match: item.match.filter(inPocScope) } : item));

/** The entries this role sees. */
export function navItemsFor(role: Role): NavItem[] {
  return NAV_ITEMS.filter((item) => !item.permission || can(role, item.permission));
}

function underRoute(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function isNavActive(item: NavItem, pathname: string): boolean {
  if (item.href === "/") return pathname === "/";
  return [item.href, ...(item.match ?? [])].some((href) => underRoute(pathname, href));
}

/** The tab group the current page belongs to, if any. */
export function sectionTabsFor(pathname: string) {
  return SECTION_TABS.find((tabs) => tabs.some((t) => underRoute(pathname, t.href)));
}

/** Bottom-nav subset for small screens: the daily work queues. The full nav is
 *  reachable via the hamburger drawer in the top bar (see TopBar). */
export const MOBILE_NAV: NavItem[] = ["/", "/campaigns", "/candidates", "/outreach", "/replies"]
  .map((href) => NAV_ITEMS.find((n) => n.href === href))
  .filter((n): n is NavItem => Boolean(n));

/** Every page the command search can open: nav entries, their tabs and the
 *  new-campaign flow. */
export const SEARCH_PAGES: { href: string; label: string; description: string; permission?: Permission }[] = [
  { href: NEW_CAMPAIGN_HREF, label: "New campaign", description: "One role or several, from a brief or an email" },
  { href: "/account", label: "My account", description: "Your name, job title, photo, password and AI quota" },
  ...NAV_ITEMS,
  ...SECTION_TABS.flat()
    .filter((tab) => !NAV_ITEMS.some((n) => n.href === tab.href))
    .map((tab) => ({ ...tab, description: NAV_ITEMS.find((n) => n.match?.includes(tab.href))?.label ?? "" })),
];

/** The search pages this role may open. */
export function searchPagesFor(role: Role) {
  return SEARCH_PAGES.filter((page) => !page.permission || can(role, page.permission));
}
