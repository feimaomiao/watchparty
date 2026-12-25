import { useStore } from '../ui/use-store.ts';
import { Press } from './press.tsx';
import { dropShot, shotsStore } from './shots.ts';

export function Shots() {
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
