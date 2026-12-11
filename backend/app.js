import express from 'express';
import cors from 'cors';
import productosRoutes from './routes/productosRoutes.js';
import authRoutes from './routes/authRoutes.js';
import carritoRoutes from './routes/carritoRoutes.js';
import pedidosRoutes from './routes/pedidosRoutes.js';
import reclamosRoutes from './routes/reclamosRoutes.js';
import pagosRoutes from './routes/pagosRoutes.js';
import stripeWebhookRoutes from './routes/stripeWebhookRoutes.js';
import { createInventoryService } from './services/inventoryService.js';
import { createInventoryMovementService } from './services/inventoryMovementService.js';
import { createOrderRepository } from './repositories/orderRepository.js';
import { createCartRepository } from './repositories/cartRepository.js';
import { createPaymentRepository } from './repositories/paymentRepository.js';
import { createCustomerRepository } from './repositories/customerRepository.js';
import { createConfiguredAuthValidator } from './services/authValidatorClient.js';
import { createCrmAdapter } from './services/crmService.js';
import { createCrmIntentionAdapter } from './services/crmIntentionService.js';
import { createStripeGateway } from './services/paymentService.js';
import { createStripeWebhookService } from './services/stripeWebhookService.js';
import { pedidoReadService } from './services/pedidosService.js';
import { createLogisticaReader } from './services/logisticaClient.js';
import { createLogisticaOrdersReader } from './services/logisticaOrdersService.js';
import { createFinanzasClient } from './services/finanzasClient.js';
import logisticaIntegrationRoutes from './routes/logisticaIntegrationRoutes.js';
import finanzasIntegrationRoutes from './routes/finanzasIntegrationRoutes.js';
import { errorHandler } from './lib/errors.js';
import crmIntentionRoutes from './routes/crmIntentionRoutes.js';
import postulacionesRoutes from './routes/postulacionesRoutes.js';
import { createRrhhAdapter } from './services/rrhhService.js';
import { createRrhhAuthAdapter } from './services/rrhhAuthService.js';
import { createCrmMetricsAdapter } from './services/crmMetricsService.js';
import salesMetricsRoutes from './routes/salesMetricsRoutes.js';

export function createApp({
  inventory,
  inventoryMovement,
  orders,
  crm,
  crmIntention,
  carts,
  pedidoReader,
  payments,
  paymentRepository,
  customers,
  authValidator,
  rrhh,
  rrhhAuth,
  crmMetrics,
  logistica,
  logisticaOrders,
  logisticaIntegrationApiKey,
  finanzas,
  finanzasIntegrationApiKey
} = {}) {
  const app = express();
  app.locals.inventory = inventory || createInventoryService();
  app.locals.inventoryMovement = inventoryMovement || createInventoryMovementService();
  app.locals.orders = orders || createOrderRepository();
  app.locals.logistica = logistica || createLogisticaReader(process.env, {
    ordersMode: app.locals.orders.mode
  });
  // Lector de pedidos pagados para la integración con Logística (pull, solo
  // lectura) y la clave de servicio que protege ese prefijo.
  app.locals.logisticaOrders = logisticaOrders || createLogisticaOrdersReader(process.env);
  app.locals.logisticaIntegrationApiKey = logisticaIntegrationApiKey
    ?? process.env.LOGISTICA_INTEGRATION_API_KEY
    ?? '';
  // Cliente de salida Ventas -> Finanzas (evento cobro.confirmado) y la clave
  // que protege el GET de validación que Finanzas consume.
  app.locals.finanzas = finanzas || createFinanzasClient(process.env);
  app.locals.finanzasIntegrationApiKey = finanzasIntegrationApiKey
    ?? process.env.FINANZAS_INTEGRATION_API_KEY
    ?? '';
  app.locals.pedidoReader = pedidoReader || (
    app.locals.orders.mode === 'mock'
      ? {
          mode: 'mock',
          listByCustomer: idCliente => app.locals.orders.list(idCliente),
          getByCustomerAndOrderId: (idCliente, idPedido) => app.locals.orders.get(idCliente, idPedido)
        }
      : pedidoReadService
  );
  app.locals.crm = crm || createCrmAdapter();
  const crmIntentionEnv = crmIntention
    ? { ...process.env, CRM_INTENTION_MODE: crmIntention }
    : process.env;
  app.locals.crmIntention = createCrmIntentionAdapter(crmIntentionEnv);
  app.locals.carts = carts || createCartRepository();
  app.locals.payments = payments || createStripeGateway();
  app.locals.paymentRepository = paymentRepository || createPaymentRepository();
  app.locals.customers = customers || createCustomerRepository();
  app.locals.authValidator = authValidator || createConfiguredAuthValidator(process.env, {
    customers: app.locals.customers
  });
  app.locals.rrhh = rrhh || createRrhhAdapter(process.env);
  app.locals.rrhhAuth = rrhhAuth || createRrhhAuthAdapter(process.env);
  app.locals.crmMetrics = crmMetrics || createCrmMetricsAdapter(process.env);
  app.locals.paymentWebhooks = createStripeWebhookService({
    paymentRepository: app.locals.paymentRepository,
    orders: app.locals.orders,
    crm: app.locals.crm,
    finanzas: app.locals.finanzas,
    inventoryMovement: app.locals.inventoryMovement
  });
  app.use(cors());

  // ANTES de express.json(): Stripe firma el body crudo y `req.body` debe ser Buffer.
  app.use('/api/webhooks/stripe', express.raw({ type: 'application/json' }), stripeWebhookRoutes);

  app.use(express.json({ limit: '64kb' }));
  app.get('/api/health', (req, res) => res.json({
    status: 'ok',
    service: 'LesGo E-Commerce Backend API',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    inventory: app.locals.inventory.mode,
    inventoryMovement: app.locals.inventoryMovement.mode,
    persistence: app.locals.orders.mode,
    crm: app.locals.crm.mode,
    crmIntention: app.locals.crmIntention.mode,
    payments: app.locals.payments.mode,
    paymentPersistence: app.locals.paymentRepository.mode,
    authValidator: app.locals.authValidator.mode,
    logistica: app.locals.logistica.mode,
    logisticaOrders: app.locals.logisticaOrders.mode,
    finanzas: app.locals.finanzas.mode
  }));
  app.use('/api/auth', authRoutes);
  app.use('/api/ventas', salesMetricsRoutes);
  app.use('/api/productos', productosRoutes);
  app.use('/api/products', productosRoutes);
  app.use('/api/carrito', carritoRoutes);
  app.use('/api/pedidos', pedidosRoutes);
  app.use('/api/reclamos', reclamosRoutes);
  app.use('/api/pagos', pagosRoutes);
  app.use('/api/crm', crmIntentionRoutes);
  app.use('/api/postulaciones', postulacionesRoutes);
  // Integración Ventas -> Logística: prefijo propio con token de servicio.
  app.use('/api/integracion/logistica', logisticaIntegrationRoutes);
  // Integración Finanzas -> Ventas: validación de la venta antes del cobro.
  app.use('/api/integracion/ventas', finanzasIntegrationRoutes);
  app.use((req, res) => res.status(404).json({ success: false, message: 'Ruta no encontrada.' }));
  app.use(errorHandler);
  return app;
}
