export interface ApiEnvelope<T> {
  ok: boolean;
  data: T;
  meta: Record<string, unknown>;
  error?: { code: string; message: string; fields?: Record<string, string> };
}
let apiUrlCache: string | null = null;
async function apiUrl(): Promise<string> {
  if (!apiUrlCache) {
    const res = await fetch("/api/config");
    apiUrlCache = ((await res.json()) as { apiUrl: string }).apiUrl;
  }
  return apiUrlCache;
}
export function getToken(): string | null {
  return typeof window === "undefined" ? null : localStorage.getItem("hass:token");
}
export function setToken(token: string | null): void {
  if (token) localStorage.setItem("hass:token", token);
  else localStorage.removeItem("hass:token");
}
export function setRefreshToken(token: string | null): void {
  if (token) localStorage.setItem("hass:refresh", token);
  else localStorage.removeItem("hass:refresh");
}
function getRefreshToken(): string | null {
  return typeof window === "undefined" ? null : localStorage.getItem("hass:refresh");
}
export class ApiClientError extends Error {
  code: string;
  fields: Record<string, string>;
  constructor(code: string, message: string, fields: Record<string, string> = {}) {
    super(message);
    this.code = code;
    this.fields = fields;
  }
}
async function rawFetch<T>(path: string, init: RequestInit): Promise<ApiEnvelope<T>> {
  const base = await apiUrl();
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new ApiClientError("INTERNAL", "Không kết nối được tới máy chủ API");
  }
  return (await res.json()) as ApiEnvelope<T>;
}

/** Gọi API; access token hết hạn (401) thì xoay refresh token một lần rồi thử lại. */
export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<ApiEnvelope<T>> {
  let body = await rawFetch<T>(path, init);
  const refreshToken = getRefreshToken();
  if (!body.ok && body.error?.code === "UNAUTHORIZED" && refreshToken
      && !path.startsWith("/auth/")) {
    const refreshed = await rawFetch<{ token: string; refreshToken: string }>(
      "/auth/refresh", { method: "POST", body: JSON.stringify({ refreshToken }) });
    if (refreshed.ok) {
      setToken(refreshed.data.token);
      setRefreshToken(refreshed.data.refreshToken);
      body = await rawFetch<T>(path, init);
    } else {
      setToken(null);
      setRefreshToken(null);
    }
  }
  if (!body.ok) {
    throw new ApiClientError(body.error?.code ?? "INTERNAL", body.error?.message ?? "Lỗi hệ thống", body.error?.fields);
  }
  return body;
}

/** Tải tệp nhị phân (đính kèm/PDF) kèm token; lỗi envelope → ApiClientError. */
export async function apiDownloadBlob(path: string): Promise<Blob> {
  const base = await apiUrl();
  const token = getToken();
  const res = await fetch(`${base}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiEnvelope<unknown> | null;
    throw new ApiClientError(body?.error?.code ?? "INTERNAL",
      body?.error?.message ?? "Không tải được tệp", body?.error?.fields);
  }
  return res.blob();
}
