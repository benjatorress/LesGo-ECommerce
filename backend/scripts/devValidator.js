// SOLO DESARROLLO. Validador falso con credenciales fijas.
// No usar en producción: aborta si NODE_ENV=production.
import express from 'express';

if (process.env.NODE_ENV === 'production') {
  throw new Error('devValidator no debe ejecutarse en producción.');
}

const PORT = Number(process.env.DEV_VALIDATOR_PORT) || 9100;
const TOKEN = process.env.DEV_VALIDATOR_TOKEN || 'dev-validator-token';
const PASSWORD = 'demo1234';
const CUENTAS = new Map([
  ['cliente1@demo.cl', { id_cliente: 1, nombre: 'Cliente Demo 1' }],
  ['11.111.111-1', { id_cliente: 1, nombre: 'Cliente Demo 1' }],
  ['cliente2@demo.cl', { id_cliente: 2, nombre: 'Cliente Demo 2' }],
  ['12.222.222-2', { id_cliente: 2, nombre: 'Cliente Demo 2' }]
]);

const app = express();
app.use(express.json({ limit: '16kb' }));

app.get('/api/v1/credenciales/salud', (req, res) => res.json({ ok: true }));

app.post('/api/v1/credenciales/validar', (req, res) => {
  if (req.get('authorization') !== `Bearer ${TOKEN}`) {
    return res.status(403).json({ ok: false, motivo: 'no_autorizado' });
  }

  const { usuario, password } = req.body ?? {};
  if (typeof usuario !== 'string' || typeof password !== 'string' || !usuario || !password) {
    return res.status(400).json({ ok: false, motivo: 'solicitud_invalida' });
  }

  const cuenta = CUENTAS.get(usuario.trim().toLowerCase());
  if (!cuenta || password !== PASSWORD) {
    return res.status(401).json({ ok: false, motivo: 'credenciales_invalidas' });
  }

  return res.status(200).json({ ok: true, id_cliente: cuenta.id_cliente, nombre: cuenta.nombre });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[dev-validator] http://localhost:${PORT}`);
  console.log(`[dev-validator] token: ${TOKEN}`);
  console.log(`[dev-validator] credenciales: cliente1@demo.cl / ${PASSWORD} (o 11.111.111-1)`);
});
