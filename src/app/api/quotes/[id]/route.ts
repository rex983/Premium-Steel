import { NextRequest, NextResponse } from "next/server";
import { rejectIfViewingAs } from "@/lib/session/view-as";
import { getActiveIdentity } from "@/lib/session/active-identity";
import { assertQuoteReadable, assertQuoteWritable } from "@/lib/session/authorize-quote";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid, MAX_NOTES, textField } from "@/lib/validators";

const ALLOWED_PATCH_FIELDS = [
  "status",
  "customer_name", "customer_email", "customer_phone",
  "customer_address", "customer_city", "customer_state", "customer_zip",
  "customer_id", "notes", "valid_until",
];

const VALID_STATUS = ["draft", "sent", "accepted", "rejected", "cancelled", "expired"];

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const identity = await getActiveIdentity();
  if (!identity) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("psb_quotes")
    .select("*, region:psb_regions(offices)")
    .eq("id", id)
    .single();

  if (error || !data) {
    return NextResponse.json({ error: "Quote not found" }, { status: 404 });
  }

  const denied = assertQuoteReadable(data, identity);
  if (denied) return denied;

  const { region: _region, ...quote } = data;
  void _region;
  return NextResponse.json({ quote });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const readOnly = await rejectIfViewingAs();
  if (readOnly) return readOnly;
  const identity = await getActiveIdentity();
  if (!identity) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const supabase = createAdminClient();

  const { data: existing } = await supabase
    .from("psb_quotes")
    .select("id, created_by, region:psb_regions(offices)")
    .eq("id", id)
    .single();
  if (!existing) {
    return NextResponse.json({ error: "Quote not found" }, { status: 404 });
  }

  const denied = assertQuoteWritable(existing, identity);
  if (denied) return denied;

  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const update: Record<string, unknown> = {};
  for (const f of ALLOWED_PATCH_FIELDS) {
    if (!(f in body)) continue;
    const raw = body[f];
    if (f === "status") {
      if (typeof raw !== "string" || !VALID_STATUS.includes(raw)) {
        return NextResponse.json({ error: "Invalid status" }, { status: 400 });
      }
      update.status = raw;
    } else if (f === "customer_id") {
      if (raw !== null && !isUuid(raw)) {
        return NextResponse.json({ error: "Invalid customer ID" }, { status: 400 });
      }
      update.customer_id = raw;
    } else if (f === "valid_until") {
      if (raw !== null && (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw))) {
        return NextResponse.json({ error: "Invalid valid_until" }, { status: 400 });
      }
      update.valid_until = raw;
    } else {
      // Text only, within the length limits: these are printed on the PDF.
      const v = textField(raw, f === "notes" ? MAX_NOTES : undefined);
      if (v === undefined) return NextResponse.json({ error: `Invalid ${f}` }, { status: 400 });
      update[f] = v;
    }
  }
  if (Object.keys(update).length === 0) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }
  if (update.status === "sent") {
    update.sent_at = new Date().toISOString();
  }

  const { data, error } = await supabase
    .from("psb_quotes")
    .update(update)
    .eq("id", id)
    .select()
    .single();
  if (error) {
    console.error("Quote update error:", error.message);
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }
  return NextResponse.json({ quote: data });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const readOnly = await rejectIfViewingAs();
  if (readOnly) return readOnly;
  const identity = await getActiveIdentity();
  if (!identity) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const supabase = createAdminClient();
  const { data: existing } = await supabase
    .from("psb_quotes")
    .select("id, created_by, region:psb_regions(offices)")
    .eq("id", id)
    .single();
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const denied = assertQuoteWritable(existing, identity);
  if (denied) return denied;

  const { error } = await supabase.from("psb_quotes").delete().eq("id", id);
  if (error) {
    console.error("Quote delete error:", error.message);
    return NextResponse.json({ error: "Delete failed" }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
