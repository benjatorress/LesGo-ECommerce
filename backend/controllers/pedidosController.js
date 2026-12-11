import { PRODUCTOS } from '../data/productosData.js';
import { RECLAMOS } from '../data/reclamosData.js';
import { createOrder, visualOrder } from '../services/orderService.js';

// Pasos del seguimiento visible para el cliente
const PASOS = [
  { clave: 'recibida',  titulo: 'Orden recibida',  descripcion: 'Registramos tu orden en LesGo.' },
  { clave: 'pagada',    titulo: 'Pago confirmado', descripcion: 'Tu pago fue aprobado.' },
  { clave: 'enviada',   titulo: 'Enviada',         descripcion: 'Entregamos tu orden al courier.' },
  { clave: 'entregada', titulo: 'Entregada',       descripcion: 'Tu orden llegó a destino.' }
];

// Tope de pedidos por request para los que se consulta tracking en la lista.
const MAX_PEDIDOS_CON_TRACKING = 20;
// Cuántos pasos están completados según el estado del pedido
const PASOS_COMPLETADOS = { recibida: 1, pagada: 2, enviada: 3, entregada: 4, cancelada: 0 };

const parseId = (value) =>
  /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;

const inicioPedido = (fecha) => {
  const base = new Date(`${String(fecha ?? '').slice(0, 10)}T09:00:00Z`);
  return Number.isNaN(base.getTime()) ? null : base.toISOString();
};

const construirSeguimiento = (pedido, envio) => {
  const estado = visualOrder(pedido).estado;
  const pagado = ['pagada', 'enviada', 'entregada'].includes(estado);
  const despachado = Boolean(envio?.fecha_despacho) || ['enviada', 'entregada'].includes(estado);
  const entregado = Boolean(envio?.fecha_entrega) || envio?.estado_envio === 'entregado' || estado === 'entregada';

  // `PASOS_COMPLETADOS.cancelada` es 0: un pedido cancelado no muestra ningún
  // paso cumplido. Los estados desconocidos conservan el paso 1 (previo).
  const marcas = [(PASOS_COMPLETADOS[estado] ?? 1) > 0, pagado, despachado, entregado];
  const fechas = [
    inicioPedido(pedido.fecha_pedido),
    null,
    envio?.fecha_despacho ?? null,
    envio?.fecha_entrega ?? null
  ];

  return PASOS.map((paso, i) => ({
    ...paso,
    fecha: marcas[i] ? fechas[i] : null,
    completado: marcas[i]
  }));
};

const ordenarRecientesPrimero = (a, b) =>
  b.fecha_pedido.localeCompare(a.fecha_pedido) || b.id_pedido - a.id_pedido;

/**
 * GET /api/pedidos/cliente/:id
 * Lista los pedidos del cliente (más recientes primero), con el N° de seguimiento
 * de Logística cuando el pedido ya fue enviado.
 */
export const getPedidosById = async (req, res) => {
  const idCliente = parseId(req.params.id);

  if (idCliente === null) {
    return res.status(400).json({
      success: false,
      message: 'El ID del cliente debe ser un entero positivo.'
    });
  }

  if (idCliente !== req.customer.id_cliente) {
    return res.status(403).json({
      success: false,
      message: 'No tienes acceso a los pedidos de otro cliente.'
    });
  }
  const pedidoReader = req.app.locals.pedidoReader;
  const rows = await pedidoReader.listByCustomer(idCliente);
  const repository = req.app.locals.orders;
  const mockMetadata = repository.mode === 'mock'
    ? await repository.list(idCliente)
    : [];
  const metadataByOrder = new Map(mockMetadata.map(pedido => [pedido.id_pedido, pedido]));

  const base = rows
    .sort(ordenarRecientesPrimero)
    .map(({ crm_status, has_crm_event, ...pedido }) => ({
      pedido,
      crmStatus: crm_status,
      visual: visualOrder(pedido),
      metadata: metadataByOrder.get(pedido.id_pedido)
    }));

  // Solo los pedidos que ya pasaron por pago pueden tener guía: un Pendiente
  // no consulta Logística. Tope de 20 ids por request (de los más recientes).
  const idsConTracking = [...new Set(
    base
      .filter(({ visual }) => ['pagada', 'enviada', 'entregada'].includes(visual.estado))
      .map(({ pedido }) => pedido.id_pedido)
  )].slice(0, MAX_PEDIDOS_CON_TRACKING);

  const envios = await req.app.locals.logistica.getMany(idsConTracking);

  const pedidos = base.map(({ pedido, crmStatus, visual, metadata }) => {
    const envio = envios.get(pedido.id_pedido) ?? null;
    return {
      ...visual,
      crm: { status: metadata?.crm_status ?? crmStatus ?? 'not_registered' },
      courier: envio?.courier ?? null,
      numero_seguimiento: envio?.numero_seguimiento ?? null
    };
  });

  return res.json({
    success: true,
    persistence: pedidoReader.mode,
    total: pedidos.length,
    pedidos
  });
};

/**
 * GET /api/pedidos/cliente/:idCliente/:idPedido
 * Detalle del pedido + seguimiento + datos de Logística (ERP) + reclamos del pedido.
 * Si el pedido pertenece a otro cliente responde 404.
 */
export const getPedidoDetalle = async (req, res) => {
  const idCliente = parseId(req.params.idCliente);
  const idPedido = parseId(req.params.idPedido);

  if (idCliente === null || idPedido === null) {
    return res.status(400).json({
      success: false,
      message: 'Los IDs de cliente y pedido deben ser enteros positivos.'
    });
  }

  if (idCliente !== req.customer.id_cliente) {
    return res.status(403).json({
      success: false,
      message: 'No tienes acceso a los pedidos de otro cliente.'
    });
  }
  const repository = req.app.locals.orders;
  const stored = await req.app.locals.pedidoReader.getByCustomerAndOrderId(idCliente, idPedido);
  const pedido = stored?.pedido;
  const mockStored = repository.mode === 'mock'
    ? await repository.get(idCliente, idPedido)
    : null;

  if (!pedido) {
    return res.status(404).json({
      success: false,
      message: `No encontramos el pedido ${idPedido} para este cliente.`
    });
  }

  const detalle = stored.detalle
    .map((d) => {
      const snapshot = mockStored?.event?.payload?.productos?.find(p => p.id_producto === d.id_producto);
      const producto = repository.mode === 'mock' ? PRODUCTOS.find((p) => p.id === d.id_producto) : null;
      return {
        ...d,
        nombre: snapshot?.nombre ?? producto?.name ??
          (typeof d.id_producto === 'number' ? `Producto #${d.id_producto}` : 'Producto no disponible'),
        codigo: snapshot?.codigo ?? producto?.code ?? '-',
        imagen: snapshot?.imagen ?? producto?.image ?? '/product-placeholder.svg',
        subtotal: d.cantidad * d.precio_unitario
      };
    });

  // Un pedido Pendiente no tiene guía: no se consulta Logística (misma regla
  // que en la lista). Para el resto, una sola consulta; si Logística no
  // responde, envio queda null y la respuesta sigue siendo HTTP 200.
  const estado = visualOrder(pedido).estado;
  const envio = ['pagada', 'enviada', 'entregada'].includes(estado)
    ? await req.app.locals.logistica.getByPedido(pedido.id_pedido)
    : null;

  return res.json({
    success: true,
    persistence: req.app.locals.pedidoReader.mode,
    pedido: {
      ...visualOrder(pedido),
      crm: { status: mockStored?.event?.status ?? 'not_registered' },
      total_items: detalle.reduce((acc, d) => acc + d.cantidad, 0),
      courier: envio?.courier ?? null,
      numero_seguimiento: envio?.numero_seguimiento ?? null,
      detalle,
      seguimiento: construirSeguimiento(pedido, envio),
      logistica: envio,
      reclamos: (mockStored?.event ? [] : RECLAMOS)
        .filter((r) => r.id_pedido === pedido.id_pedido)
        .sort((a, b) => b.id_reclamo - a.id_reclamo)
    }
  });
};

export const postPedido = async (req, res) => {
  const { inventory, inventoryMovement, orders, crm, finanzas } = req.app.locals;
  // Con tarjeta el CRM se difiere: lo sincroniza el webhook cuando el pago se
  // confirma, para no registrar pedidos que el cliente abandone.
  const pagoConTarjeta = req.body?.metodo_pago === 'tarjeta';
  const pagoConTransferencia = req.body?.metodo_pago === 'transferencia';
  const result = await createOrder({
    body: req.body,
    customer: req.customer,
    key: req.get('Idempotency-Key'),
    inventory,
    inventoryMovement,
    orders,
    crm,
    finanzas,
    deferCrm: pagoConTarjeta
  });
  const message = pagoConTarjeta
    ? 'Pedido creado en estado Pendiente; queda pendiente de pago.'
    : pagoConTransferencia && result.pedido?.estado === 'Pagada'
      ? 'Pedido registrado y marcado como Pagado.'
      : result.crmStatus === 'pending'
        ? 'Pedido creado en estado Pendiente. Sincronización CRM pendiente; no se ha procesado ningún pago.'
        : 'Pedido creado en estado Pendiente; no se ha procesado ningún pago.';

  res.status(result.replay ? 200 : 201).json({
    success: true,
    persistence: orders.mode,
    replay: !!result.replay,
    pedido: {
      ...visualOrder(result.pedido),
      detalle: result.detalle,
      total_items: result.detalle.reduce((sum, line) => sum + line.cantidad, 0),
      courier: null,
      numero_seguimiento: null
    },
    crm: { mode: crm.mode, status: result.crmStatus },
    message
  });
};
