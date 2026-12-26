import 'react';

declare module 'react' {
  interface CSSProperties {
    '--wp-name'?: string;
    '--wp-per'?: number;
  }
}
