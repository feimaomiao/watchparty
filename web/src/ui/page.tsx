import { Component, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Button } from './button.tsx';

export class Boundary extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  override componentDidCatch(error: unknown) {
    reportError(error);
  }

  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <div role="alert" data-slot="broken" className="flex flex-wrap items-center gap-3 p-4 text-text">
        <span>Something went wrong here.</span>
        <Button onClick={() => this.setState({ broken: false })}>Try again</Button>
        <Button onClick={() => location.reload()}>Reload the page</Button>
      </div>
    );
  }
}

export function mount(node: Element, view: ReactNode): () => void {
  const root = createRoot(node, { onCaughtError: () => {} });
  node.setAttribute('data-ui-view', '');
  flushSync(() => root.render(<Boundary>{view}</Boundary>));
  return () => {
    root.unmount();
    node.removeAttribute('data-ui-view');
  };
}

const HELD = 'data-base-ui-scroll-locked'; // on <html> while a Dialog holds the page still, where a scrollbar takes room

/** A Dialog that shuts meanwhile puts back the scroll there was, a moment later. */
export function toTop(): () => void {
  window.scrollTo(0, 0);
  const again = new MutationObserver(() => {
    again.disconnect();
    window.scrollTo(0, 0);
  });
  if (document.documentElement.hasAttribute(HELD)) again.observe(document.documentElement, { attributeFilter: [HELD] });
  return () => again.disconnect();
}
