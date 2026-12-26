import { isCronAuthorized, runAutopostJob } from "./_autopost-core";

export default async function handler(req: any, res: any) {
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const auth = isCronAuthorized(req.headers?.authorization);
  if (!auth.ok) {
    return res.status(auth.status).json({ ok: false, error: auth.reason });
  }

  const rawSlot = req.query?.slot;
  const parsedSlot = rawSlot !== undefined ? Number(rawSlot) : undefined;
  const slot = parsedSlot !== undefined && Number.isInteger(parsedSlot) ? parsedSlot : undefined;

  try {
    const result = await runAutopostJob(slot);
    return res.status(result.ok ? 200 : 502).json(result);
  } catch {
    return res.status(500).json({ ok: false, error: "Autopost execution failed" });
  }
}
