const PARAM = "lvt-page";
/** In each POST, so that core finds the page of an action. */
const HEADER = "X-Lvt-Page";
/** The number of the action. It says that the client has a WebSocket for the answer. */
const NUMBER_HEADER = "X-Lvt-N";
/** For a form with a file: the same as `dialog` in a message. */
const DIALOG_HEADER = "X-Lvt-Dialog";
/** In an answer without an update, if the action worked. */
const DONE_HEADER = "X-Lvt-Done";
/** The action redirects to this different page. The body has the address too. */
const LOCATION_HEADER = "X-Lvt-Location";
/** The action redirects to this query of its own page. */
const ADDRESS_HEADER = "X-Lvt-Address";

/** In an answer with the update: its place among the messages of the socket. */
const PLACE_HEADER = "X-Lvt-Place";

/** The handler writes the name of the page here, on the wrapper. */
export const PAGE_ATTRIBUTE = "data-lvt-page";

/**
 * Says to core which page of which browser sends a request. The name comes with the HTML,
 * and the first message brings `<name>.<id>`. The client gives back what it got last. An
 * older core gives no name, and then the client sends nothing.
 */
export class PageToken {
  private text = "";
  private wasRefused = false; // at the first connection

  /** The client connects to a page that is in the document. It keeps the id of the same page. */
  connectTo(name: string | null): void {
    if (this.text.split(".")[0] !== (name ?? "")) this.newPage(name);
  }

  /** Also for the same address: it is a new page, so its id is not known yet. */
  newPage(name: string | null): void {
    this.text = name ?? "";
    this.wasRefused = false;
  }

  /** Core gave the page an id. */
  opened(token: string): void {
    this.text = token;
  }

  private get isOpened(): boolean {
    return this.text.includes(".");
  }

  /**
   * Core refused a topic at a new connection of this page. It returns true if the page had a
   * connection without a refusal before.
   */
  refused(): boolean {
    this.wasRefused ||= !this.isOpened;
    return !this.wasRefused;
  }

  /** The other parameters stay as they are. URLSearchParams would write some in a new form. */
  addTo(address: string): string {
    if (!this.text) return address;
    const [url, ...hash] = withoutToken(address).split("#"); // a copied link can have one
    return [`${url}${url.includes("?") ? "&" : "?"}${PARAM}=${this.text}`, ...hash].join("#");
  }

  /**
   * The addresses for a connection, in the order in which to try them. Middleware can check a
   * signature over the whole query, and then it refuses the first one. The page then works as
   * with an older client. After core gave the page an id, it knows the first one.
   */
  addressesOf(address: string): string[] {
    return this.text && !this.isOpened ? [this.addTo(address), address] : [this.addTo(address)];
  }

  /**
   * For a request to `address`. A different origin gets none, because a new header needs its
   * permission, and an older server there can refuse. `n` is for an action whose answer can
   * come on the WebSocket.
   */
  headers(address: string, n?: number): Record<string, string> {
    if (!this.canSendTo(address)) return {};
    return { [HEADER]: this.text, ...(n !== undefined && { [NUMBER_HEADER]: String(n) }) };
  }

  dialogHeader(address: string): Record<string, string> {
    return this.canSendTo(address) ? { [DIALOG_HEADER]: "1" } : {};
  }

  private canSendTo(address: string): boolean {
    return this.text !== "" && new URL(address, location.href).origin === location.origin;
  }
}

/** Core did the action of this request, and its update goes over the WebSocket. */
export function goesOverSocket({ status, headers }: Response): { worked: boolean } | undefined {
  return status === 204 ? { worked: headers.get(DONE_HEADER) === "1" } : undefined;
}

export function worked({ headers }: Response): boolean {
  return headers.get(DONE_HEADER) === "1";
}

/** The page to which core sends the browser, if the body of an answer says it. */
export function locationIn(text: string, address: string): { address: string; worked: boolean } | undefined {
  if (!text.startsWith('{"location":')) return undefined;
  const { location, done } = JSON.parse(text) as { location: string; done?: boolean };
  return { address: new URL(location, address).href, worked: done === true };
}

/** The action redirected to this query of its own page, and its update shows this page. */
export function newAddress({ headers }: Response): string | null {
  return headers.get(ADDRESS_HEADER);
}

/**
 * The page to which the server sent the browser, if the browser must load it. Core gives it in
 * a header, so that no fetch uses up its flash. Middleware can also redirect to a page that
 * is no message.
 */
export function otherPage({ status, headers, redirected, url }: Response): string | undefined {
  const location = headers?.get(LOCATION_HEADER); // also after a status 307, whose next step core did
  if (location) return new URL(location, url).href;
  if (status === 204) return undefined;
  return redirected && !headers.get("Content-Type")?.includes("json") ? withoutToken(url) : undefined;
}

/** The place of the update in this answer, or 0 if the answer belongs to no socket. */
export function placeOf({ headers }: Response): number {
  return Number(headers?.get(PLACE_HEADER) ?? 0); // some tests give no headers
}

/** An address as the app knows it. */
export function withoutToken(address: string): string {
  return address.replace(new RegExp(`([?&])${PARAM}=[^&#]*(&?)`), (_, before, after) => (after ? before : ""));
}
