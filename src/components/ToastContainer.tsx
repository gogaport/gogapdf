import React from 'react';
import { CheckCircle2, AlertCircle, Info } from 'lucide-react';
import { useEditorStore } from '../store/editorStore';

export const ToastContainer: React.FC = () => {
  const toasts = useEditorStore((s) => s.toasts);
  const dismissToast = useEditorStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 pointer-events-none">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          onClick={() => dismissToast(toast.id)}
          className="pointer-events-auto flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium shadow-xl cursor-pointer animate-[fadeIn_150ms_ease-out]"
        >
          {toast.variant === 'success' && (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 dark:text-emerald-600 shrink-0" />
          )}
          {toast.variant === 'error' && (
            <AlertCircle className="w-4 h-4 text-red-400 dark:text-red-600 shrink-0" />
          )}
          {(!toast.variant || toast.variant === 'info') && (
            <Info className="w-4 h-4 text-blue-400 dark:text-blue-600 shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      ))}
    </div>
  );
};
