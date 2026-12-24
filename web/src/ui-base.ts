// What the React views have in common, once on a page: React itself, the npm packages the components of ui/ stand on,
// and the stylesheet of all views (ui-base.css). Every other entry finds these on window.__wpUiBase, by the names here:
// build-web.js reads them, and stops at an import of a part that isn't here. So a page loads this script before
// the entries that draw with React, and once. Why: docs/architecture.md (One React per page).
import './ui/base.css';
import * as button from '@base-ui/react/button';
import * as dialog from '@base-ui/react/dialog';
import * as tooltip from '@base-ui/react/tooltip';
import * as variants from 'class-variance-authority';
import * as classes from 'cn';
import * as react from 'react';
import * as reactDom from 'react-dom';
import * as reactDomClient from 'react-dom/client';
import * as jsx from 'react/jsx-runtime';

const uiBase = {
  '@base-ui/react/button': button,
  '@base-ui/react/dialog': dialog,
  '@base-ui/react/tooltip': tooltip,
  'class-variance-authority': variants,
  cn: classes,
  react: react,
  'react-dom': reactDom,
  'react-dom/client': reactDomClient,
  'react/jsx-runtime': jsx
};

declare global {
  interface Window {
    __wpUiBase?: typeof uiBase;
  }
}

window.__wpUiBase = uiBase;
