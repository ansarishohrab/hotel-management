import { useEffect, useRef } from 'react'
import { useFocusTrap } from './ux'
import './ConfirmDialog.css'

// Styled confirmation dialog replacing window.confirm, with focus trap,
// Escape/backdrop dismissal, and an optional inline error (e.g. when the
// action was blocked by the server and the dialog should stay open).
export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  pending = false,
  error = '',
  onConfirm,
  onCancel,
}) {
  const dialogRef = useRef(null)
  useFocusTrap(dialogRef, true)

  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key === 'Escape' && !pending) onCancel()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onCancel, pending])

  return (
    <div
      className="room-modal-backdrop confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pending) onCancel()
      }}
    >
      <section
        ref={dialogRef}
        className="room-modal confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
      >
        <h2 id="confirm-dialog-title">{title}</h2>
        <p className="modal-description confirm-message" id="confirm-dialog-message">{message}</p>
        {error && <p className="form-error confirm-error" role="alert">{error}</p>}
        <div className="room-form-actions confirm-actions">
          <button className="cancel-room-button" type="button" onClick={onCancel} disabled={pending}>
            {cancelLabel}
          </button>
          <button
            autoFocus
            className={destructive ? 'confirm-danger-button' : 'add-room-button'}
            type="button"
            onClick={onConfirm}
            disabled={pending}
          >
            {pending ? 'Working…' : confirmLabel}
          </button>
        </div>
      </section>
    </div>
  )
}
