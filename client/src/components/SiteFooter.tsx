import { Link } from "wouter";

export function SiteFooter() {
  return (
    <footer className="py-8 bg-card border-t border-border">
      <div className="max-w-7xl mx-auto px-4 text-center text-sm text-muted-foreground space-y-2">
        <div className="flex items-center justify-center gap-4">
          <Link href="/privacy" className="hover:text-foreground hover:underline">Privacy Policy</Link>
          <span aria-hidden="true">·</span>
          <Link href="/terms" className="hover:text-foreground hover:underline">Terms of Use</Link>
        </div>
        <p>&copy; {new Date().getFullYear()} GraceTalk. Soli Deo Gloria.</p>
      </div>
    </footer>
  );
}
