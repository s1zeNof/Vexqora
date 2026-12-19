import { notFound } from "next/navigation";
import { createSupabaseServerClient } from "../../../lib/supabase/server";
import { SignalRadar } from "./signal-radar";
import "./radar.css";

export default async function RadarPage() {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || user.id !== process.env.RADAR_OWNER_ID?.toLowerCase()) notFound();
  return <SignalRadar />;
}
