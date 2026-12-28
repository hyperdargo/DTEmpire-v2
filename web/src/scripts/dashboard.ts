import { h, render } from 'preact';
import { App } from '../dashboard/App.tsx';

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app');
root.replaceChildren();
render(h(App, null), root);
