export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), { ...init, headers });
}

export async function readJson<T = Record<string, unknown>>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, "Expected a JSON body");
  }
}

export function str(value: unknown, field: string, { min = 1, max = 2000 } = {}): string {
  if (typeof value !== "string") throw new HttpError(400, `${field} is required`);
  const v = value.trim();
  if (v.length < min || v.length > max) {
    throw new HttpError(400, `${field} must be ${min}–${max} characters`);
  }
  return v;
}

export const now = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();
