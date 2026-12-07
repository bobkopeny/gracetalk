import type { ReactNode } from "react";
import { Link } from "wouter";
import { Shield, ArrowLeft } from "lucide-react";
import { SiteFooter } from "@/components/SiteFooter";

export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-background flex flex-col">
      <header className="border-b border-border/40">
        <div className="max-w-3xl mx-auto px-4 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2">
            <Shield className="w-6 h-6 text-primary" />
            <span className="font-display font-bold text-xl text-primary">GraceTalk</span>
          </Link>
          <button
            onClick={() => (window.history.length > 1 ? window.history.back() : (window.location.href = "/"))}
            className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="w-4 h-4" /> Back
          </button>
        </div>
      </header>
      <main className="flex-1">
        <article className="max-w-3xl mx-auto px-4 py-10 text-foreground leading-relaxed [&_h2]:text-lg [&_h2]:font-bold [&_h2]:mt-8 [&_h2]:mb-2 [&_p]:mb-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ul]:mb-3 [&_li]:mb-1.5 [&_a]:text-primary [&_a]:underline">
          <h1 className="text-3xl font-display font-bold mb-1">{title}</h1>
          <p className="text-sm text-muted-foreground mb-8">Last updated {updated}</p>
          {children}
        </article>
      </main>
      <SiteFooter />
    </div>
  );
}
