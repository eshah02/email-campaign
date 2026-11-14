export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {...options, credentials:'same-origin', headers:{'Content-Type':'application/json',...options.headers}});
  const data = await response.json().catch(()=>({}));
  if (!response.ok) throw new Error(Array.isArray(data.message) ? data.message.join(', ') : data.message || 'Request failed');
  return data as T;
}
