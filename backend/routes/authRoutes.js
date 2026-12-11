import express from 'express';
import { login, loginCliente, loginWithRrhhSession } from '../controllers/authController.js';

const router = express.Router();

// Login de empleados por RRHH; el backend conserva clientes mock solo en desarrollo.
router.post('/login', login);
router.post('/rrhh-session', loginWithRrhhSession);

// Login real de clientes: solo correo o RUT, contra master.cliente.
router.post('/login-cliente', loginCliente);

export default router;