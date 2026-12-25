// How a view gets onto its page, what is there when it breaks, and the page's scroll.
import { Component, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Button } from './button.tsx';

/**
 * What `children` throw while they draw takes them off the page, and nothing around them. In their place it says so,
 * with a button that draws them again: what they showed is in a store, so it is still there. The error is reported
 * as one nobody caught, which it would have been without this: telemetry and the tests hear it on window.
 */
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

/**
 * Draws a view in `node`, in place of what is there: it is on the page once this returns. -> how to take it away again.
 * `data-ui-view` is for base.css: what is `hidden` in a view is not there, whatever its classes say.
 */
export function mount(node: Element, view: ReactNode): () => void {
  const root = createRoot(node, { onCaughtError: () => {} }); // (componentDidCatch has it)
  node.setAttribute('data-ui-view', '');
  flushSync(() => root.render(<Boundary>{view}</Boundary>));
  return () => {
    root.unmount();
    node.removeAttribute('data-ui-view');
  };
}

/** Draws what the stores say now, not a moment later: for a script that gives the focus to what it has just shown. */
export const drawNow = (): void => flushSync(() => {});

const HELD = 'data-base-ui-scroll-locked'; // on <html> while a Dialog holds the page still, where a scrollbar takes room

/**
 * Shows the page from its top: what an effect for "another page is shown" calls and returns. A Dialog that shuts with it
 * puts back the scroll there was, a moment later: then it does it again.
 */
export function toTop(): () => void {
  window.scrollTo(0, 0);
  const again = new MutationObserver(() => {
    again.disconnect();
    window.scrollTo(0, 0);
  });
  if (document.documentElement.hasAttribute(HELD)) again.observe(document.documentElement, { attributeFilter: [HELD] });
  return () => again.disconnect();
}
