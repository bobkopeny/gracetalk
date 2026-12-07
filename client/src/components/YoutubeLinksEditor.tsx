import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { Youtube, Loader2 } from "lucide-react";

type VideoLink = { topic: string; title: string; url: string };
const toText = (links: VideoLink[]) => links.map(l => `${l.topic} | ${l.title} | ${l.url}`).join("\n");

/** Owner-only editor for the approved YouTube videos shown on feedback pages. */
export function YoutubeLinksEditor() {
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/admin/youtube-links", { credentials: "include" })
      .then(r => (r.ok ? r.json() : []))
      .then((links: VideoLink[]) => setText(toText(links)))
      .finally(() => setLoading(false));
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch("/api/admin/youtube-links", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ text }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message ?? "Could not save");
      setText(toText(data.links));
      toast({ title: `Saved ${data.links.length} approved video${data.links.length === 1 ? "" : "s"}` });
    } catch (err: any) {
      toast({ title: err?.message ?? "Could not save", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-card border border-border rounded-2xl p-5 space-y-3">
      <div className="flex items-center gap-2 font-semibold">
        <Youtube className="w-5 h-5 text-red-600" /> Approved YouTube videos
      </div>
      <p className="text-sm text-muted-foreground">
        One video per line: <code>topic | title | link</code>. The feedback page shows a video only when its topic
        matches one of the person's "ways to improve." Leave empty to show no videos.
      </p>
      {loading ? (
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      ) : (
        <Textarea value={text} onChange={(e) => setText(e.target.value)} className="min-h-[140px] font-mono text-xs"
          placeholder={"Answering the problem of evil | Why does God allow suffering? | https://www.youtube.com/watch?v=...\nListening with empathy | How to listen well | https://youtu.be/..."} />
      )}
      <Button onClick={save} disabled={saving || loading} size="sm">
        {saving ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
        Save videos
      </Button>
    </div>
  );
}
