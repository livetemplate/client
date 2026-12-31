/**
 * The tabs of one browser tell each other which session the browser has. A server writes a hash of
 * the session into each page, so a tab whose page has a different one can be of a person who left.
 * The tabs need no server to hear it, for example if each has its connection to a different one.
 */
export class BrowserSession {
  constructor(
    private readonly address: () => string,
    private readonly onChange: () => void,
  ) {}

  private readonly listener = ({ key }: StorageEvent): void => {
    if (key === this.key) this.onChange();
  };

  listen(): void {
    window.addEventListener("storage", this.listener);
  }

  close(): void {
    window.removeEventListener("storage", this.listener);
  }

  /** Only for a session that comes from a server, because the page of a cache can be old. */
  set(session: string): void {
    try {
      if (session && this.get() !== session) localStorage.setItem(this.key, session);
    } catch {} // no storage: then the server closes the other tabs
  }

  get(): string | null {
    try {
      return localStorage.getItem(this.key);
    } catch {
      return null;
    }
  }

  /** The cookie is of the host of the server, and a page of a different site can show it. */
  private get key(): string {
    return `livetemplate:session:${new URL(this.address(), window.location.href).host}`;
  }
}
