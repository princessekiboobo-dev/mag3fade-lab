// Login uses the browser Supabase client, so render it dynamically instead of
// prerendering at build time.
export const dynamic = "force-dynamic";

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
