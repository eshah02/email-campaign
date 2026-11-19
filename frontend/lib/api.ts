export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {...options, redirect:'error', credentials:'same-origin', headers:{'Content-Type':'application/json',...options.headers}});
  const data = await response.json().catch(()=>null);
  if (!response.ok) {
    // Proxy errors often have no NestJS message. Never echo arbitrary HTML/error bodies.
    if (response.status === 404) throw new Error('API route unavailable (HTTP 404). Contact the administrator.');
    if ([502, 503, 504].includes(response.status)) throw new Error(`Service unavailable (HTTP ${response.status}). Try again later.`);
    const message = Array.isArray(data?.message) ? data.message.filter((item: unknown) => typeof item === 'string').join(', ') : data?.message;
    throw new Error(typeof message === 'string' && message.length <= 500 ? message : `Request failed (HTTP ${response.status}).`);
  }
  if (data === null) throw new Error('The API returned an invalid response. Contact the administrator.');
  return data as T;
}
