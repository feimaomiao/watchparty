// What the React views have in common, once on a page: React itself, the npm packages the components of ui/ stand on,
// and the stylesheet of all views (ui-base.css). Every other entry finds these on window.__wpUiBase, by the names here:
// build-web.ts reads them, and stops at an import of a part that isn't here. So a page loads this script before
// the entries that draw with React, and once. Why: docs/architecture.md (One React per page).
import './ui/base.css';
import * as alertDialog from '@base-ui/react/alert-dialog';
import * as autocomplete from '@base-ui/react/autocomplete';
import * as button from '@base-ui/react/button';
import * as dialog from '@base-ui/react/dialog';
import * as menu from '@base-ui/react/menu';
import * as popover from '@base-ui/react/popover';
import * as tooltip from '@base-ui/react/tooltip';
import * as variants from 'class-variance-authority';
import * as classes from 'cn';
import * as react from 'react';
import * as reactDom from 'react-dom';
import * as reactDomClient from 'react-dom/client';
import * as jsx from 'react/jsx-runtime';

// (no type of `window` has it: a view that reached for createRoot() there would go around ui/)
const uiBase = {
  '@base-ui/react/alert-dialog': alertDialog,
  '@base-ui/react/autocomplete': autocomplete,
  '@base-ui/react/button': button,
  '@base-ui/react/dialog': dialog,
  '@base-ui/react/menu': menu,
  '@base-ui/react/popover': popover,
  '@base-ui/react/tooltip': tooltip,
  'class-variance-authority': variants,
  cn: classes,
  react: react,
  'react-dom': reactDom,
  'react-dom/client': reactDomClient,
  'react/jsx-runtime': jsx
};

Object.assign(window, { __wpUiBase: uiBase });
