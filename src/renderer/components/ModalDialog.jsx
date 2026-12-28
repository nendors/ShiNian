import React, { useEffect, useRef } from 'react';

export function ModalDialog({ id, open, onClose, preventEscape = false, ariaLabelledBy, children }) {
  const ref = useRef(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      id={id}
      aria-labelledby={ariaLabelledBy}
      onMouseDown={e => {
        const dialog = ref.current;
        if (!dialog || preventEscape || !onClose || e.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const inside = e.clientX >= rect.left
          && e.clientX <= rect.right
          && e.clientY >= rect.top
          && e.clientY <= rect.bottom;
        if (!inside) onClose();
      }}
      onCancel={e => {
        if (preventEscape) {
          e.preventDefault();
          return;
        }
        if (onClose) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      {children}
    </dialog>
  );
}
