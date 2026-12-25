// What /admin answers a browser that isn't signed in (watchparty/pages/signin.html).
import { createSignIn } from './admin/signin.ts';
import { SignInView } from './admin/signin-view.tsx';
import { mount } from './ui/page.tsx';

const { mode, qc, name } = document.body.dataset;
const jellyfin = mode === 'jellyfin';
const signIn = createSignIn({ jellyfin, quick: jellyfin && qc === '1' });
const node = document.getElementById('app');
if (!node) throw new Error('no #app on this page');
mount(node, <SignInView signIn={signIn} server={name ?? ''} jellyfin={jellyfin} />);
void signIn.start();
