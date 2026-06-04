import { Router, type IRouter } from "express";
import {
  getAuthStatus,
  requestCode,
  verifyCode,
  logout,
  importSession,
} from "../lib/pipelineService.js";

const router: IRouter = Router();

router.get("/telegram/auth/status", async (_req, res): Promise<void> => {
  const status = await getAuthStatus();
  res.json(status);
});

router.post("/telegram/auth/request", async (req, res): Promise<void> => {
  const { phone } = req.body as { phone?: string };
  if (!phone) {
    res.status(400).json({ error: "phone is required" });
    return;
  }
  try {
    const result = await requestCode(phone);
    res.json(result);
  } catch (err) {
    req.log.error({ err }, "Auth request failed");
    res.status(400).json({ error: String(err) });
  }
});

router.post("/telegram/auth/verify", async (req, res): Promise<void> => {
  const { phone, phoneCodeHash, code, sessionId, password } = req.body as {
    phone?: string;
    phoneCodeHash?: string;
    code?: string;
    sessionId?: string;
    password?: string | null;
  };

  if (!phone || !phoneCodeHash || !code || !sessionId) {
    res
      .status(400)
      .json({ error: "phone, phoneCodeHash, code, and sessionId are required" });
    return;
  }

  try {
    const status = await verifyCode(phone, phoneCodeHash, code, sessionId, password);
    res.json(status);
  } catch (err) {
    req.log.error({ err }, "Auth verify failed");
    res.status(400).json({ error: String(err) });
  }
});

router.post("/telegram/auth/import", async (req, res): Promise<void> => {
  const { sessionString } = req.body as { sessionString?: string };
  if (!sessionString || !sessionString.trim()) {
    res.status(400).json({ error: "sessionString is required" });
    return;
  }
  try {
    const status = await importSession(sessionString);
    res.json(status);
  } catch (err) {
    req.log.error({ err }, "Session import failed");
    res.status(400).json({ error: String(err) });
  }
});

router.post("/telegram/auth/logout", async (_req, res): Promise<void> => {
  try {
    await logout();
    res.json({ loggedIn: false, phone: null, username: null, firstName: null });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

export default router;
