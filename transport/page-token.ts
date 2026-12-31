import type { RedirectBody } from "../state/wire";

const PARAM = "lvt-page";
/** In each POST, so that core finds the page of an action. */
export const PAGE_HEADER = "X-Lvt-Page";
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

/**
 * In an answer if the page is not of the person at the browser, or if the action ended the
 * session: the session that the browser has now.
 */
const ENDED_HEADER = "X-Lvt-Ended";
/** In place of this session: the answer of a sign-in or a sign-out is still on its way. */
const LATER = "~";

/** In a HEAD request that only asks if the page is still of the person at the browser. */
const ASK_HEADER = "X-Lvt-Ask";
const ASK_MS = 10_000;
/** How long an answer that is not of core must stay the same. See askCore. */
const APP_MS = 1000;
const FAULT_MS = 15_000;

/** Core writes it into each answer of a page. */
export const SOCKET_HEADER = "X-LiveTemplate-WebSocket";

/** The handler writes the name of the page here, on the wrapper. */
export const PAGE_ATTRIBUTE = "data-lvt-page";

/** With this in its address, core gives the full page, or its error. */
export const FULL_PAGE_PARAM = "lvt-wait=1";

/** Core writes this after the name of a page that does not have its slow data yet. */
export const WAITING_MARK = "~wait";

/** A load of this page ended the session, for example of a sign-out page. */
const END_MARK = "~end";

/** The name of a page. Behind it stand the key of the session, and a hash of the session and its user. */
const NAME = /^([^.~!]*)(?:!([\w-]{11,})[\w-]{11})?/;

/** The part of an answer that is there before its text. */
export type AnswerHead = Pick<Response, "status" | "headers" | "url" | "redirected">;

/**
 * Says to core which page of which browser sends a request. The name comes with the HTML,
 * and the first message brings `<name>.<id>`. The client gives back what it got last. An
 * older core gives no name, and then the client sends nothing.
 *
 * The name also says of which session and user the page is. Core refuses the page if a different
 * person is at the browser, because the page can have text of a user who signed out.
 */
export class PageToken {
  private text = "";

  /**
   * `isOf`: the page is of this session. `refused`: the page is of a different person, or
   * nobody knows it yet.
   */
  constructor(
    private readonly isOf: (session: string, isFromServer: boolean) => void = () => {},
    private readonly refused: (isKnown: boolean, answer: AnswerHead) => void = () => {},
  ) {}

  /** The client connects to a page that is in the document. It keeps the id of the same page. */
  connectTo(name: string | null): void {
    if (nameOf(this.text) !== nameOf(name ?? "")) this.newPage(name);
  }

  /** Also for the same address: it is a new page, so its id is not known yet. */
  newPage(name: string | null): void {
    this.text = name ?? "";
    if (this.session) this.isOf(this.session, false);
  }

  /** Core gave the page an id. */
  opened(token: string): void {
    this.text = token;
    if (this.session) this.isOf(this.session, true);
  }

  /** "" if the browser sends no cookie. */
  private get session(): string {
    return NAME.exec(this.text)?.[2] ?? "";
  }

  /**
   * Is `now`, the session of the browser, a different one than that of this open page? `isSettled`:
   * the client is done with its first connection, also if it failed.
   */
  isOver(now: string | null, isSettled: boolean): boolean {
    return !!now && (isSettled || this.canLoadAgain) && !this.endsSession && !!this.session && now !== this.session;
  }

  /**
   * After the end of its session, only a page with an id loads again. It was connected, so its
   * new load is young, and a page of a cache could load without end. And a new load of a page
   * that ends the session would sign out the next person.
   */
  get canLoadAgain(): boolean {
    return this.text.includes(".") && !this.text.includes(END_MARK);
  }

  /** The name of a page that has nothing yet. */
  get emptied(): string | null {
    const name = nameOf(this.text);
    return name ? name + (this.text.includes(END_MARK) ? END_MARK : "") + WAITING_MARK : null;
  }

  /** A load of this page ended the session. A second load would do it to the next person. */
  get endsSession(): boolean {
    return this.text.includes(END_MARK);
  }

  /** Reads if core refused the page, because maybe a different person is at the browser. */
  isRefused(answer: Response): boolean {
    const says = answer.status === 410 ? answer.headers.get(ENDED_HEADER) : null;
    if (says) this.refused(says !== LATER, answer);
    return !!says;
  }

  /**
   * Asks core if the page is still of the person at the browser. Undefined if core cannot say it
   * yet. An answer of the app itself, for example a redirect to its login page, is a no too, but
   * only if it stays for `staysFor` milliseconds. Middleware can answer before it sees the new login,
   * and an app says 401 also if only its login has a fault.
   */
  async askCore(address: string): Promise<{ isSame: boolean; staysFor?: number; answer?: AnswerHead } | undefined> {
    const headers = this.headers(address);
    if (!headers[PAGE_HEADER]) return { isSame: false };
    const end = new AbortController();
    const timer = setTimeout(() => end.abort(), ASK_MS);
    try {
      const answer = await fetch(address, {
        method: "HEAD", credentials: "include", cache: "no-store", redirect: "manual", signal: end.signal,
        headers: { ...headers, [ASK_HEADER]: "1" },
      });
      if (answer.status >= 500 || answer.status === 429 || answer.headers.get(ENDED_HEADER) === LATER) return undefined;
      const ends = answer.headers.has(ENDED_HEADER);
      const isSame = answer.ok && answer.headers.has(SOCKET_HEADER) && !ends;
      return { isSame, staysFor: isSame || ends ? 0 : answer.status === 401 ? FAULT_MS : APP_MS, answer };
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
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
    return this.text && !this.text.includes(".") ? [this.addTo(address), address] : [this.addTo(address)];
  }

  /**
   * For a request to `address`. A different origin gets none, because a new header needs its
   * permission, and an older server there can refuse. `n` is for an action whose answer can
   * come on the WebSocket.
   */
  headers(address: string, n?: number): Record<string, string> {
    if (!this.canSendTo(address)) return {};
    return { [PAGE_HEADER]: this.text, ...(n !== undefined && { [NUMBER_HEADER]: String(n) }) };
  }

  dialogHeader(address: string): Record<string, string> {
    return this.canSendTo(address) ? { [DIALOG_HEADER]: "1" } : {};
  }

  private canSendTo(address: string): boolean {
    return this.text !== "" && new URL(address, location.href).origin === location.origin;
  }
}

/** The new session of the browser, or "" if the answer does not say it. */
export function sessionIn({ headers }: Pick<Response, "headers">): string {
  const session = headers?.get(ENDED_HEADER) ?? ""; // some tests give no headers
  return session.length < 11 ? "" : session;
}

const nameOf = (text: string): string => NAME.exec(text)![1];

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
