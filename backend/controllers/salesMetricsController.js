import { AppError } from '../lib/errors.js';

export async function getSalesMetrics(req, res) {
  const accessToken = req.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!accessToken) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Inicia sesión nuevamente.');
  }

  const user = await req.app.locals.rrhhAuth.validateSession(accessToken);
  const [salesResult, clientsResult] = await Promise.allSettled([
    req.app.locals.orders.getSalesMetrics(),
    req.app.locals.crmMetrics.countClientsServed(user.employeeId, accessToken)
  ]);
  const sales = salesResult.status === 'fulfilled' ? salesResult.value : null;
  const clientsAttended = clientsResult.status === 'fulfilled' ? clientsResult.value : null;

  return res.json({
    success: true,
    salesToday: sales?.salesToday ?? null,
    closedOrders: sales?.closedOrders ?? null,
    clientsAttended,
    errors: {
      ecommerce: salesResult.status === 'rejected'
        ? salesResult.reason instanceof Error ? salesResult.reason.message : 'No se pudieron cargar las métricas de e-Commerce.'
        : null,
      crm: clientsResult.status === 'rejected'
        ? clientsResult.reason instanceof Error ? clientsResult.reason.message : 'No se pudieron cargar las métricas de CRM.'
        : null
    },
    generatedAt: new Date().toISOString()
  });
}
