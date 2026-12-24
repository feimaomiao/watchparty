// What call.js and its parts share on the page, window.__wpCallApp: call.js makes it, and each part adds its own.

/** What the server offers in `call-ok` while /admin has the relay probe on. */
export interface ProbeOffer {
  path?: unknown;
  ticket?: unknown;
}

export interface CallApp {
  log(...what: unknown[]): void;
  reportError(where: string, e: unknown): void;
  parts?: { photos?: boolean; relayprobe?: boolean }; // which have loaded
  // the relay probe's (call-relayprobe.ts)
  relayStart?(offer: ProbeOffer | null | undefined): void;
  relayStop?(): void;
  relayTake?(cb: (stats: object | null) => void): void;
}

/** The call (window.__wpCall), as far as a script in TypeScript asks it. The overlay uses the rest of it. */
export interface Call {
  inCall(): boolean;
}

declare global {
  interface Window {
    __wpCallApp?: CallApp;
    __wpCall?: Call;
  }
}
