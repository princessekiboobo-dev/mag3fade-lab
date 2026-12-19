import { AppProvider } from "@/components/providers";
import { AppShell } from "@/components/app-shell";

// Every application page is authenticated, account-scoped and rendered in the
// browser against Supabase. Keep this segment dynamic so `next build` never
// tries to prerender owner data or needs runtime public env values.
export const dynamic = "force-dynamic";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppProvider>
      <AppShell>{children}</AppShell>
    </AppProvider>
  );
}
