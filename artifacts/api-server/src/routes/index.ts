import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import pipelineRouter from "./pipeline";
import checkerRouter from "./checker";
import couponCheckRouter from "./couponCheck";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use(pipelineRouter);
router.use(checkerRouter);
router.use(couponCheckRouter);

export default router;
