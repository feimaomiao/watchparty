import { cn } from 'cn';
import { memo, useState } from 'react';
import { MessageText } from '../overlay/message-text.tsx';
import { mount } from '../ui/page.tsx';
import type { Readable } from '../ui/store.ts';
import { useStore } from '../ui/use-store.ts';
import type { Toast } from './toasts.ts';

const ToastView = memo(function ToastView({ toast: t }: { toast: Toast }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className={cn('wp-toast', t.mention && 'wp-toast--mention', t.out && 'wp-toast--out')}>
      {t.replyTo && (
        <div className="wp-toast-re" data-wp-icon="reply">
          {t.replyTo}
        </div>
      )}
      <div className="wp-toast-body">
        {t.pic && !broken && (
          <img className="wp-user-pic" alt="" draggable={false} src={t.pic} onError={() => setBroken(true)} />
        )}
        <span className="wp-toast-who" style={{ color: t.color }}>
          {t.who}
        </span>
        {': '}
        <MessageText tokens={t.tokens} names={t.names} />
      </div>
    </div>
  );
});

function Toasts({ store }: { store: Readable<{ readonly toasts: readonly Toast[] }> }) {
  return useStore(store, s => s.toasts).map(t => <ToastView key={t.key} toast={t} />);
}
export function showToasts(node: Element, store: Readable<{ readonly toasts: readonly Toast[] }>): void {
  mount(node, <Toasts store={store} />);
}
