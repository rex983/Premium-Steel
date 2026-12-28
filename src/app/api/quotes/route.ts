import { NextRequest, NextResponse } from "next/server";
import { rejectIfViewingAs } from "@/lib/session/view-as";
import { isOwnQuotesOnly } from "@/lib/launcher/roles";
import { getActiveIdentity } from "@/lib/session/active-identity";
import { createAdminClient } from "@/lib/supabase/admin";
import { getCurrentPricingData } from "@/lib/pricing-data-cache";
import { priceBuilding } from "@/lib/pricing/engine";
import type { BuildingConfig } from "@/lib/pricing/types";
import type { PSBPricingMatrices } from "@/types/pricing";
import { isUuid, MAX_NOTES, sanitizeSearchInput, textField, validProfileId } from "@/lib/validators";
import { accessibleRegionIds, canSessionAccessRegionId } from "@/lib/region-access";

/** Largest calculator config (as JSON) stored with a quote. */
const MAX_CONFIG_JSON = 50_000;

export async function GET(req: NextRequest) {
  const identity = await getActiveIdentity();
  if (!identity) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = createAdminClient();
  const { role, profileId, office } = identity;
  const url = req.nextUrl;
  const status = url.searchParams.get("status");
  const search = url.searchParams.get("search");

  const regionScope = await accessibleRegionIds(role, office);
  if (regionScope !== "all" && regionScope.length === 0) {
    return NextResponse.json({ quotes: [] });
  }

  let query = supabase
    .from("psb_quotes")
    .select(
      "id, quote_number, status, customer_name, customer_state, subtotal, total, balance_due, created_at, updated_at, region_id, created_by"
    )
    .order("created_at", { ascending: false })
    .limit(200);

  if (regionScope !== "all") {
    query = query.in("region_id", regionScope);
  }

  if (isOwnQuotesOnly(role)) {
    query = query.eq("created_by", profileId);
  }

  if (status && status !== "all") {
    query = query.eq("status", status);
  }
  if (search) {
    const s = sanitizeSearchInput(search);
    if (s) {
      query = query.or(`quote_number.ilike.%${s}%,customer_name.ilike.%${s}%`);
    }
  }

  const { data, error } = await query;
  if (error) {
    console.error("Quotes list error:", error.message);
    return NextResponse.json({ error: "Failed to load quotes" }, { status: 500 });
  }
  return NextResponse.json({ quotes: data });
}

export async function POST(req: NextRequest) {
  const readOnly = await rejectIfViewingAs();
  if (readOnly) return readOnly;
  const identity = await getActiveIdentity();
  if (!identity) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) ?? {};
  const {
    regionId,
    config,
    customer: rawCustomer,
    customerId,
    notes: rawNotes,
  } = body as {
    regionId: string;
    config: BuildingConfig;
    customer?: {
      name?: string; email?: string; phone?: string;
      address?: string; city?: string; state?: string; zip?: string;
    };
    customerId?: string;
    notes?: string;
  };

  if (!regionId || !config) {
    return NextResponse.json({ error: "regionId and config are required" }, { status: 400 });
  }
  if (!isUuid(regionId)) {
    return NextResponse.json({ error: "Invalid region ID" }, { status: 400 });
  }
  // The config is stored with the quote: an object of calculator inputs, not
  // an arbitrary blob.
  if (typeof config !== "object" || Array.isArray(config) || JSON.stringify(config).length > MAX_CONFIG_JSON) {
    return NextResponse.json({ error: "Invalid config" }, { status: 400 });
  }
  // Customer details and notes are stored and printed on the PDF: text only,
  // within the length limits.
  const notes = textField(rawNotes, MAX_NOTES);
  const rc = (rawCustomer && typeof rawCustomer === "object" ? rawCustomer : {}) as Record<string, unknown>;
  const customer = {
    name: textField(rc.name),
    email: textField(rc.email),
    phone: textField(rc.phone),
    address: textField(rc.address),
    city: textField(rc.city),
    state: textField(rc.state),
    zip: textField(rc.zip),
  };
  if (notes === undefined || Object.values(customer).some((v) => v === undefined)) {
    return NextResponse.json({ error: "Invalid customer details or notes" }, { status: 400 });
  }

  if (!(await canSessionAccessRegionId(identity.role, identity.office, regionId))) {
    return NextResponse.json({ error: "Region not available" }, { status: 403 });
  }

  // Bound checks
  if (typeof config.width !== "number" || config.width < 12 || config.width > 60) {
    return NextResponse.json({ error: "Invalid width" }, { status: 400 });
  }
  if (typeof config.length !== "number" || config.length < 20 || config.length > 200) {
    return NextResponse.json({ error: "Invalid length" }, { status: 400 });
  }
  if (typeof config.height !== "number" || config.height < 6 || config.height > 20) {
    return NextResponse.json({ error: "Invalid height" }, { status: 400 });
  }

  // Rates the rep can set (discount, tax, deposit) are fractions: never
  // negative, never above 100%, never a non-number.
  const rates = config as unknown as Record<string, unknown>;
  for (const key of ["manualDiscount", "taxPct", "depositPct", "additionalDepositPct"]) {
    const v = rates[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) {
      return NextResponse.json({ error: `Invalid ${key}` }, { status: 400 });
    }
  }

  const supabase = createAdminClient();

  // Fetch current pricing snapshot
  const pricingRow = await getCurrentPricingData(regionId).catch(() => null);

  if (!pricingRow) {
    return NextResponse.json({ error: "No pricing data for this region" }, { status: 400 });
  }

  // Server-side recompute
  let result: ReturnType<typeof priceBuilding>;
  try {
    result = priceBuilding(config, pricingRow.matrices as PSBPricingMatrices);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("Quote pricing error:", msg);
    return NextResponse.json({ error: `Pricing failed: ${msg}` }, { status: 500 });
  }

  const validUuid = validProfileId(identity.profileId);

  const { data: quoteNum, error: qnErr } = await supabase.rpc("next_psb_quote_number");
  if (qnErr) {
    return NextResponse.json({ error: "Failed to generate quote number" }, { status: 500 });
  }

  // 30 days from today in Eastern time, as a date ("YYYY-MM-DD"). On the
  // server (UTC) toISOString() after 7–8 PM Eastern was already tomorrow.
  const validUntil = new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" })}T12:00:00Z`);
  validUntil.setUTCDate(validUntil.getUTCDate() + 30);

  // Resolve customer
  let resolvedCustomerId: string | null = customerId || null;
  let customerSnapshot: Record<string, string | null | undefined> = customer;

  if (resolvedCustomerId) {
    if (!isUuid(resolvedCustomerId)) {
      return NextResponse.json({ error: "Invalid customer ID" }, { status: 400 });
    }
    const { data: cust, error: custFetchErr } = await supabase
      .from("psb_customers")
      .select("name, email, phone, address, city, state, zip")
      .eq("id", resolvedCustomerId)
      .single();
    if (custFetchErr || !cust) {
      return NextResponse.json({ error: "Customer not found" }, { status: 404 });
    }
    customerSnapshot = cust;
  } else if (customer.name) {
    const { data: newCust, error: custErr } = await supabase
      .from("psb_customers")
      .insert({
        name: customer.name,
        email: customer.email ?? null,
        phone: customer.phone ?? null,
        address: customer.address ?? null,
        city: customer.city ?? null,
        state: customer.state ?? null,
        zip: customer.zip ?? null,
        created_by: validUuid,
      })
      .select("id")
      .single();
    if (custErr || !newCust) {
      console.error("Auto-create customer error:", custErr?.message);
    } else {
      resolvedCustomerId = newCust.id;
    }
  }

  const { data: quote, error: insertError } = await supabase
    .from("psb_quotes")
    .insert({
      quote_number: quoteNum,
      region_id: regionId,
      pricing_data_id: pricingRow.id,
      customer_id: resolvedCustomerId,
      created_by: validUuid,
      status: "draft",
      customer_name: customerSnapshot.name ?? null,
      customer_email: customerSnapshot.email ?? null,
      customer_phone: customerSnapshot.phone ?? null,
      customer_address: customerSnapshot.address ?? null,
      customer_city: customerSnapshot.city ?? null,
      customer_state: customerSnapshot.state ?? null,
      customer_zip: customerSnapshot.zip ?? null,
      config,
      pricing: result,
      subtotal: result.totals.subtotal,
      tax_rate: config.taxPct ?? 0.07,
      tax_amount: result.totals.taxAmount,
      deposit_pct: result.totals.depositPct,
      deposit_amount: result.totals.depositAmount,
      total: result.totals.total,
      promo_tier: config.promoTier ?? null,
      notes: notes ?? null,
      valid_until: validUntil.toISOString().slice(0, 10),
    })
    .select("id, quote_number")
    .single();

  if (insertError || !quote) {
    console.error("Quote insert error:", insertError?.message);
    return NextResponse.json({ error: "Failed to create quote" }, { status: 500 });
  }

  return NextResponse.json({ quote });
}
