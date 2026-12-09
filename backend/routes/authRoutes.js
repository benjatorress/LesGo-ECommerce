import express from 'express';
import { login, loginCliente } from '../controllers/authController.js';

const router = express.Router();

// Login legado (mock, con contraseña). Se conserva para tests y demo de Ventas ERP.
router.post('/login', login);

// Login real de clientes: solo correo o RUT, contra master.cliente.
router.post('/login-cliente', loginCliente);

export default router;