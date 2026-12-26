import { useCallback, useEffect, useRef, useState } from 'react'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

// Keeps Tab inside an open dialog and restores focus to the opener on close.
export function useFocusTrap(containerRef, isOpen) {
  const openerRef = useRef(null)

  useEffect(() => {
    if (!isOpen) return undefined
    openerRef.current = document.activeElement

    const handleKeyDown = (event) => {
      if (event.key !== 'Tab' || !containerRef.current) return
      const focusable = [...containerRef.current.querySelectorAll(FOCUSABLE)]
        .filter((element) => element.offsetParent !== null)
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      if (openerRef.current instanceof HTMLElement) openerRef.current.focus()
    }
  }, [containerRef, isOpen])
}

// Pressing "/" anywhere outside a text field focuses the search box.
export function useSlashSearch(inputRef) {
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      const isTyping = target instanceof HTMLElement
        && (target.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName))
      if (isTyping) return
      event.preventDefault()
      inputRef.current?.focus()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [inputRef])
}

// Small aria-live toast with optional action (e.g. Undo). Auto-dismisses.
export function useToast() {
  const [toast, setToast] = useState(null)
  const timerRef = useRef(null)

  const showToast = useCallback((message, action = null) => {
    window.clearTimeout(timerRef.current)
    setToast({ message, action })
    timerRef.current = window.setTimeout(() => setToast(null), action ? 8000 : 4500)
  }, [])

  const dismissToast = useCallback(() => {
    window.clearTimeout(timerRef.current)
    setToast(null)
  }, [])

  useEffect(() => () => window.clearTimeout(timerRef.current), [])

  const toastElement = toast ? (
    <div className="roomchart-toast" role="status" aria-live="polite">
      <span>{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            dismissToast()
            toast.action.onClick()
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button type="button" aria-label="Dismiss notification" onClick={dismissToast}>×</button>
    </div>
  ) : null

  return { showToast, toastElement }
}
