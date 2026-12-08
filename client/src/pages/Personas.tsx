import { usePersonas, useDeletePersona, useCreatePersona } from "@/hooks/use-personas";
import { useCreateConversation, useUserProgress } from "@/hooks/use-conversations";
import { Navigation, MobileHeader, MobileNav } from "@/components/Navigation";
import { PersonaCard } from "@/components/PersonaCard";
import { CreatePersonaDialog } from "@/components/CreatePersonaDialog";
import { Loader2 } from "lucide-react";
import { useLocation } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { useState } from "react";
import { Link } from "wouter";
import { Crown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useBilling } from "@/hooks/use-billing";

export default function Personas() {
  const { data: personas, isLoading } = usePersonas();
  const { data: progress } = useUserProgress();
  const createConversation = useCreateConversation();
  const deletePersona = useDeletePersona();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const { data: billing } = useBilling();

  const progressMap = Object.fromEntries((progress ?? []).map(p => [p.personaId, p]));

  const levelPassed = (level: number) =>
    (personas ?? []).some(p => (p.difficulty ?? 3) === level && progressMap[p.id]?.passed);

  const unlockedLevel = (() => {
    for (let lvl = 5; lvl >= 1; lvl--) {
      if (levelPassed(lvl)) return Math.min(5, lvl + 1);
    }
    return 1;
  })();

  const handleStartChat = (personaId: number) => {
    createConversation.mutate(personaId, {
      onSuccess: (data) => setLocation(`/chat/${data.id}`),
    });
  };

  const handleDelete = () => {
    if (deleteId) {
      deletePersona.mutate(deleteId, {
        onSuccess: () => {
          setDeleteId(null);
          toast({ title: "Persona deleted" });
        }
      });
    }
  };

  return (
    <div className="min-h-screen bg-muted/20 pb-20 md:pb-0">
      <Navigation />
      <MobileHeader />

      <main className="md:pl-64">
        <div className="max-w-6xl mx-auto p-4 sm:p-6 lg:p-8 animate-in">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-8 gap-4">
            <div>
              <h1 className="text-3xl font-display font-bold text-foreground">My Personas</h1>
              <p className="text-muted-foreground mt-1">Manage the profiles you practice with.</p>
            </div>
            <CreatePersonaDialog />
          </div>

          {billing && !billing.premium && (
            <div className="mb-8 rounded-xl border border-amber-200 bg-amber-50 p-5 flex flex-col sm:flex-row sm:items-center gap-4">
              <Crown className="w-8 h-8 text-amber-600 shrink-0" />
              <div className="flex-1">
                <p className="font-semibold text-amber-900">GraceTalk Premium</p>
                <p className="text-sm text-amber-900/80">
                  Practice witnessing to a Catholic, Jewish, Latter-day Saint, Jehovah's Witness or Muslim friend, and create personas of the people you want to reach.
                </p>
              </div>
              <Link href="/premium"><Button className="shrink-0">See Premium</Button></Link>
            </div>
          )}

          {isLoading ? (
            <div className="flex items-center justify-center h-64">
              <Loader2 className="w-8 h-8 text-primary animate-spin" />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {personas?.map((persona) => {
                const level = persona.difficulty ?? 3;
                const isDefault = ["The Open Heart","The Spiritual Agnostic","The Professional","Hurt by the Church","The Skeptical Atheist"].includes(persona.name);
                const locked = isDefault && level > unlockedLevel;
                const premiumLocked = !!(persona as any).locked;
                return (
                  <PersonaCard
                    key={persona.id}
                    persona={persona}
                    onStartChat={handleStartChat}
                    onDelete={setDeleteId}
                    progress={progressMap[persona.id]}
                    locked={locked}
                    unlocksAtLevel={locked ? level : undefined}
                    premiumLocked={premiumLocked}
                    isPremium={!!(persona as any).premium}
                  />
                );
              })}
            </div>
          )}

          {!isLoading && personas?.length === 0 && (
            <div className="text-center py-20 bg-card rounded-xl border border-dashed border-border">
              <p className="text-muted-foreground mb-4">You don't have any personas yet.</p>
              <CreatePersonaDialog />
            </div>
          )}
        </div>
      </main>
      
      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Are you sure?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete this persona. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      
      <MobileNav />
    </div>
  );
}
