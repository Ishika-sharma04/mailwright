/**
 * AppShell.tsx — Layout for signed-in pages: sidebar navigation, top bar with
 * the AI/sending mode indicator, and the page content.
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  LuChartBar, LuFileText, LuHistory, LuLayoutDashboard, LuLogOut, LuMenu, LuPlug, LuSend, LuSettings, LuUsers, LuWorkflow, LuMailCheck, LuShieldCheck,
} from "react-icons/lu";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { Link, navigate, usePath } from "../../lib/router";
import type { AiStatus } from "../../lib/types";
import { applyPalette, PALETTES, savedPalette, type PaletteId } from "../../lib/palette";
import { BrandMark, Button, SimulatedBadge } from "../ui";
import { ThemeToggle } from "../ThemeToggle";

// Sidebar navigation, grouped. `exact` means the link is only highlighted on that exact path.
const NAV: { group: string; items: { to: string; label: string; icon: ReactNode; exact?: boolean }[] }[] = [
  {
    group: "Workspace",
    items: [
      { to: "/app", label: "Dashboard", icon: <LuLayoutDashboard />, exact: true },
      { to: "/app/campaigns/new", label: "New campaign", icon: <LuSend />, exact: true },
      { to: "/app/campaigns", label: "Campaigns", icon: <LuHistory /> },
      { to: "/app/contacts", label: "Contacts", icon: <LuUsers /> },
      { to: "/app/templates", label: "Templates", icon: <LuFileText /> },
    ],
  },
  {
    group: "Automate",
    items: [
      { to: "/app/automations", label: "Follow-ups", icon: <LuWorkflow /> },
      { to: "/app/analytics", label: "Analytics", icon: <LuChartBar /> },
    ],
  },
  {
    group: "Setup",
    items: [
      { to: "/app/senders", label: "Sender accounts", icon: <LuMailCheck /> },
      { to: "/app/settings", label: "Settings", icon: <LuSettings /> },
    ],
  },
];

// Decide which sidebar link is highlighted. "Campaigns" stays highlighted on any campaign page
// except "New campaign", which has its own link.
function isActive(path: string, to: string, exact?: boolean) {
  if (exact) return path === to;
  if (to === "/app/campaigns") return path.startsWith("/app/campaigns") && path !== "/app/campaigns/new";
  return path === to || path.startsWith(to + "/");
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const { pathname } = usePath();
  const [open, setOpen] = useState(false);
  const [ai, setAi] = useState<AiStatus | null>(null);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    api.get<AiStatus>("/api/ai/status").then(setAi).catch(() => setAi(null));
  }, []);

  return (
    <div className="shell">
      <nav className={`sidebar ${open ? "open" : ""}`} aria-label="Main">
        <Link to="/app" className="brand"><BrandMark />Mailwright</Link>
        {/* Admins get one extra group. Hiding it is cosmetic: the server enforces the role. */}
        {[...NAV, ...(user?.role === "admin" ? [{ group: "Admin", items: [{ to: "/app/admin", label: "Admin dashboard", icon: <LuShieldCheck />, exact: false }, { to: "/app/integrations", label: "Integrations", icon: <LuPlug />, exact: false }] }] : [])].map((g) => (
          <div key={g.group}>
            <div className="nav-group">{g.group}</div>
            {g.items.map((item) => (
              <Link key={item.to} to={item.to} className={`nav-link ${isActive(pathname, item.to, item.exact) ? "active" : ""}`} aria-current={isActive(pathname, item.to, item.exact) ? "page" : undefined}>
                {item.icon}
                {item.label}
              </Link>
            ))}
          </div>
        ))}
        <div className="sidebar-foot">
          <div style={{ color: "var(--ink)", fontWeight: 600 }}>{user?.name}{user?.role === "admin" && <span className="badge badge-accent" style={{ marginLeft: 6 }}>Admin</span>}</div>
          <div style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{user?.email}</div>
        </div>
      </nav>
      <div className="main">
        <header className="topbar">
          <Button className="menu-btn btn-icon" variant="ghost" aria-label="Open menu" onClick={() => setOpen(true)}><LuMenu /></Button>
          {/* Only the admin needs to know which AI engine is running (and can change it). */}
          {user?.role === "admin" && ai?.simulated && <Link to="/app/admin" className="plain-link" title="Add an AI key in Admin → System health"><SimulatedBadge label="Basic AI — add a key" /></Link>}
          {user?.role === "admin" && ai && !ai.simulated && <span className="badge badge-ok">AI: {ai.label}</span>}
          <span className="spacer" />
          <PalettePicker />
          <ThemeToggle />
          <Button size="sm" variant="ghost" icon={<LuLogOut />} onClick={async () => { await logout(); navigate("/login"); }}>Sign out</Button>
        </header>
        <main className="content" id="main">{children}</main>
      </div>
    </div>
  );
}

/** Three colour palettes to choose from; the choice is remembered in this browser. */
function PalettePicker() {
  const [current, setCurrent] = useState<PaletteId>(savedPalette);
  const pick = (id: PaletteId) => {
    applyPalette(id);
    setCurrent(id);
  };
  return (
    <div className="palette-picker" role="radiogroup" aria-label="Colour palette">
      {PALETTES.map((p) => (
        <button
          key={p.id}
          type="button"
          role="radio"
          aria-checked={current === p.id}
          aria-label={p.label}
          title={p.label}
          className="palette-swatch"
          style={{ background: `linear-gradient(135deg, ${p.swatch[0]} 50%, ${p.swatch[1]} 50%)` }}
          onClick={() => pick(p.id)}
        />
      ))}
    </div>
  );
}
