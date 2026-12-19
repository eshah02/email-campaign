import express from 'express';

export function bodyParsers() {
  const router = express.Router();
  router.use('/api/auth', express.json({ limit: '16kb', inflate: false }));
  // Reject compressed request bodies before decompression (GHSA-27r3-jxmh-p828).
  router.use('/api/webhooks/email-provider', express.json({
    limit: '256kb', inflate: false,
    verify: (req, _res, buffer) => { (req as any).rawBody = Buffer.from(buffer); },
  }));
  // Paddle notification signatures cover the exact raw bytes, so this route keeps the body as a Buffer.
  router.use('/api/webhooks/billing', express.raw({ type: () => true, limit: '512kb', inflate: false }));
  router.use(express.json({ limit: '8mb', inflate: false }));
  router.use(express.urlencoded({ extended: true, limit: '8mb', inflate: false }));
  return router;
}
