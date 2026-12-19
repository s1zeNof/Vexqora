import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

const DEFAULT_SUPABASE_URL = "https://dhmqambeoglrmdbtjrrt.supabase.co";
const DEFAULT_SUPABASE_ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRobXFhbWJlb2dscm1kYnRqcnJ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI1NjE1ODEsImV4cCI6MjEwODEzNzU4MX0.0pt57Ke9KgRvbb9bAON0KvUIj38N1BwglJaLrofrRnk";

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON;

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (values) => {
        values.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        values.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      }
    }
  });

  const code = request.nextUrl.searchParams.get("code");
  if (code && request.nextUrl.pathname === "/") {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      const redirectUrl = new URL("/dashboard/chat", request.url);
      return NextResponse.redirect(redirectUrl, {
        headers: response.headers
      });
    }
  }

  const { data: { user } } = await supabase.auth.getUser();
  const owner = process.env.RADAR_OWNER_ID?.toLowerCase();
  if (owner && user?.id !== owner) {
    if (request.nextUrl.pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Private workspace" }, { status: user ? 403 : 401 });
    }
    if (request.nextUrl.pathname.startsWith("/dashboard")) {
      return NextResponse.redirect(new URL(user ? "/login?error=Private+workspace" : "/login", request.url));
    }
  }
  return response;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
