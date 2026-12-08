import express from 'express';
import {
  registrarIntencionCompra,
  listarIntenciones,
  obtenerIntencion
} from '../controllers/crmIntentionController.js';
import { requireCustomer } from '../services/sessionService.js';

const router = express.Router();
router.use(requireCustomer);

/**
 * @route   POST /api/crm/intencion-compra
 * @desc    Registrar una intención de compra para CRM
 * @access  Cliente autenticado
 */
router.post('/intencion-compra', registrarIntencionCompra);

/**
 * @route   GET /api/crm/intenciones
 * @desc    Listar intenciones de compra registradas (solo modo mock)
 * @access  Cliente autenticado
 */
router.get('/intenciones', listarIntenciones);

/**
 * @route   GET /api/crm/intenciones/:id
 * @desc    Obtener una intención de compra por id (solo modo mock)
 * @access  Cliente autenticado
 */
router.get('/intenciones/:id', obtenerIntencion);

export default router;