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
