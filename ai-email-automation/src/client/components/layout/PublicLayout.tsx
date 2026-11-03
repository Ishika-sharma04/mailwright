/** PublicLayout.tsx — Header and footer for the marketing and legal pages. */
import type { ReactNode } from "react";
import { useAuth } from "../../lib/auth";
import { BrandMark } from "../ui";
import { ThemeToggle } from "../ThemeToggle";
import { Link } from "../../lib/router";

export function PublicLayout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return (
    <div>
      <nav className="public-nav" aria-label="Site">
        <Link to="/" className="brand" style={{ padding: 0 }}><BrandMark />Mailwright</Link>
        <div className="public-links">
          <Link to="/features" className="plain">Features</Link>
          <a href="/#how" className="plain">How it works</a>
          <Link to="/try" className="plain">Try it</Link>
          <Link to="/privacy" className="plain">Privacy</Link>
        </div>
        <div className="public-cta">
          <ThemeToggle />
          {user ? (
            <Link to="/app" className="btn btn-ink">Open app</Link>
          ) : (
            <>
              <Link to="/login" className="btn btn-outline">Sign in</Link>
              <Link to="/register" className="btn btn-ink">Sign up</Link>
            </>
          )}
        </div>
      </nav>
      <main>{children}</main>
      <footer className="footer">
        <span>Mailwright — personalised email, reviewed by you.</span>
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
        <Link to="/features">Features</Link>
      </footer>
    </div>
  );
}
