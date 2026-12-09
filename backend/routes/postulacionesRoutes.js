import express from 'express';
import { crearPostulacion } from '../controllers/postulacionesController.js';

const router = express.Router();

router.post('/', crearPostulacion);

export default router;
