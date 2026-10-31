/** PublicLayout.tsx — Header and footer for the marketing and legal pages. */
import type { ReactNode } from "react";
import { useAuth } from "../../lib/auth";
import { BrandMark } from "../ui";
import { Link } from "../../lib/router";

export function PublicLayout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return (
    <div>
      <nav className="public-nav" aria-label="Site">
        <Link to="/" className="brand" style={{ padding: 0 }}><BrandMark />Mailwright</Link>
        <span className="spacer" />
        <Link to="/features" className="plain">Features</Link>
        {user ? (
          <Link to="/app" className="btn btn-primary">Open app</Link>
        ) : (
          <>
            <Link to="/login" className="plain">Sign in</Link>
            <Link to="/register" className="btn btn-primary">Create account</Link>
          </>
        )}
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
