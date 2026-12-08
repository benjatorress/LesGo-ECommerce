import express from 'express';
import { login, verificarIdentidad, solicitarCambioPassword } from '../controllers/authController.js';

const router = express.Router();

// Ruta de inicio de sesión
router.post('/login', login);

// Ruta de verificación de identidad para acceso a pedidos
router.post('/verificar-identidad', verificarIdentidad);

// Ruta para solicitar cambio/recuperación de contraseña
router.post('/forgot-password', solicitarCambioPassword);

export default router;
