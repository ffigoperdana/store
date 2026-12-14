import { randomToken } from "@/lib/crypto";

export type PaymentRequest = { orderNumber: string; amount: number; description: string; callbackUrl: string };
type PulseEnvironment = "sandbox" | "production";
type PaymentProvider = "mock" | "klikqris" | "klikqris-pulse-sandbox" | "klikqris-pulse-live";

export type PaymentResponse = {
  provider: PaymentProvider;
  providerOrderId: string;
  signature: string;
  qrImage: string | null;
  qrUrl: string | null;
  requestedAmount: number;
  uniqueAmount: number;
  totalAmount: number;
  expiresAt: Date;
  raw: Record<string, unknown>;
};

export function pulseEnvironment(provider: string): PulseEnvironment | null {
  if (provider === "klikqris-pulse-sandbox") return "sandbox";
  if (provider === "klikqris-pulse-live") return "production";
  return null;
}

function configuredProvider(): PaymentProvider {
  if (process.env.PAYMENT_PROVIDER !== "klikqris") return "mock";
  if (process.env.KLIKQRIS_MODE !== "PULSE") return "klikqris";
  if (process.env.KLIKQRIS_ENV === "sandbox") return "klikqris-pulse-sandbox";
  if (process.env.KLIKQRIS_ENV === "production") return "klikqris-pulse-live";
  throw new Error("KLIKQRIS_ENV must be sandbox or production for Pulse.");
}

function pulseLiveBaseUrl() {
  const configured = process.env.KLIKQRIS_PULSE_LIVE_BASE_URL?.trim();
  const url = configured ? URL.parse(configured) : null;
  if (!url || url.origin !== "https://klikqris.com" || url.username || url.password || url.search || url.hash
    || !/^\/api\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\/?$/.test(url.pathname)
    || /\/sandbox(?:\/|$)|\/(?:create|status)\/?$/i.test(url.pathname)) {
    throw new Error("KLIKQRIS_PULSE_LIVE_BASE_URL must be the Live API base URL from KlikQRIS.");
  }
  return url.href.replace(/\/$/, "");
}

function klikQrisConfig(pulse: PulseEnvironment | null) {
  const apiKey = process.env.KLIKQRIS_API_KEY?.trim();
  const merchantId = process.env.KLIKQRIS_MERCHANT_ID?.trim();
  if (!apiKey || !merchantId) throw new Error("KlikQRIS credentials are not configured.");
  if (pulse) {
    if (process.env.KLIKQRIS_ENV !== pulse) throw new Error("KlikQRIS credentials are configured for another environment.");
    const baseUrl = pulse === "sandbox" ? "https://klikqris.com/api/pulse/sandbox" : pulseLiveBaseUrl();
    return { apiKey, merchantId, baseUrl };
  }
  const sandbox = process.env.KLIKQRIS_ENV === "sandbox";
  const mode = process.env.KLIKQRIS_MODE === "MYPG" ? "MYPG" : "PG";
  const resource = mode === "MYPG" ? "qrisv2" : "qris";
  const baseUrl = sandbox
    ? `https://klikqris.com/api/sandbox/${resource}`
    : `https://klikqris.com/api/${resource}`;
  return { apiKey, merchantId, baseUrl };
}

export function pulseAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2_147_483_647 ? value : null;
}

export function pulseStatus(value: unknown) {
  if (value === "PAID" || value === "PENDING" || value === "EXPIRED" || value === "FAILED") return value;
  throw new Error("Invalid Pulse payment status.");
}

function validatePulseRequest(request: PaymentRequest) {
  if (!/^[a-zA-Z0-9._-]{15,64}$/.test(request.orderNumber)) throw new Error("ID tagihan Pulse tidak valid.");
  if (!Number.isInteger(request.amount) || request.amount < 1_000 || request.amount > 10_000_000) {
    throw new Error("Nominal tagihan Pulse harus antara Rp1.000 dan Rp10.000.000.");
  }
  const callback = URL.parse(request.callbackUrl);
  if (!callback || callback.protocol !== "https:" || callback.username || callback.password || request.callbackUrl.length > 255
    || callback.pathname !== "/api/webhooks/klikqris" || callback.search || callback.hash
    || !callback.hostname.includes(".") || callback.hostname.endsWith(".localhost") || callback.hostname.endsWith(".local")) {
    throw new Error("Atur PUBLIC_BASE_URL ke domain HTTPS publik FG Store untuk webhook Pulse.");
  }
}

function pulseCheckoutUrl(value: unknown) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password) return null;
  if (url.hostname !== "klikqris.com" && !url.hostname.endsWith(".klikqris.com")) return null;
  return url.href;
}

function pulseExpiry(value: unknown) {
  if (typeof value !== "string") return null;
  // Pulse sends Jakarta wall-clock timestamps without a timezone suffix.
  const date = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(value)
    ? new Date(value.replace(" ", "T") + "+07:00")
    : new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date;
}

function getValue(source: Record<string, unknown>, ...keys: string[]) {
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

export function paymentExpiryMilliseconds() {
  const configured = Number(process.env.PAYMENT_TIMEOUT_MINUTES ?? 60);
  const minutes = Number.isFinite(configured) ? Math.min(60, Math.max(5, configured)) : 60;
  return minutes * 60 * 1000;
}

export async function createPayment(request: PaymentRequest): Promise<PaymentResponse> {
  const provider = configuredProvider();
  if (provider === "mock") {
    const providerOrderId = `MOCK-${request.orderNumber}`;
    const signature = randomToken(18);
    return {
      provider,
      providerOrderId,
      signature,
      qrImage: null,
      qrUrl: null,
      requestedAmount: request.amount,
      uniqueAmount: 0,
      totalAmount: request.amount,
      expiresAt: new Date(Date.now() + paymentExpiryMilliseconds()),
      raw: { mode: "mock", callback_url: request.callbackUrl },
    };
  }

  const pulse = pulseEnvironment(provider);
  if (pulse) validatePulseRequest(request);
  const { apiKey, merchantId, baseUrl } = klikQrisConfig(pulse);
  const response = await fetch(`${baseUrl}/create`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": apiKey, id_merchant: merchantId },
    body: JSON.stringify({
      order_id: request.orderNumber,
      amount: request.amount,
      id_merchant: merchantId,
      keterangan: pulse ? Array.from(request.description).slice(0, 180).join("") : request.description,
      callback_url: request.callbackUrl,
    }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const raw = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || raw.status === false) throw new Error(String(raw.message ?? "KlikQRIS could not create a payment."));
  const data = (raw.data && typeof raw.data === "object" ? raw.data : raw) as Record<string, unknown>;
  if (pulse) {
    const totalAmount = pulseAmount(data.total_amount);
    const expiresAt = pulseExpiry(data.expired_at);
    const qrImage = pulseCheckoutUrl(data.qris_url);
    const qrUrl = pulseCheckoutUrl(data.payment_url);
    const signature = data.signature;
    if (raw.status !== true || data.order_id !== request.orderNumber || data.amount !== request.amount
      || totalAmount === null || totalAmount < request.amount || !expiresAt || (!qrImage && !qrUrl)
      || typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) {
      throw new Error("Respons pembuatan tagihan KlikQRIS Pulse tidak lengkap atau tidak valid.");
    }
    return {
      provider, providerOrderId: request.orderNumber, signature, qrImage, qrUrl,
      requestedAmount: request.amount, totalAmount, uniqueAmount: totalAmount - request.amount, expiresAt, raw,
    };
  }
  const totalAmount = Number(getValue(data, "total_amount", "amount", "total") ?? request.amount);
  const expiresValue = getValue(data, "expired_at", "expires_at", "expiration");
  const expiresAt = expiresValue ? new Date(String(expiresValue)) : new Date(Date.now() + paymentExpiryMilliseconds());
  return {
    provider,
    providerOrderId: String(getValue(data, "order_id", "transaction_id", "reference") ?? request.orderNumber),
    signature: String(getValue(data, "signature", "callback_signature") ?? ""),
    qrImage: typeof getValue(data, "qris_image", "qr_image", "qr_code") === "string" ? String(getValue(data, "qris_image", "qr_image", "qr_code")) : null,
    qrUrl: typeof getValue(data, "qris_url", "qr_url", "payment_url") === "string" ? String(getValue(data, "qris_url", "qr_url", "payment_url")) : null,
    requestedAmount: request.amount,
    uniqueAmount: totalAmount - request.amount,
    totalAmount,
    expiresAt: Number.isNaN(expiresAt.valueOf()) ? new Date(Date.now() + paymentExpiryMilliseconds()) : expiresAt,
    raw,
  };
}

export async function checkPaymentStatus(providerOrderId: string, provider: string) {
  const pulse = pulseEnvironment(provider);
  const { apiKey, merchantId, baseUrl } = klikQrisConfig(pulse);
  const response = await fetch(`${baseUrl}/status/${encodeURIComponent(providerOrderId)}`, {
    method: "GET",
    headers: { "content-type": "application/json", "x-api-key": apiKey, id_merchant: merchantId },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const raw = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || raw.status === false) throw new Error(String(raw.message ?? "KlikQRIS could not check the payment status."));
  const data = (raw.data && typeof raw.data === "object" ? raw.data : raw) as Record<string, unknown>;
  if (pulse && (raw.status !== true || data.order_id !== providerOrderId)) {
    throw new Error("KlikQRIS Pulse returned an unexpected order from the status API.");
  }
  return data;
}

export function normalizeProviderStatus(payload: Record<string, unknown>) {
  const value = String(getValue(payload, "status", "payment_status", "transaction_status") ?? "").toUpperCase();
  if (["PAID", "SUCCESS", "SETTLEMENT", "BERHASIL"].includes(value)) return "PAID";
  if (["EXPIRED", "EXPIRE"].includes(value)) return "EXPIRED";
  if (["FAILED", "FAIL", "CANCELLED", "CANCELED"].includes(value)) return "FAILED";
  return "PENDING";
}
