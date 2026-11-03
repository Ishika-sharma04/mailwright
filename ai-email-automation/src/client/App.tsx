/**
 * App.tsx — Route table and access control for the single-page app.
 * Signed-out visitors can only reach public pages; /app/* redirects to /login.
 * (The server enforces authentication on every API call regardless.)
 */
import { useEffect, type ReactNode } from "react";
import { AppShell } from "./components/layout/AppShell";
import { FeedbackProvider, Skeleton } from "./components/ui";
import { AuthProvider, useAuth } from "./lib/auth";
import { matchPath, navigate, RouteContext, usePath } from "./lib/router";
import { Landing } from "./pages/public/Landing";
import { Features } from "./pages/public/Features";
import { Login, Register } from "./pages/public/Auth";
import { Privacy, Terms } from "./pages/public/Legal";
import { Dashboard } from "./pages/app/Dashboard";
import { Contacts } from "./pages/app/Contacts";
import { ContactDetail } from "./pages/app/ContactDetail";
import { Templates } from "./pages/app/Templates";
import { CampaignWizard } from "./pages/app/CampaignWizard";
import { CampaignReview } from "./pages/app/CampaignReview";
import { CampaignDetail } from "./pages/app/CampaignDetail";
import { CampaignHistory } from "./pages/app/CampaignHistory";
import { Automations } from "./pages/app/Automations";
import { AnalyticsPage } from "./pages/app/Analytics";
import { Senders } from "./pages/app/Senders";
import { IntegrationsPage } from "./pages/app/Integrations";
import { TryPage } from "./pages/public/Try";
import { SettingsPage } from "./pages/app/Settings";
import { AdminPage } from "./pages/app/Admin";

// One entry per page.
//  auth:      page requires sign-in (wrapped in the sidebar layout)
//  guestOnly: page is only for signed-out visitors (login/register)
//  title:     shown in the browser tab
//  admin:     page is only for admins (others see "not found"; the API refuses them with 403 anyway)
interface RouteDef { path: string; page: () => ReactNode; auth?: boolean; guestOnly?: boolean; admin?: boolean; title: string }
// The route table. Order matters: the first matching pattern wins, which is why
// "/app/campaigns/new" comes before "/app/campaigns/:id".
const ROUTES: RouteDef[] = [
  { path: "/", page: () => <Landing />, title: "Personalised email campaigns" },
  { path: "/features", page: () => <Features />, title: "Features" },
  { path: "/try", page: () => <TryPage />, title: "Try it" },
  { path: "/login", page: () => <Login />, guestOnly: true, title: "Sign in" },
  { path: "/register", page: () => <Register />, guestOnly: true, title: "Create account" },
  { path: "/privacy", page: () => <Privacy />, title: "Privacy policy" },
  { path: "/terms", page: () => <Terms />, title: "Terms of service" },
  { path: "/app", page: () => <Dashboard />, auth: true, title: "Dashboard" },
  { path: "/app/contacts", page: () => <Contacts />, auth: true, title: "Contacts" },
  { path: "/app/contacts/:id", page: () => <ContactDetail />, auth: true, title: "Contact" },
  { path: "/app/templates", page: () => <Templates />, auth: true, title: "Templates" },
  { path: "/app/campaigns", page: () => <CampaignHistory />, auth: true, title: "Campaigns" },
  { path: "/app/campaigns/new", page: () => <CampaignWizard />, auth: true, title: "New campaign" },
  { path: "/app/campaigns/:id", page: () => <CampaignDetail />, auth: true, title: "Campaign" },
  { path: "/app/campaigns/:id/review", page: () => <CampaignReview />, auth: true, title: "Review drafts" },
  { path: "/app/automations", page: () => <Automations />, auth: true, title: "Follow-ups" },
  { path: "/app/analytics", page: () => <AnalyticsPage />, auth: true, title: "Analytics" },
  { path: "/app/senders", page: () => <Senders />, auth: true, title: "Sender accounts" },
  { path: "/app/integrations", page: () => <IntegrationsPage />, auth: true, admin: true, title: "Integrations" },
  { path: "/app/settings", page: () => <SettingsPage />, auth: true, title: "Settings" },
  { path: "/app/admin", page: () => <AdminPage />, auth: true, admin: true, title: "Admin" },
];

function Routes() {
  const { pathname, search } = usePath();
  const { user, ready } = useAuth();
  let match: { route: RouteDef; params: Record<string, string> } | null = null;
  // Find the route that matches the current URL and extract its :params.
  for (const route of ROUTES) {
    const params = matchPath(route.path, pathname);
    // Admin pages are treated as "not found" for everyone else.
    if (params && (!route.admin || user?.role === "admin")) { match = { route, params }; break; }
  }
  useEffect(() => {
    if (!ready || !match) return;
    // Redirects run after render (inside an effect). This is only for convenience — the
    // server rejects every API call without a valid session regardless of what the browser does.
    if (match.route.auth && !user) navigate(`/login`, true);
    if (match.route.guestOnly && user) navigate("/app", true);
  }, [ready, user, match]);
  useEffect(() => { document.title = `${match?.route.title ?? "Not found"} · Mailwright`; }, [match]);

  // Until /api/auth/me answers we don't know if the user is signed in, so show a skeleton.
  if (!ready) return <div className="content"><Skeleton /></div>;
  if (!match) {
    return (
      <div className="auth-wrap"><div className="panel auth-card stack"><h1>Page not found</h1><p className="muted">This address does not exist.</p><a className="btn btn-primary" href={user ? "/app" : "/"}>Go home</a></div></div>
    );
  }
  if (match.route.auth && !user) return null;
  // Pages read params/query through useRoute() instead of parsing the URL themselves.
  const ctx = { params: match.params, query: new URLSearchParams(search), pathname };
  const page = <RouteContext.Provider value={ctx}>{match.route.page()}</RouteContext.Provider>;
  // key on pathname so pages remount (and reload their data) when the URL changes.
  // .page-enter gives every navigation a short fade-up (disabled under reduced motion).
  return match.route.auth ? <AppShell><div key={pathname} className="page-enter">{page}</div></AppShell> : <div key={pathname} className="page-enter">{page}</div>;
}

export function App() {
  return (
    <AuthProvider>
      <FeedbackProvider>
        <Routes />
      </FeedbackProvider>
    </AuthProvider>
  );
}
