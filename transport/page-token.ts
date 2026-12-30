import type { RedirectBody } from "../state/wire";

const PARAM = "lvt-page";
/** In each POST, so that core finds the page of an action. In an answer, see `renew`. */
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

/** Core did nothing for this request, because the session of the page is over. */
const ENDED_HEADER = "X-Lvt-Ended";

/** In an answer with the update: its place among the messages of the socket. */
const PLACE_HEADER = "X-Lvt-Place";

/** The handler writes the name of the page here, on the wrapper. */
export const PAGE_ATTRIBUTE = "data-lvt-page";

/** With this in its address, core gives the full page, or its error. */
export const FULL_PAGE_PARAM = "lvt-wait=1";

/** Core writes this after the name of a page that does not have its slow data yet. */
export const WAITING_MARK = "~wait";

/** A load of this page can end the session, for example of a sign-out page. */
const END_MARK = "~end";

/** The name of a page, and the stamp behind it: a hash of the session, and when the page began. */
const NAME = /^([^.~]*)(?:~([\w-]{11})([\w-]{8})(?=[.~]|$))?/;

/** The part of an answer that is there before its text. */
export type AnswerHead = Pick<Response, "status" | "headers" | "url" | "redirected">;

/**
 * Says to core which page of which browser sends a request. The name comes with the HTML,
 * and the first message brings `<name>.<id>`. The client gives back what it got last. An
 * older core gives no name, and then the client sends nothing.
 *
 * The name also has the time when the page began. If the session ended later, core refuses the
 * page, because it can have text of a user who signed out.
 */
export class PageToken {
  private text = "";

  constructor(private readonly onEnded: () => void = () => {}) {}

  /** The client connects to a page that is in the document. It keeps the id of the same page. */
  connectTo(name: string | null): void {
    const nameOf = (text: string) => NAME.exec(text)?.[1];
    if (nameOf(this.text) !== nameOf(name ?? "")) this.newPage(name);
  }

  /** Also for the same address: it is a new page, so its id is not known yet. */
  newPage(name: string | null): void {
    this.text = name ?? "";
  }

  /** Core gave the page an id. It returns true if this page itself ended its session. */
  opened(token: string): boolean {
    const [before, now] = [this.text, token].map((text) => NAME.exec(text));
    this.text = token;
    return !!before?.[2] && before[2] === now?.[2] && before[3] !== now[3];
  }

  /**
   * After the end of its session, only a page with an id loads again. It was connected, so its
   * new load is young. The others, and a page that ends the session itself, could load without end.
   */
  get canLoadAgain(): boolean {
    return this.text.includes(".") && !this.text.includes(END_MARK);
  }

  /** The name of a page that has nothing yet. */
  get emptied(): string | null {
    const name = NAME.exec(this.text)?.[1];
    return name ? name + (this.text.includes(END_MARK) ? END_MARK : "") + WAITING_MARK : null;
  }

  /** Did core refuse this request, because the session of the page is over? */
  isRefused({ headers }: Response): boolean {
    const isEnded = headers?.get(ENDED_HEADER) === "1";
    if (isEnded) this.onEnded();
    return isEnded;
  }

  /**
   * After core looked if the session ended, its answer has the name with a later time. So core
   * looks one time for each page, and not at each click. sent is the name in the request.
   */
  renew(sent: string, { headers }: Response): void {
    const token = headers?.get(HEADER);
    if (token && sent === this.text) this.text = token;
  }

  get sent(): string {
    return this.text;
  }

  /** The other parameters stay as they are. URLSearchParams would write some in a new form. */
  addTo(address: string): string {
    return withToken(address, this.text);
  }

  /**
   * The addresses for a connection, in the order in which to try them. Middleware can check a
   * signature over the whole query, and then it refuses the first one. The page then works as
   * with an older client. After core gave the page an id, it knows the first one.
   */
  addressesOf(address: string): string[] {
    return this.text && !this.text.includes(".") ? [this.addTo(address), address] : [this.addTo(address)];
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
export function goesOverSocket({ status, headers }: AnswerHead): { worked: boolean } | undefined {
  return status === 204 ? { worked: headers.get(DONE_HEADER) === "1" } : undefined;
}

export function worked({ headers }: AnswerHead): boolean {
  return headers.get(DONE_HEADER) === "1";
}

/** The page to which core sends the browser, if the body of an answer says it. */
export function locationIn(text: string, address: string): { address: string; worked: boolean } | undefined {
  if (!text.startsWith('{"location":')) return undefined;
  const { location, done } = JSON.parse(text) as RedirectBody;
  return { address: new URL(location, address).href, worked: done === true };
}

/** The action redirected to this query of its own page, and its update shows this page. */
export function newAddress({ headers }: AnswerHead): string | null {
  return headers.get(ADDRESS_HEADER);
}

/**
 * The page to which the server sent the browser, if the browser must load it. Core gives it in
 * a header, so that no fetch uses up its flash. Middleware can also redirect to a page that
 * is no message.
 */
export function otherPage({ status, headers, redirected, url }: AnswerHead): string | undefined {
  const location = headers?.get(LOCATION_HEADER); // also after a status 307, whose next step core did
  if (location) return new URL(location, url).href;
  if (status === 204) return undefined;
  return redirected && !headers.get("Content-Type")?.includes("json") ? withoutToken(url) : undefined;
}

/** The place of the update in this answer, or 0 if the answer belongs to no socket. */
export function placeOf({ headers }: AnswerHead): number {
  return Number(headers?.get(PLACE_HEADER) ?? 0); // some tests give no headers
}

/** The name of the page with its stamp, or "" for a core without stamps. */
export function stampedName(name: string | null | undefined): string {
  const match = NAME.exec(name ?? "");
  return match?.[2] ? match[0] : "";
}

/** For the answer to a HEAD request: is the session of the page in its address over? */
export function saysEnded({ headers }: Response): boolean {
  return headers.get(ENDED_HEADER) === "1";
}

export function withToken(address: string, token: string): string {
  if (!token) return address;
  const [url, ...hash] = withoutToken(address).split("#"); // a copied link can have one
  return [`${url}${url.includes("?") ? "&" : "?"}${PARAM}=${token}`, ...hash].join("#");
}

/** An address as the app knows it. */
export function withoutToken(address: string): string {
  return address.replace(new RegExp(`([?&])${PARAM}=[^&#]*(&?)`), (_, before, after) => (after ? before : ""));
}

/**
 * For a WebSocket, if one already brought this page. Core then closes with SESSION_ENDED if the
 * page is gone, so that the browser loads it and shows the reason. Without an id, the address stays.
 */
export function withBackMark(address: string): string {
  return address.replace(new RegExp(`([?&]${PARAM}=[^&#.]+\\.[^&#~]+)(?![^&#])`), "$1~back");
}
