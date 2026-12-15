import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  Activity,
  ArrowLeft,
  Banknote,
  Brain,
  Coins,
  GraduationCap,
  Link2,
  Lock,
  Mail,
  Menu,
  PieChart,
  Server,
  Share2,
  Users,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

export const ADMIN_SECTIONS = [
  { id: "overview", label: "Overview", description: "Headline metrics & top creators", icon: Activity },
  { id: "customers", label: "Customers", description: "User search, credits & access", icon: Users },
  { id: "finance", label: "Finance", description: "Payouts, rev share & checkouts", icon: Banknote },
  { id: "growth", label: "Growth & Analytics", description: "Drop-off & onboarding funnels", icon: PieChart },
  { id: "ai-trading", label: "AI & Trading", description: "Prompts, field map, stats & stops", icon: Brain },
  { id: "community", label: "Community", description: "Trades, unresolved & links", icon: Share2 },
  { id: "academy", label: "Academy", description: "YouTube training library", icon: GraduationCap },
  { id: "monetization", label: "Monetization", description: "Scan gate & ad networks", icon: Coins },
  { id: "engagement", label: "Engagement", description: "Reactivation campaigns & deliveries", icon: Mail },
  { id: "referrals", label: "Referrals & Affiliates", description: "Referral tracking & affiliate foundation", icon: Link2 },
  { id: "integrations", label: "Integrations", description: "Payments, Gemini & data feed", icon: Server },
  { id: "system-health", label: "System Health", description: "Services, scanner & storage footprint", icon: Activity },
  { id: "security", label: "Security & Settings", description: "Admin grants & Admin PIN info", icon: Lock },
] as const;

export type AdminSectionId = (typeof ADMIN_SECTIONS)[number]["id"];

export function AdminNavShell({
  activeSection,
  onSelectSection,
  children,
}: {
  activeSection: AdminSectionId;
  onSelectSection: (section: AdminSectionId) => void;
  children: ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const current = ADMIN_SECTIONS.find((s) => s.id === activeSection) ?? ADMIN_SECTIONS[0];

  const handleSelect = (id: AdminSectionId) => {
    onSelectSection(id);
    setDrawerOpen(false);
  };

  return (
    <div className="min-h-screen max-w-full overflow-x-hidden bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/90 backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl items-center gap-2.5 px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3">
          <Link
            to="/"
            aria-label="Back to app"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-border/60 bg-card text-foreground transition-colors hover:border-primary/50 sm:h-9 sm:w-9"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <button
            type="button"
            aria-label="Open navigation menu"
            aria-expanded={drawerOpen}
            aria-controls="admin-mobile-drawer"
            onClick={() => setDrawerOpen((v) => !v)}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-card px-3 text-xs font-semibold text-foreground transition-colors hover:border-primary/50 lg:hidden"
          >
            <Menu className="h-4 w-4 shrink-0 text-primary" />
            <span className="max-w-[110px] truncate sm:max-w-[150px]">{current.label}</span>
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-black">Admin panel</div>
            <div className="truncate text-[10px] uppercase tracking-wider text-muted-foreground">
              {current.label} · {current.description}
            </div>
          </div>
          <span className="ml-auto hidden shrink-0 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-[10px] font-bold text-primary sm:inline-block">
            ADMIN
          </span>
        </div>
      </header>

      {drawerOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div
            role="presentation"
            onClick={() => setDrawerOpen(false)}
            className="fixed inset-0 bg-background/80 backdrop-blur-sm"
          />
          <aside
            id="admin-mobile-drawer"
            aria-label="Mobile admin navigation"
            className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-border/60 bg-card p-4 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-border/60 pb-3">
              <div>
                <div className="text-sm font-black">Admin sections</div>
                <div className="text-[10px] uppercase tracking-widest text-primary">NjikoTrade Ops</div>
              </div>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setDrawerOpen(false)}
                className="grid h-8 w-8 place-items-center rounded-full border border-border/60 bg-background text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav aria-label="Admin navigation drawer links" className="mt-3 flex-1 space-y-1 overflow-y-auto pr-1">
              {ADMIN_SECTIONS.map((s) => {
                const Icon = s.icon;
                const active = activeSection === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => handleSelect(s.id)}
                    className={cn(
                      "flex min-h-[40px] w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors",
                      active
                        ? "border-primary/40 bg-primary/10 text-primary"
                        : "border-transparent text-muted-foreground hover:bg-background/60 hover:text-foreground",
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{s.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      <div className="mx-auto flex w-full max-w-6xl gap-4 px-3 py-4 pb-16 sm:gap-6 sm:px-4 sm:py-5">
        <aside aria-label="Admin sidebar navigation" className="hidden w-60 shrink-0 lg:block">
          <nav
            aria-label="Admin sidebar links"
            className="sticky top-20 space-y-1 rounded-2xl border border-border/60 bg-card p-2"
          >
            {ADMIN_SECTIONS.map((s) => {
              const Icon = s.icon;
              const active = activeSection === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => handleSelect(s.id)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors",
                    active
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-transparent text-muted-foreground hover:bg-background/60 hover:text-foreground",
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{s.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <main className="min-w-0 flex-1 space-y-4">{children}</main>
      </div>
    </div>
  );
}
