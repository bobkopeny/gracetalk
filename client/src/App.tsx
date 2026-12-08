import { Switch, Route } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuth } from "@/hooks/use-auth";
import { Loader2 } from "lucide-react";

import Landing from "@/pages/Landing";
import Login from "@/pages/Login";
import Register from "@/pages/Register";
import GuestChat from "@/pages/GuestChat";
import Dashboard from "@/pages/Dashboard";
import ChatSession from "@/pages/ChatSession";
import Personas from "@/pages/Personas";
import Premium from "@/pages/Premium";
import FeedbackPage from "@/pages/FeedbackPage";
import History from "@/pages/History";
import Training from "@/pages/Training";
import MyStats from "@/pages/MyStats";
import AdminDashboard from "@/pages/AdminDashboard";
import TranscriptPage from "@/pages/TranscriptPage";
import NotFound from "@/pages/not-found";
import Privacy from "@/pages/Privacy";
import Terms from "@/pages/Terms";
import ForgotPassword from "@/pages/ForgotPassword";
import ResetPassword from "@/pages/ResetPassword";
import { TrialGate } from "@/components/TrialGate";

function ProtectedRoute({ component: Component }: { component: React.ComponentType }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="w-10 h-10 text-primary animate-spin" />
      </div>
    );
  }

  if (!user) {
    // Redirect logic handled by useAuth or the page itself usually, 
    // but for safety we render Landing if not authed.
    return <Landing />;
  }

  return (
    <>
      <Component />
      <TrialGate />
    </>
  );
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={Landing} />
      <Route path="/login" component={Login} />
      <Route path="/register" component={Register} />
      <Route path="/privacy" component={Privacy} />
      <Route path="/terms" component={Terms} />
      <Route path="/forgot-password" component={ForgotPassword} />
      <Route path="/reset-password" component={ResetPassword} />
      <Route path="/demo/:personaId" component={GuestChat} />
      <Route path="/dashboard">
        <ProtectedRoute component={Dashboard} />
      </Route>
      <Route path="/personas">
        <ProtectedRoute component={Personas} />
      </Route>
      <Route path="/history">
        <ProtectedRoute component={History} />
      </Route>
      <Route path="/chat/:id">
        <ProtectedRoute component={ChatSession} />
      </Route>
      <Route path="/feedback/:id">
        <ProtectedRoute component={FeedbackPage} />
      </Route>
      <Route path="/transcript/:id">
        <ProtectedRoute component={TranscriptPage} />
      </Route>
      <Route path="/training">
        <ProtectedRoute component={Training} />
      </Route>
      <Route path="/my-stats">
        <ProtectedRoute component={MyStats} />
      </Route>
      <Route path="/premium">
        <ProtectedRoute component={Premium} />
      </Route>
      <Route path="/admin">
        <ProtectedRoute component={AdminDashboard} />
      </Route>
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Router />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
