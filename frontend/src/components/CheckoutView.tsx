import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useCart } from '../context/CartContext';
import { toOrderPayload, type CheckoutForm, type CrearPedidoPayload } from '../services/checkoutContract';
import { validateRutField, validatePhoneField, validateAddress, validateCity, normalizePhoneCl, formatRut, formatPhoneCl } from '../utils/chileanValidation';
import { comunasByRegion, isValidComuna } from '../data/comunasChile';
import type { Usuario } from '../services/api';
import { ApiError } from '../services/http';
import { cancelarSesionPagoApi } from '../services/pagosApi';
import { StockValidationModal, type StockIssueLine } from './StockValidationModal';
import './checkout.css';

interface Props {
  onBack: () => void;
  onConfirm?: (payload: CrearPedidoPayload, idempotencyKey: string) => Promise<void>;
  currentUser?: Usuario | null;
}

const deliveryFields = [
  { name: 'direccion_entrega', label: 'Dirección de entrega', autoComplete: 'street-address' },
  { name: 'comuna_entrega', label: 'Comuna', autoComplete: 'address-level3' },
  { name: 'ciudad_entrega', label: 'Ciudad', autoComplete: 'address-level2' },
  { name: 'telefono_contacto', label: 'Teléfono de contacto', autoComplete: 'tel' }
] as const;

function generarIdempotencyKey(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  return `chk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

const lineasDeStock = (details: unknown): StockIssueLine[] => {
  const lineas = (details as { lineas?: unknown } | undefined)?.lineas;
  if (!Array.isArray(lineas)) return [];
  return lineas
    .map((l) => {
      const linea = l as StockIssueLine;
      return {
        id_producto: linea.id_producto,
        nombre: linea.nombre,
        solicitado: Number(linea.solicitado),
        reservado: Number(linea.reservado ?? 0),
        disponible: linea.disponible === null ? null : Number(linea.disponible)
      };
    })
    .filter((l) => Number.isSafeInteger(l.solicitado) && l.solicitado > 0);
};

type FieldErrors = Partial<Record<keyof CheckoutForm | 'rut', string>>;

export function CheckoutView({ onBack, onConfirm, currentUser }: Props) {
  const { cartItems, refreshCartStock } = useCart();
  const [form, setForm] = useState<CheckoutForm>(() => {
    const initial: CheckoutForm = {
      direccion_entrega: currentUser?.direccion || '',
      comuna_entrega: '',
      ciudad_entrega: '',
      telefono_contacto: currentUser?.telefono || '',
      metodo_pago: 'tarjeta',
      observaciones: '',
      rut: currentUser?.rut || ''
    };
    return initial;
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState(() =>
    new URLSearchParams(window.location.search).get('pago') === 'cancelado'
      ? 'Pago cancelado. Tu carrito se conserva.'
      : ''
  );
  const [submitting, setSubmitting] = useState(false);
  const [stockIssue, setStockIssue] = useState<StockIssueLine[] | null>(null);
  const claveRef = useRef<{ huella: string; clave: string } | null>(null);
  const cancelacionHecha = useRef(false);
  const total = cartItems.reduce((sum, item) => sum + item.product.price * item.quantity, 0);
  const money = (value: number) => `$${value.toLocaleString('es-CL')}`;
  const esTarjeta = form.metodo_pago === 'tarjeta';

  // Al volver desde Stripe con `pago=cancelado` el mensaje se muestra desde el
  // estado inicial; aquí se cierra el intento (cancela el pedido y libera la
  // reserva de stock) y se limpia el query para no repetirlo en un remount.
  // La llamada es best-effort: si falla, el webhook `expired` cierra el intento.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('pago') !== 'cancelado') return;
    const sessionId = params.get('session_id');
    params.delete('pago');
    params.delete('session_id');
    const query = params.toString();
    window.history.replaceState(
      {},
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
    );
    if (sessionId && !cancelacionHecha.current) {
      cancelacionHecha.current = true;
      cancelarSesionPagoApi(sessionId).catch(() => {
        // No rompemos el checkout si la cancelación no se pudo completar.
      });
    }
  }, []);

  const validateField = (name: keyof FieldErrors, value: string): string | null => {
    if (name === 'rut') return validateRutField(value);
    if (name === 'telefono_contacto') return validatePhoneField(value);
    if (name === 'direccion_entrega') return validateAddress(value);
    if (name === 'ciudad_entrega') return validateCity(value);
    if (name === 'comuna_entrega') {
      if (!value.trim()) return 'Selecciona una comuna.';
      if (!isValidComuna(value)) return 'La comuna no es válida.';
      return null;
    }
    return null;
  };

  const updateField = (name: keyof CheckoutForm, value: string) => {
    setForm((prev) => ({ ...prev, [name]: value }));
    if (errors[name as keyof FieldErrors]) {
      setErrors((prev) => ({ ...prev, [name]: validateField(name as keyof FieldErrors, value) || undefined }));
    }
  };

  const validateAll = (): boolean => {
    const next: FieldErrors = {};
    (['rut', 'direccion_entrega', 'comuna_entrega', 'ciudad_entrega', 'telefono_contacto'] as const).forEach((name) => {
      const value = (form as unknown as Record<string, string>)[name] ?? '';
      const err = validateField(name, value);
      if (err) next[name] = err;
    });
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const claveIdempotencia = (huella: string) => {
    if (!claveRef.current || claveRef.current.huella !== huella) {
      claveRef.current = { huella, clave: generarIdempotencyKey() };
    }
    return claveRef.current.clave;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || cartItems.length === 0) return;
    if (!onConfirm) {
      setMessage('No se pudo iniciar el pago. Inténtalo nuevamente.');
      return;
    }
    if (!validateAll()) {
      const first = Object.keys(errors)[0];
      if (first) {
        const el = document.querySelector(`[name="${first}"]`) as HTMLElement | null;
        el?.focus();
      }
      return;
    }

    // Validar stock al presionar pagar.
    const issues = await refreshCartStock();
    const hasZero = cartItems.some((item) => item.product.stock <= 0);
    if (hasZero) {
      setMessage('Hay productos agotados en tu carrito. Revisa antes de pagar.');
      return;
    }
    if (issues.length > 0) {
      setMessage('Actualizamos tu carrito. Revisa los cambios antes de pagar.');
    }

    setSubmitting(true);
    setMessage('');
    try {
      const normalizedForm: CheckoutForm = {
        ...form,
        rut: formatRut(form.rut),
        telefono_contacto: normalizePhoneCl(form.telefono_contacto),
        direccion_entrega: form.direccion_entrega.trim(),
        comuna_entrega: form.comuna_entrega.trim(),
        ciudad_entrega: form.ciudad_entrega.trim(),
        observaciones: form.observaciones.trim()
      };
      const payload = toOrderPayload(normalizedForm, cartItems);
      await onConfirm(payload, claveIdempotencia(JSON.stringify(payload)));
    } catch (error) {
      setSubmitting(false);
      if (error instanceof ApiError && error.code === 'STOCK_UNAVAILABLE') {
        const lineas = lineasDeStock(error.details);
        await refreshCartStock();
        setMessage('');
        if (lineas.length > 0) {
          setStockIssue(lineas);
        } else {
          setMessage(error.message);
        }
        return;
      }
      if (error instanceof ApiError && ['ORDER_RESERVATION_RELEASED', 'ORDER_EXPIRED'].includes(error.code ?? '')) {
        // La clave anterior apuntó a un pedido liberado: se invalida para que el
        // próximo intento cree un pedido nuevo.
        claveRef.current = null;
        setMessage('El pedido anterior expiró y liberó el stock. Vuelve a confirmar para crear uno nuevo.');
        return;
      }
      setMessage(error instanceof Error ? error.message : 'No se pudo confirmar el pedido. Tu carrito se conserva.');
    }
  };

  if (!currentUser) {
    return (
      <section className="cart-view-container checkout-view">
        <h1 className="cart-heading">Checkout</h1>
        <button type="button" className="empty-state-reset-btn" onClick={onBack}>
          Volver al carrito
        </button>
        <p>Debes iniciar sesión como cliente para completar la compra.</p>
      </section>
    );
  }

  return (
    <section className="cart-view-container checkout-view">
      <h1 className="cart-heading">Checkout</h1>
      <button type="button" className="empty-state-reset-btn" onClick={onBack}>
        Volver al carrito
      </button>
      <p>Revisa tu orden antes de confirmar.</p>

      <form onSubmit={submit} className="cart-layout" noValidate>
        <div className="cart-items-panel checkout-fields">
          <h2>Datos de entrega</h2>

          <label>
            RUT de facturación
            <input
              name="rut"
              type="text"
              value={form.rut}
              required
              maxLength={12}
              autoComplete="off"
              aria-invalid={!!errors.rut}
              aria-describedby={errors.rut ? 'rut-error' : undefined}
              onChange={(e) => updateField('rut', e.target.value)}
              onBlur={(e) => {
                const v = e.target.value.trim();
                setForm((prev) => ({ ...prev, rut: v ? formatRut(v) : v }));
                setErrors((prev) => ({ ...prev, rut: validateField('rut', v) || undefined }));
              }}
            />
            {errors.rut && <span id="rut-error" className="field-error">{errors.rut}</span>}
          </label>

          {deliveryFields.map(({ name, label, autoComplete }) => {
            if (name === 'comuna_entrega') {
              return (
                <label key={name}>
                  {label}
                  <select
                    name={name}
                    value={form.comuna_entrega}
                    required
                    autoComplete={autoComplete}
                    aria-invalid={!!errors.comuna_entrega}
                    onChange={(e) => updateField('comuna_entrega', e.target.value)}
                    onBlur={(e) => setErrors((prev) => ({ ...prev, comuna_entrega: validateField('comuna_entrega', e.target.value) || undefined }))}
                  >
                    <option value="">Selecciona una comuna</option>
                    {comunasByRegion.map((group) => (
                      <optgroup key={group.region} label={group.region}>
                        {group.comunas.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  {errors.comuna_entrega && <span className="field-error">{errors.comuna_entrega}</span>}
                </label>
              );
            }
            const type = name === 'telefono_contacto' ? 'tel' : 'text';
            return (
              <label key={name}>
                {label}
                <input
                  name={name}
                  type={type}
                  value={form[name]}
                  required
                  maxLength={name === 'telefono_contacto' ? 20 : 250}
                  autoComplete={autoComplete}
                  aria-invalid={!!errors[name]}
                  onChange={(e) => updateField(name, e.target.value)}
                  onBlur={(e) => {
                    if (name === 'telefono_contacto') {
                      const v = e.target.value.trim();
                      setForm((prev) => ({ ...prev, telefono_contacto: v ? formatPhoneCl(v) : v }));
                    }
                    setErrors((prev) => ({ ...prev, [name]: validateField(name, e.target.value) || undefined }));
                  }}
                />
                {errors[name] && <span className="field-error">{errors[name]}</span>}
              </label>
            );
          })}

          <label>
            Método de pago
            <select
              value={form.metodo_pago}
              aria-describedby={esTarjeta ? 'checkout-payment-note' : undefined}
              onChange={(event) => setForm({ ...form, metodo_pago: event.target.value as CheckoutForm['metodo_pago'] })}
            >
              <option value="tarjeta">Tarjeta</option>
              <option value="transferencia">Transferencia</option>
            </select>
          </label>
          {esTarjeta && (
            <p id="checkout-payment-note" className="checkout-field-note">
              Serás redirigido a Stripe para completar el pago de forma segura.
            </p>
          )}
          <label>
            Observaciones (opcional)
            <textarea
              maxLength={1000}
              value={form.observaciones}
              onChange={(event) => setForm({ ...form, observaciones: event.target.value })}
            />
          </label>
        </div>

        <aside className="payment-summary-card" aria-label="Resumen final de la orden">
          <h2>Resumen final de la orden</h2>
          {cartItems.length === 0 && <p>Tu carrito está vacío.</p>}
          {cartItems.map((item) => (
            <div className="checkout-summary-item" key={item.product.id}>
              <img
                className="checkout-summary-image"
                src={item.product.image || '/product-placeholder.svg'}
                alt=""
                width={56}
                height={56}
                onError={(event) => {
                  if (!event.currentTarget.src.endsWith('/product-placeholder.svg')) {
                    event.currentTarget.src = '/product-placeholder.svg';
                  }
                }}
              />
              <div className="checkout-summary-details">
                <strong>{item.product.name}</strong>
                <span>
                  {item.quantity} × {money(item.product.price)} = {money(item.quantity * item.product.price)}
                </span>
                {item.product.stock <= 0 && <span className="field-error">Agotado</span>}
              </div>
            </div>
          ))}
          <p className="summary-row total-row">Total estimado <strong>{money(total)}</strong></p>
          <p>El servidor verificará precios y disponibilidad al crear el pedido.</p>
          <button className="payment-action-btn" type="submit" disabled={!cartItems.length || submitting}>
            {submitting
              ? (esTarjeta ? 'Redirigiendo a Stripe…' : 'Confirmando…')
              : (esTarjeta ? 'Pagar con tarjeta' : 'Confirmar pedido')}
          </button>
          {message && <p role="status">{message}</p>}
        </aside>
      </form>

      <StockValidationModal
        open={stockIssue !== null}
        lineas={stockIssue ?? []}
        onGoToCart={() => {
          setStockIssue(null);
          onBack();
        }}
      />
    </section>
  );
}
