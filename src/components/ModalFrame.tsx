import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

interface ModalFrameProps {
  open: boolean;
  labelledBy: string;
  onBackdropClick?: () => void;
  onPanelClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  containerClassName?: string;
  backdropClassName?: string;
  panelClassName: string;
  zIndexClassName?: string;
  children: React.ReactNode;
}

export const ModalFrame: React.FC<ModalFrameProps> = ({
  open,
  labelledBy,
  onBackdropClick,
  onPanelClick,
  containerClassName = 'px-4',
  backdropClassName = 'bg-slate-900/40 dark:bg-black/65',
  panelClassName,
  zIndexClassName = 'z-50',
  children,
}) => {
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    if (!open) {
      setEntered(false);
      return;
    }

    setEntered(false);
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        setEntered(true);
      });
    });

    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [open]);

  if (!open) return null;

  const content = (
    <div
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }}
      className={`pwa-full-overlay fixed inset-0 ${zIndexClassName} flex items-center justify-center ${containerClassName}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      onClick={onBackdropClick}
    >
      <div
        className={`pwa-full-overlay fixed inset-0 backdrop-blur-[2px] transition-opacity duration-[180ms] ease-out ${backdropClassName} ${
          entered ? 'opacity-100' : 'opacity-0'
        }`}
        aria-hidden="true"
      />
      <div
        className={`relative z-10 transition-[opacity,translate,scale] duration-200 ease-out motion-reduce:transition-opacity ${
          entered
            ? 'opacity-100 motion-safe:translate-y-0 motion-safe:scale-100'
            : 'opacity-0 motion-safe:translate-y-2 motion-safe:scale-[0.97]'
        } ${panelClassName}`}
        onClick={(e) => {
          e.stopPropagation();
          onPanelClick?.(e);
        }}
      >
        {children}
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(content, document.body);
  }

  return content;
};
