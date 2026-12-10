import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { createPostulacionApi } from '../services/postulacionesApi';

interface PostulacionModalProps {
  onClose: () => void;
}

export const PostulacionModal: React.FC<PostulacionModalProps> = ({ onClose }) => {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previouslyFocusedElement = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    closeButtonRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocusedElement?.focus();
    };
  }, [onClose]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    const readValue = (name: string) => String(formData.get(name) ?? '').trim();
    const phone = readValue('phone');
    const notes = readValue('notes');

    setIsSubmitting(true);
    setError('');
    setSuccess('');

    try {
      const response = await createPostulacionApi({
        name: readValue('name'),
        surname: readValue('surname'),
        email: readValue('email'),
        position: readValue('position'),
        ...(phone ? { phone } : {}),
        ...(notes ? { notes } : {})
      });
      form.reset();
      setSuccess(response.message);
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : 'No pudimos enviar tu postulación. Inténtalo nuevamente.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="application-modal-title"
    >
      <div className="modal-card application-modal-card" onClick={(event) => event.stopPropagation()}>
        <button
          ref={closeButtonRef}
          type="button"
          className="modal-close-btn"
          onClick={onClose}
          aria-label="Cerrar formulario de postulación"
        >
          <X size={18} />
        </button>

        <div className="application-modal-heading">
          <h2 id="application-modal-title" className="modal-title">Postula a LesGo</h2>
          <p>Completa tus datos y cuéntanos sobre la oportunidad que te interesa.</p>
        </div>

        <form className="application-form" onSubmit={handleSubmit}>
          <div className="application-fields-grid">
            <label className="application-field" htmlFor="application-name">
              <span>Nombre</span>
              <input id="application-name" name="name" type="text" autoComplete="given-name" required />
            </label>
            <label className="application-field" htmlFor="application-surname">
              <span>Apellido</span>
              <input id="application-surname" name="surname" type="text" autoComplete="family-name" required />
            </label>
            <label className="application-field" htmlFor="application-email">
              <span>Correo electrónico</span>
              <input id="application-email" name="email" type="email" autoComplete="email" required />
            </label>
            <label className="application-field" htmlFor="application-position">
              <span>Cargo</span>
              <input id="application-position" name="position" type="text" required />
            </label>
            <label className="application-field" htmlFor="application-phone">
              <span>Teléfono <span className="application-optional">(opcional)</span></span>
              <input id="application-phone" name="phone" type="tel" autoComplete="tel" />
            </label>
            <label className="application-field" htmlFor="application-notes">
              <span>Motivación <span className="application-optional">(opcional)</span></span>
              <textarea id="application-notes" name="notes" rows={3} />
            </label>
          </div>

          {error && <p className="application-feedback application-feedback-error" role="alert">{error}</p>}
          {success && <p className="application-feedback application-feedback-success" role="status">{success}</p>}

          <button type="submit" className="hero-primary-btn application-submit-btn" disabled={isSubmitting}>
            <span>{isSubmitting ? 'Enviando postulación…' : 'Enviar postulación'}</span>
            <ArrowRight size={17} />
          </button>
        </form>
      </div>
    </div>
  );
};
