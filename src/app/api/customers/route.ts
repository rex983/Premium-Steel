import { NextRequest, NextResponse } from "next/server";
import { rejectIfViewingAs } from "@/lib/session/view-as";
import { getActiveIdentity } from "@/lib/session/active-identity";
import { createAdminClient } from "@/lib/supabase/admin";
import { MAX_NOTES, sanitizeSearchInput, textField, validProfileId } from "@/lib/validators";

export async function GET(req: NextRequest) {
  const identity = await getActiveIdentity();
  if (!identity) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const supabase = createAdminClient();
  const search = req.nextUrl.searchParams.get("search");

  let q = supabase
    .from("psb_customers")
    .select("id, name, email, phone, address, city, state, zip")
    .order("name");

  if (search) {
    const s = sanitizeSearchInput(search);
    if (s) q = q.or(`name.ilike.%${s}%,email.ilike.%${s}%,phone.ilike.%${s}%`);
  }

  const { data, error } = await q.limit(200);
  if (error) {
    console.error("Customer list error:", error.message);
    return NextResponse.json({ error: "Failed to load customers" }, { status: 500 });
  }
  return NextResponse.json({ customers: data });
}

export async function POST(req: NextRequest) {
  const readOnly = await rejectIfViewingAs();
  if (readOnly) return readOnly;
  const identity = await getActiveIdentity();
  if (!identity) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const name = textField(body.name);
  if (!name) {
    return NextResponse.json({ error: "Name required" }, { status: 400 });
  }
  const fields = {
    email: textField(body.email),
    phone: textField(body.phone),
    address: textField(body.address),
    city: textField(body.city),
    state: textField(body.state),
    zip: textField(body.zip),
    notes: textField(body.notes, MAX_NOTES),
  };
  // Text only, within the length limits (textField returns undefined otherwise).
  if (Object.values(fields).some((v) => v === undefined)) {
    return NextResponse.json({ error: "Invalid customer details" }, { status: 400 });
  }

  const validUuid = validProfileId(identity.profileId);

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("psb_customers")
    .insert({
      name,
      ...fields,
      created_by: validUuid,
    })
    .select()
    .single();
  if (error) {
    console.error("Customer create error:", error.message);
    return NextResponse.json({ error: "Create failed" }, { status: 500 });
  }
  return NextResponse.json({ customer: data });
}
