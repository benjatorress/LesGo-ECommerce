import express from 'express';
import { getSalesMetrics } from '../controllers/salesMetricsController.js';

const router = express.Router();

router.get('/metricas', getSalesMetrics);

export default router;
