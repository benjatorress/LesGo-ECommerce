import React, { useState } from 'react';
import { X, AlertCircle, Loader2 } from 'lucide-react';
import { loginApi, loginEmpleadoApi, type Usuario } from '../services/api';

interface AuthModalProps {
  onClose: () => void;
  onLoginSuccess?: (usuario: Usuario, token: string) => void;
  message?: string;
}

export const AuthModal: React.FC<AuthModalProps> = ({ onClose, onLoginSuccess, message }) => {
  const [loginType, setLoginType] = useState<'cliente' | 'empleado'>('cliente');
  const [identificador, setIdentificador] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);

    if (!identificador.trim() || !password) {
      setErrorMessage(
        loginType === 'cliente'
          ? 'Ingresa tu correo o RUT y tu contraseña.'
          : 'Ingresa tu usuario RRHH y contraseña.'
      );
      return;
    }

    setIsLoading(true);
    try {
      const credentials = { identificador, password };
      const response = loginType === 'cliente'
        ? await loginApi(credentials)
        : await loginEmpleadoApi(credentials);

      if (response.success && response.usuario && response.token) {
        onLoginSuccess?.(response.usuario, response.token);
        onClose();
        return;
      }

      if (response.reason === 'invalid_credentials') {
        setErrorMessage('Correo, RUT o contraseña incorrectos.');
      } else if (response.reason === 'invalid_field_length') {
        setErrorMessage('El correo, RUT o la contraseña son demasiado largos.');
      } else if (response.reason === 'account_locked') {
        setErrorMessage('Tu cuenta está bloqueada temporalmente. Inténtalo más tarde.');
      } else if (response.reason === 'too_many_attempts') {
        setErrorMessage('Demasiados intentos. Espera unos minutos antes de volver a intentar.');
      } else if (response.reason === 'customer_not_provisioned') {
        setErrorMessage('Tu cuenta no está habilitada en la tienda. Contacta a soporte.');
      } else if (response.reason === 'access_denied') {
        setErrorMessage('Tu cuenta RRHH no tiene acceso al módulo de Ventas.');
      } else if (response.reason === 'auth_unavailable' || response.reason === 'network_error') {
        setErrorMessage('No pudimos validar tus credenciales. Inténtalo nuevamente en unos minutos.');
      } else {
        setErrorMessage(response.message || 'No fue posible iniciar sesión.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="auth-title">
      <div className="modal-card" onClick={(event) => event.stopPropagation()}>
        <button
          type="button"
          className="modal-close-btn"
          onClick={onClose}
          aria-label="Cerrar modal"
        >
          <X size={18} />
        </button>

        <div>
          <span style={{ fontSize: '12px', fontWeight: 900, color: '#E52521', letterSpacing: '0.8px', textTransform: 'uppercase' }}>
            LesGo E-Commerce
          </span>
          <h2 className="modal-title" id="auth-title">Iniciar Sesión</h2>
        </div>

        <div className="auth-mode-switch" role="group" aria-label="Tipo de acceso">
          <button
            type="button"
            className={`auth-mode-button ${loginType === 'cliente' ? 'active' : ''}`}
            aria-pressed={loginType === 'cliente'}
            disabled={isLoading}
            onClick={() => {
              setLoginType('cliente');
              setErrorMessage(null);
            }}
          >
            Clientes
          </button>
          <button
            type="button"
            className={`auth-mode-button ${loginType === 'empleado' ? 'active' : ''}`}
            aria-pressed={loginType === 'empleado'}
            disabled={isLoading}
            onClick={() => {
              setLoginType('empleado');
              setErrorMessage(null);
            }}
          >
            Empleados
          </button>
        </div>

        <p style={{ fontSize: '13.5px', color: '#64748B' }}>
          {loginType === 'empleado'
            ? 'Inicia sesión con las credenciales de tu cuenta RRHH.'
            : message || 'Ingresa tu correo o RUT y tu contraseña.'}
        </p>

        {errorMessage && (
          <div className="modal-alert-error" role="alert">
            <AlertCircle size={20} style={{ flexShrink: 0, marginTop: '2px', color: '#DC2626' }} />
            <div>
              <strong>No se pudo iniciar sesión</strong>
              <span>{errorMessage}</span>
            </div>
          </div>
        )}

        <form className="modal-form" onSubmit={handleSubmit}>
          <div className="modal-input-group">
            <label className="modal-input-label" htmlFor="identificador">
              {loginType === 'cliente' ? 'Correo o RUT' : 'Usuario RRHH'}
            </label>
            <input
              id="identificador"
              type="text"
              className="modal-input"
              placeholder={
                loginType === 'cliente'
                  ? 'correo@lesgo.cl o 17.291.844-3'
                  : 'nombre@lesgo.cl o usuario RRHH'
              }
              value={identificador}
              onChange={(event) => {
                setIdentificador(event.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              autoComplete="username"
              required
            />
          </div>

          <div className="modal-input-group">
            <label className="modal-input-label" htmlFor="password">Contraseña</label>
            <input
              id="password"
              type="password"
              className="modal-input"
              placeholder="Tu contraseña"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              autoComplete="current-password"
              required
            />
          </div>

          <button type="submit" className="modal-submit-btn" disabled={isLoading}>
            {isLoading ? (
              <>
                <Loader2 size={18} className="animate-spin" />
                <span>Validando credenciales...</span>
              </>
            ) : (
              <span>{loginType === 'cliente' ? 'Entrar a LesGo' : 'Entrar al ERP'}</span>
            )}
          </button>
        </form>
      </div>
    </div>
  );
};
