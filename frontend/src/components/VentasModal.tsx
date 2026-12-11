import React from 'react';
import { X, Briefcase, TrendingUp, Users, ShoppingBag, CheckCircle, ShieldCheck } from 'lucide-react';
import { getSalesMetrics, type SalesMetrics, type Usuario } from '../services/api';

interface VentasModalProps {
  usuario: Usuario;
  token: string;
  onClose: () => void;
}

const clpFormat = new Intl.NumberFormat('es-CL', {
  style: 'currency',
  currency: 'CLP',
  maximumFractionDigits: 0
});

export const VentasModal: React.FC<VentasModalProps> = ({ usuario, token, onClose }) => {
  const [metricsResult, setMetricsResult] = React.useState<{
    token: string;
    metrics: SalesMetrics | null;
    error: string;
  } | null>(null);
  const metricsLoading = metricsResult?.token !== token;
  const metrics = metricsLoading ? null : metricsResult.metrics;
  const metricsError = metricsLoading ? '' : metricsResult.error;

  React.useEffect(() => {
    const controller = new AbortController();
    let active = true;

    getSalesMetrics(token, controller.signal)
      .then((loadedMetrics) => {
        if (active) {
          setMetricsResult({ token, metrics: loadedMetrics, error: '' });
        }
      })
      .catch((error: unknown) => {
        if (active && !controller.signal.aborted) {
          setMetricsResult({
            token,
            metrics: null,
            error: error instanceof Error ? error.message : 'No se pudieron cargar las métricas.'
          });
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [token]);

  const metricValues = [
    {
      icon: <TrendingUp size={20} />,
      color: '#E52521',
      value: metricsLoading ? '…' : metrics?.salesToday !== null && metrics?.salesToday !== undefined
        ? clpFormat.format(metrics.salesToday)
        : '—',
      label: 'Ventas del Día'
    },
    {
      icon: <ShoppingBag size={20} />,
      color: '#0284C7',
      value: metricsLoading ? '…' : metrics?.closedOrders !== null && metrics?.closedOrders !== undefined
        ? metrics.closedOrders.toLocaleString('es-CL')
        : '—',
      label: 'Pedidos Cerrados'
    },
    {
      icon: <Users size={20} />,
      color: '#16A34A',
      value: metricsLoading ? '…' : metrics?.clientsAttended !== null && metrics?.clientsAttended !== undefined
        ? metrics.clientsAttended.toLocaleString('es-CL')
        : '—',
      label: 'Clientes Atendidos'
    }
  ];

  return (
    <div className="modal-overlay" onClick={onClose} role="dialog" aria-modal="true">
      <div
        className="modal-card"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: '640px', width: '92%' }}
      >
        <button
          type="button"
          className="modal-close-btn"
          onClick={onClose}
          aria-label="Cerrar modal"
        >
          <X size={18} />
        </button>

        {/* Encabezado */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div
            style={{
              background: 'transparent',
              color: '#854D0E',
              padding: '10px',
              borderRadius: '14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            <Briefcase size={24} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '12px', fontWeight: 900, color: '#E52521', letterSpacing: '0.8px', textTransform: 'uppercase' }}>
                ERP LesGo • Sistema de Ventas
              </span>
              <span
                style={{
                  background: '#DCFCE7',
                  color: '#15803D',
                  fontSize: '11px',
                  fontWeight: 800,
                  padding: '2px 8px',
                  borderRadius: '999px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px'
                }}
              >
                <ShieldCheck size={12} />
                <span>Acceso Autorizado</span>
              </span>
            </div>
            <h2 className="modal-title" style={{ fontSize: '24px', margin: '4px 0 0 0', color: '#0F172A' }}>
              Módulo de Ventas
            </h2>
          </div>
        </div>

        {/* Ficha del Empleado según Modelo de Base de Datos */}
        <div
          style={{
            backgroundColor: '#F8FAFC',
            border: '1px solid #E2E8F0',
            borderRadius: '16px',
            padding: '16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #E2E8F0', paddingBottom: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: 800, color: '#334155' }}>
              Ficha del Empleado Autenticado
            </span>
            <span style={{ fontSize: '12px', color: '#64748B', fontFamily: 'monospace' }}>
              ID empleado: {usuario.id_empleado ?? '—'}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '10px', fontSize: '13px' }}>
            <div>
              <span style={{ color: '#64748B', display: 'block', fontSize: '11.5px' }}>Nombre Completo</span>
              <strong style={{ color: '#0F172A' }}>{usuario.nombre_completo}</strong>
            </div>
            <div>
              <span style={{ color: '#64748B', display: 'block', fontSize: '11.5px' }}>
                {usuario.email ? 'Correo corporativo' : 'Usuario RRHH'}
              </span>
              <strong style={{ color: '#0F172A' }}>{usuario.email || usuario.nombre}</strong>
            </div>
            <div>
              <span style={{ color: '#64748B', display: 'block', fontSize: '11.5px' }}>Roles RRHH</span>
              <strong style={{ color: '#0F172A' }}>{usuario.roles?.join(', ') || usuario.role || 'Sin roles informados'}</strong>
            </div>
            <div>
              <span style={{ color: '#64748B', display: 'block', fontSize: '11.5px' }}>Estado en Sistema</span>
              <span style={{ color: '#16A34A', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <CheckCircle size={13} /> Activo
              </span>
            </div>
          </div>
        </div>

        {/* Métricas actuales de e-Commerce y CRM */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px' }}>
          {metricValues.map((metric) => (
            <div
              key={metric.label}
              style={{
                background: '#FFFFFF',
                border: '1.5px solid #E2E8F0',
                borderRadius: '14px',
                padding: '12px',
                textAlign: 'center'
              }}
            >
              <div style={{ color: metric.color, display: 'flex', justifyContent: 'center', marginBottom: '4px' }}>
                {metric.icon}
              </div>
              <div style={{ fontSize: '18px', fontWeight: 900, color: '#0F172A' }}>{metric.value}</div>
              <div style={{ fontSize: '11px', color: '#64748B', fontWeight: 700 }}>{metric.label}</div>
            </div>
          ))}
        </div>

        {metricsError && <div className="alert alert-error" role="alert">{metricsError}</div>}
        {metrics?.errors.ecommerce && <div className="alert alert-error" role="alert">e-Commerce: {metrics.errors.ecommerce}</div>}
        {metrics?.errors.crm && <div className="alert alert-error" role="alert">CRM: {metrics.errors.crm}</div>}

        <div
          style={{
            backgroundColor: '#EFF6FF',
            border: '1px solid #BFDBFE',
            borderRadius: '12px',
            padding: '12px 14px',
            fontSize: '13px',
            color: '#1E40AF',
            lineHeight: '1.4'
          }}
        >
          <strong>Fuentes:</strong> ventas y pedidos salen de e-Commerce; clientes atendidos se cuentan a partir de clientes únicos con interacciones registradas en CRM para este empleado.
          {metrics?.generatedAt && <> Actualizado: {new Date(metrics.generatedAt).toLocaleString('es-CL')}.</>}
        </div>

        <button
          type="button"
          className="modal-submit-btn"
          style={{ marginTop: '4px', backgroundColor: '#0F172A', boxShadow: 'none' }}
          onClick={onClose}
        >
          Cerrar Panel de Ventas
        </button>
      </div>
    </div>
  );
};
