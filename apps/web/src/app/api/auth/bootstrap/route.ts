import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * First-run owner bootstrap. Works only while the Supabase project has zero
 * auth users. Once an owner exists, both GET and POST refuse to create users.
 */
export async function GET() {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
    if (error) {
      console.error("bootstrap check failed", error.message);
      return NextResponse.json({ error: "bootstrap_check_failed" }, { status: 500 });
    }
    return NextResponse.json({ needsBootstrap: (data.users?.length ?? 0) === 0 });
  } catch (error) {
    console.error("bootstrap check error", error);
    return NextResponse.json({ error: "bootstrap_unavailable" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body?.password === "string" ? body.password : "";

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return NextResponse.json({ error: "Enter a valid email address." }, { status: 422 });
    }
    if (password.length < 10 || password.length > 200) {
      return NextResponse.json({ error: "Password must be between 10 and 200 characters." }, { status: 422 });
    }

    const admin = createAdminClient();
    const { data: list, error: listError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
    if (listError) {
      console.error("bootstrap list failed", listError.message);
      return NextResponse.json({ error: "Could not verify owner state." }, { status: 500 });
    }
    if ((list.users?.length ?? 0) > 0) {
      return NextResponse.json(
        { error: "Owner account already exists. Sign in instead." },
        { status: 403 },
      );
    }

    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { role: "owner", product: "mag3lab" },
    });
    if (createError || !created.user) {
      console.error("bootstrap create failed", createError?.message);
      return NextResponse.json({ error: createError?.message ?? "Could not create owner account." }, { status: 400 });
    }

    return NextResponse.json({ ok: true, user_id: created.user.id });
  } catch (error) {
    console.error("bootstrap error", error);
    return NextResponse.json({ error: "First-run setup is unavailable." }, { status: 500 });
  }
}
