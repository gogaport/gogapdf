import React from 'react';
import { CheckCircle2, AlertCircle, Info } from 'lucide-react';
import { useEditorStore } from '../store/editorStore';

export const ToastContainer: React.FC = () => {
  const toasts = useEditorStore((s) => s.toasts);
  const dismissToast = useEditorStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 pointer-events-none">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          onClick={() => dismissToast(toast.id)}
          className="pointer-events-auto flex items-center gap-2 px-3.5 py-2 rounded-md bg-zinc-900 dark:bg-[#18181c] text-zinc-50 dark:text-[#fafafa] border border-black/10 dark:border-[#3f3f46] text-xs font-medium shadow-md cursor-pointer animate-[toastIn_140ms_ease-out]"
        >
          {toast.variant === 'success' && (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          )}
          {toast.variant === 'error' && (
            <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
          )}
          {(!toast.variant || toast.variant === 'info') && (
            <Info className="w-3.5 h-3.5 text-[#60a5fa] shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      ))}
    </div>
  );
};
