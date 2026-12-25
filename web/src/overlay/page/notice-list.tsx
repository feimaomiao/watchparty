import { cn } from 'cn';
import { mount } from '../../ui/page.tsx';
import { useStore } from '../../ui/use-store.ts';
import { notices } from './notices.ts';

function NoticeList() {
  return useStore(notices, s => s.all).map(n => (
    <div key={n.key} className={cn('wp-notice', n.out && 'wp-notice-out')} data-wp-icon={n.icon || undefined}>
      {n.text}
    </div>
  ));
}

/** The pop-ups' place: a live region from the start, so that a screen reader reads each one out as it appears. */
export function mountNotices(): void {
  const box = document.createElement('div');
  box.className = 'wp-notices wp-dark';
  box.setAttribute('role', 'status');
  box.setAttribute('aria-live', 'polite');
  document.body.appendChild(box);
  mount(box, <NoticeList />);
}
