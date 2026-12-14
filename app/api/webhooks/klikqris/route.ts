import { after, NextResponse } from "next/server";
import { markPaymentFromCallback, processOrderDeliveryEmail, PulseStatusUnavailableError } from "@/lib/orders";

export async function POST(request: Request) {
  const contentType = request.headers.get("content-type")?.toLowerCase() || "";
  let payload: Record<string, unknown>;
  try {
    const body: unknown = contentType.includes("application/json")
      ? await request.json()
      : Object.fromEntries((await request.formData()).entries());
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ received: false }, { status: 400 });
    }
    payload = body as Record<string, unknown>;
  } catch {
    return NextResponse.json({ received: false }, { status: 400 });
  }

  try {
    const result = await markPaymentFromCallback(payload);
    if (result.paid) {
      after(() => processOrderDeliveryEmail(result.orderId));
      console.info("KlikQRIS webhook accepted (HTTP 200)", { order: payload.order_id ?? payload.orderId ?? payload.reference });
    }
    return NextResponse.json({ received: true, ...result });
  } catch (error) {
    console.error("KlikQRIS callback rejected", error);
    const message = error instanceof Error ? error.message : "Callback failed";
    const status = error instanceof PulseStatusUnavailableError ? 503 : /Invalid|Missing|Unknown/.test(message) ? 400 : 500;
    return NextResponse.json({ received: false }, { status });
  }
}
