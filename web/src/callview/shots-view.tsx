import { mount } from '../ui/page.tsx';
import { useStore } from '../ui/use-store.ts';
import { Press } from './press.tsx';
import { dropShot, shotsStore } from './shots.ts';

function Shots() {
  const shots = useStore(shotsStore, s => s.shots);
  return shots.map(({ key, url, text, size }) => (
    <div key={key} className="wp-shot">
      <Press className="wp-shot-open" title="Open the photo" onClick={() => window.open(url, '_blank')}>
        <img src={url} alt={text} />
      </Press>
      <div className="wp-shot-text">
        {text}
        <div className="wp-shot-sub">{size}</div>
      </div>
      <Press className="wp-shot-x" data-wp-icon="close" aria-label="Dismiss" onClick={() => dropShot(key)} />
    </div>
  ));
}

/** On the page from the first one on: Settings puts out of reach what is there as it opens. */
export function hearShots(): void {
  const stop = shotsStore.subscribe(() => {
    stop();
    const box = document.createElement('div');
    box.className = 'wp-shots wp-dark';
    box.setAttribute('aria-live', 'polite');
    document.body.appendChild(box);
    mount(box, <Shots />);
  });
}
