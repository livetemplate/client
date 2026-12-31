/**
 * LiveTemplate TypeScript Client
 *
 * Reconstructs HTML from tree-based updates using cached static structure,
 * following the Phoenix LiveView optimization approach.
 */

import { warnDuplicateKeys } from "./dom/duplicate-keys";
import { NodeKeys } from "./utils/node-key";
import { rememberRows } from "./utils/chosen-files";
import { parsePage } from "./utils/parse-page";
import { decode, IS_PAGE, type ErrorMessage, type Message, type PageMessage, type ResultMessage, type UploadMessage } from "./state/decode";
import { WIRE } from "./state/wire";
import { setupToastClickOutside } from "./dom/directives";
import { EventDelegator } from "./dom/event-delegation";
import { LinkInterceptor } from "./dom/link-interceptor";
import { PageTags } from "./dom/page-tags";
import { ObserverManager } from "./dom/observer-manager";
import { LoadingIndicator } from "./dom/loading-indicator";
import { FormDisabler } from "./dom/form-disabler";
import { setupReactiveAttributeListeners } from "./dom/reactive-attributes";
import { setupInvokerPolyfill } from "./dom/invoker-polyfill";
import { setupHashLink, teardownHashLink, openFromHash } from "./dom/hash-link";
import { Curtain } from "./dom/curtain";
import { forgetRedacted, hydrateRedactedTokens, keepRedactedOf, redactFormData, redactOutgoingMessage, removeOldRedacted } from "./dom/redact";
import {
  attachRegistryRoot,
  detachRegistryRoot,
  disposeHandlers,
  disposeRegisteredHandlers,
  hasLiveRoots,
  installAttributeQueue,
  registerAttribute,
  runHandlers,
  runRegisteredHandlers,
  teardownRegisteredHandlers,
  teardownHandler,
  type AttributeHandler,
  type RegistryRoot,
  type SendFn,
} from "./attribute-registry";
import { registerBuiltinHandlers } from "./dom/builtin-handlers";
import { reportUnclaimedAttributes } from "./attribute-census";
import type { Merged } from "./state/merge";
import { TreeRenderer } from "./state/tree-renderer";
import { FormLifecycleManager } from "./state/form-lifecycle-manager";
import { attachEvents, type Act, type Events, type Forms } from "./events/attach";
import { TickFields } from "./utils/tick-fields";
import { NO_NUMBER, OpenActions, type ActionEnd, type EndedAction, type OpenAction } from "./state/open-actions";
import { InOrder } from "./state/in-order";
import { asPage, type PlacedMessage, SocketSequence } from "./state/socket-sequence";
import { errorParts, FULL_PAGE, Repair, type Reply, withoutLists } from "./state/repair";
import { Changes } from "./state/changes";
import { ScriptMoves } from "./dom/script-moves";
import { UserState, type Cause } from "./dom/user-state";
import { kindOf } from "./dom/controls";
import { originOf, setOrigin, type Origin as SentFrom } from "./state/origins";
import { fileInputs } from "./dom/form-methods";
import { DirectTexts, type TextWrite } from "./state/direct-text";
import { noteRows } from "./state/note-rows";
import { PageHooks } from "./state/page-hooks";
import { NeedsAllRows, PageMemory, patch } from "./state/patch";
import { fullHTML, render, rowIdsOf, type Rendered } from "./state/render";
import { Turns } from "./state/turns";
import { notApplied, UpdateRecord } from "./state/update-record";
import { BrowserSession } from "./transport/browser-session";
import { BY_PAGE, fetchInitialState, PAGE_GONE, WebSocketManager } from "./transport/websocket";
import { FULL_PAGE_PARAM, goesOverSocket, locationIn, newAddress, otherPage, PAGE_ATTRIBUTE, PAGE_HEADER, PageToken, placeOf, sessionIn, WAITING_MARK, withoutToken, worked } from "./transport/page-token";
import { UploadHandler } from "./upload/upload-handler";
import type {
  UploadCompleteHTTPMessage,
  UploadStartMessage,
  UploadStartResponse,
} from "./upload/types";
import type {
  LiveTemplateClientOptions,
  ResponseMetadata,
  TreeNode,
  UpdateResponse,
  UpdateRules,
} from "./types";
import { createLogger, Logger } from "./utils/logger";
import { call, cloneOf, dispatch, findAll, get, getAttribute, hasAttribute, isInPage, nodesIn, removeAttribute, setAttribute } from "./utils/read-node";
export { setupReactiveAttributeListeners } from "./dom/reactive-attributes";

// The public attribute-handler API. `registerAttribute` MUST be a module-level
// named export, not only a class static: the browser build runs
// `--global-name=LiveTemplateClient` over this module, so `window.LiveTemplateClient`
// is the module NAMESPACE object and `LiveTemplateClient.registerAttribute(...)`
// — the spelling every doc example uses — resolves to this export. The class
// itself sits at `LiveTemplateClient.LiveTemplateClient` in that build.
export { registerAttribute } from "./attribute-registry";
export { LIFECYCLE_EVENTS } from "./event-spec";
/** For a page with a connection of its own: it turns the acts of the user into actions, without a client. */
export { attachEvents } from "./events/attach";
export type { Act, End, Events, Page, Send } from "./events/attach";
export type {
  LifecycleEventName,
  FormLifecycleEvent,
  FormLifecycleEventName,
  PendingEvent,
  UpdatedEvent,
  TopicErrorEvent,
  ConnectionEventName,
  UploadEventName,
} from "./event-spec";
export type {
  AttributeHandler,
  DeclarativeHandler,
  LowLevelHandler,
  ElementContext,
  SetupContext,
  SendFn,
  HandlerCategory,
} from "./attribute-registry";

/** Core counts these messages, see SocketSequence. */
function hasPlace(message: Message): message is PlacedMessage {
  return message.kind === "page" || message.kind === "result" || (message.kind === "error" && message.code === "render");
}

/** Core can have the action of a request that ended this way. The other refusals come from core. */
function canBeAtCore(error: unknown): boolean {
  const status = (error as { status?: number }).status;
  return status === undefined || (status >= 502 && status <= 504);
}

function wrapperSelector(wrapper: Element | null): string {
  return `[data-lvt-id="${(wrapper && getAttribute(wrapper, "data-lvt-id"))?.replace(/[\\"]/g, "\\$&")}"]`;
}

/** An answer after a redirect. Another page of the app can also answer with JSON, which is no message. */
function decodePage(text: string): PageMessage | undefined {
  try {
    const message = decode(text);
    return message.kind === "page" ? message : undefined;
  } catch {
    return undefined;
  }
}

/** The result of an action for which the server has no page. */
function failed(action: string | undefined, text = "The request failed. Please try again."): ResponseMetadata {
  return { success: false, errors: { _general: text }, action };
}

/** After this time without a message, the socket that has the answer to a form is dead. */
const POSTED_ANSWER_MS = 5000;

/** So long a link waits for the answer to a save, because the next page must have the text. */
const LONGEST_SAVE_MS = 1000;

/** Where a message comes from. */
interface Origin {
  overSocket?: boolean;
  /** An answer over HTTP comes again, after the full page of the socket. */
  again?: boolean;
}

/** An update of the server on its way through `updateDOM`, which a page can replace. */
interface SentUpdate {
  readonly cause: Cause;
  /** Set as soon as the client changes the page. */
  rules?: UpdateRules;
}

const UPLOAD_REFUSED = "The server refused the upload";

/** Why the app refused an upload. Its action is upload_<field>_complete. */
function refusalOf({ errors, action }: ResponseMetadata): string {
  const field = /^upload_(.*)_complete$/.exec(action ?? "")?.[1] ?? "";
  return errors?.[field] ?? Object.values(errors ?? {})[0] ?? UPLOAD_REFUSED;
}

function decide({ z }: UpdateRules, rule: string): void {
  z.push({ rule, at: "Page", applied: true, because: "" });
}

/** The page is compared again, because the first way did not work. */
function decideAgain(rules: UpdateRules, because: string): void {
  Object.assign(rules.z[0], { applied: false, because });
  decide(rules, "z8");
}

/** Whether a message has some HTML of the template. */
function hasStatics(node: any): boolean {
  if (!node || typeof node !== "object") return false;
  return Array.isArray(node.s) || Object.values(node).some(hasStatics);
}

/** The fields of a form that goes as multipart. A name with more than one value has a list. */
/** The data of a submit with files, or null. Core reads the action and the button from it. */
function formWithFiles(form: HTMLFormElement, submitter: HTMLButtonElement | undefined, action: string): FormData | null {
  if (!fileInputs(form).some((input) => !input.hasAttribute("lvt-upload") && input.files?.length)) return null;
  // Not `new FormData(form, submitter)`, which older browsers do not have.
  const data = new FormData(form);
  if (submitter?.name) data.set(submitter.name, submitter.value);
  data.set("lvt-action", action);
  if (submitter?.name) data.set("lvt-submitter", submitter.name);
  return data;
}

function fieldsOf(form: FormData): Record<string, unknown> {
  const fields = new Map<string, unknown[]>();
  form.forEach((value, name) => {
    const values = fields.get(name);
    if (values) values.push(value);
    else fields.set(name, [value]);
  });
  return Object.fromEntries(Array.from(fields, ([name, values]) => [name, values.length > 1 ? values : values[0]]));
}

/** What the client knows about a message that it sends. */
type Known = Pick<OpenAction, "submission" | "element" | "automatic" | "upload">;
type Sent = { -readonly [K in keyof Known]: Known[K] } & { readonly n: number; from?: SentFrom };

/**
 * Whether to show the error of a request for a page: a 4xx at once, another error after the
 * third try. 502, 503 and 504 get five tries, about half a minute, because a proxy or a server
 * that starts again answers so. Status is 0 if no answer came, and then the browser has no
 * error page to show.
 */
const isLasting = (status: number, tries: number): boolean =>
  (status >= 400 && status < 500) ||
  (status !== 0 && tries >= ([502, 503, 504].includes(status) ? 5 : 3));

/** A message that the client gives to `send`, which a page can replace. */
interface Passed {
  message: any;
  known: Known;
  /** The message went out, or a copy with its name. */
  isOut: boolean;
  /** A message with a different name went out. */
  other?: Sent;
}

export class LiveTemplateClient {
  private readonly treeRenderer: TreeRenderer;
  private readonly nodeKeys = new NodeKeys();
  private readonly turns: Turns;
  /** The page does not show the tree: an update waits or failed. */
  private domBehindState = false;
  /**
   * What an element of the page shows. It is older than the tree of `treeRenderer` when an
   * update waits, and it stays as it is after an error, also if Patch changed a part.
   */
  private shown: { element: Element; tree: TreeNode } | undefined;
  /** What Patch remembers of the page: also the elements that did not take their last update. */
  private memory = new PageMemory(this.nodeKeys);
  /** The stage of the update that runs now. */
  private stage: "merge" | "render" | "patch" = "merge";
  /** Without it, the next look for lvt-* attributes reads the full page. */
  private changes: Changes | undefined;
  /** The changes of the update that runs now, for the look after it. */
  private lookAt: Changes | undefined;
  /** The handlers start again, so the next look for lvt-* attributes reads the full page. */
  private looksAtAll = false;
  /** The same for `events`. They read the full page in `connect`, so they need only what is new since then. */
  private eventsLookAt: Changes | undefined;
  /** What the user typed in an editor of the page, until the user leaves it. */
  private readonly edited = new Set<Node>();
  /** What scripts moved for the actions that wait, so that it goes back if one is refused. */
  private readonly scriptMoves = new ScriptMoves(() => this.changes?.flush(), (lists) => this.toServerOrder(lists));
  private readonly texts = new DirectTexts();
  /** What the user made in the page, and the rule for it. */
  private readonly user = new UserState({
    newest: () => this.actions.newest,
    wrote: (el) => {
      this.events?.forget(el);
      if (el instanceof HTMLInputElement && el.type === "file") this.uploadHandler.inputEmptied(el);
    },
    writesTicks: (name) => this.ticks.has(name),
    served: () => this.shown && parsePage(this.shown.element, fullHTML(this.shown.tree)),
    ruleOf: (el) => this.record?.ruleOf(el),
    unknownName: (name) => this.logger.warn(`ctx.ResetField: no field, <details>, dialog or popover has the name or the id "${name}"`),
  });
  /** The next first tree is of a new connection. */
  private awaitsFirstTree = false;
  /** The replies that ended while the page did not show them. The next full page can have their values. */
  private endedUnseen: EndedAction[] = [];
  /** By the tree: the updates of the server. An update of a page script is a push. */
  private readonly sent = new WeakMap<TreeNode, SentUpdate>();
  /** The one that the page gets now. */
  private sentNow: SentUpdate | undefined;
  /** The last action whose fields the rule knows. */
  private lastNoted = 0;
  private readonly logger: Logger;

  // Transport properties
  private readonly browserSession = new BrowserSession(() => this.getLiveUrl(), () => this.checkSession());
  private readonly pageToken = new PageToken(
    (session, isFromServer) => {
      keepRedactedOf(session, isFromServer);
      if (isFromServer) this.browserSession.set(session);
    },
    (isKnown, answer) => {
      if (!isKnown) return void this.askWho();
      this.browserSession.set(sessionIn(answer));
      this.sessionEnded({ now: true });
    },
  );
  /** Set while nobody knows if the person of this page is still at the browser, see askWho. */
  private doubt: { isOver: Promise<void>; end: () => void; askNow: () => void } | null = null;
  /** The session of the browser for which core said that the page stays, and when it said so. */
  private movesTo: string | null = null;
  private stayedAt = -Infinity;
  /** The requests that wait for their answer. Each can bring the cookies of a sign-in. */
  private posts = 0;
  private readonly curtain = new Curtain({ get: () => document.title, set: (title) => this.setDocumentTitle(title) });
  private webSocketManager: WebSocketManager;
  public ws: WebSocket | null = null;
  private wrapperElement: Element | null = null;
  private options: LiveTemplateClientOptions;
  private useHTTP: boolean = false; // True when WebSocket is unavailable
  // Messages sent while connect() is still choosing a transport. Handlers arm
  // on the SSR'd markup before the handshake, so a click can land before there
  // is anywhere to send it; null outside that window.
  private pendingSends: { message: any; sent: Sent; send: unknown }[] | null = null;
  // Bumped by each connect() and by disconnect(). A connect() whose generation
  // is stale when its handshake returns was superseded or torn down, so it
  // stops there: it must neither end a later connect's queue window nor set up
  // listeners on a disconnected client.
  private connectGeneration: number = 0;
  // Bumped by disconnect(): the answer to an earlier request is for a page that went away.
  private page = 0;
  // Set once a connect() has chosen a transport; cleared by disconnect(). While
  // false the browser keeps the form submits (events/forms.ts).
  private transportChosen: boolean = false;

  /** What the user does in the wrapper (events/attach.ts), and what ends it. */
  private events?: { root: Element; stop: AbortController } & Events;
  /** The controller has a method Change(). */
  private hasChange = false;
  private readonly ticks = new TickFields();
  /** By the number of an act: the submission that waits for its answer. */
  private readonly submissionOf = new Map<number, number>();
  /** The fields whose lost save of Change() goes out one more time, after the next update. */
  private readonly toRepeat = new Set<Element>();
  /** Those that have their one more time. */
  private readonly repeated = new WeakSet<Element>();
  private isRepeating = false;
  /** The events code is in an update. */
  private isShowing = false;

  private eventDelegator: EventDelegator;
  private linkInterceptor: LinkInterceptor;
  private observerManager: ObserverManager;
  private formLifecycleManager: FormLifecycleManager;
  private loadingIndicator: LoadingIndicator;
  private formDisabler: FormDisabler;
  private uploadHandler: UploadHandler;

  /**
   * Built-in handlers that close over a per-client object rather than module
   * state, so they cannot live in the module-level registry. Kept separate
   * (not registered) so that two clients on one page don't register the same
   * handler twice, and so the public registry stays exactly what the page
   * declared.
   */
  private instanceHandlers: AttributeHandler[];

  /**
   * What `send` must know beside the message. A page can replace `send` and pass
   * on only the message, so this is not a parameter of it.
   */
  private readonly sends = new WeakMap<object, Partial<Sent>>();
  private passed: Passed | undefined;

  private readonly actions = new OpenActions((end) => this.actionEnded(end));
  /** The uploads whose answer can come over the socket. Each gets it, or nothing if it is lost. */
  private readonly uploadEnds = new Map<number, (meta?: ResponseMetadata) => void>();

  /** The answers over HTTP that the page shows and that a full page can lack, while a late one can come. */
  private shownAnswers: Reply[] = [];
  /** Without a WebSocket: the answers that a late one belongs to. */
  private readonly inOrder = new InOrder();
  private readonly sequence = new SocketSequence({
    act: (message) => this.act(message, { overSocket: true }),
    useResult: (message) => this.useResult(message),
    lost: (result) => this.updateIsLost(result),
    askForFullPage: () => void this.askWithRequest(),
  });
  /** Waits for what core says about an action, see serverHas. */
  private readonly questions = new Map<number, (has: boolean) => void>();
  /** The last action that started before the socket opened. The first tree is newer than a late answer to it. */
  private beforeSocket = 0;

  /** Set while the page changes only for its uploads, see UpdateResponse.uploads. */
  private keepsFiles = false;

  /**
   * One `send` for the client's whole life, so the per-render dispatch does not
   * allocate a closure on every render. It delegates to `this.send`, which
   * resolves the transport at call time — so a context holding this stays
   * correct across a reconnect without the registry re-keying anything.
   */
  private readonly boundSend: SendFn = (message) => this.send(message);

  /**
   * This client's face to the registry, so a handler registered AFTER connect
   * can immediately catch up against the live DOM instead of waiting for the
   * next render. An accessor, not a field: the wrapper is reassigned on
   * cross-handler navigation, so reading it at call time is what keeps a
   * late-registered handler pointed at the current one.
   */
  private registryRoot: RegistryRoot = {
    root: () => this.wrapperElement,
    // Reuses boundSend rather than allocating a second identical closure.
    // Field initializers run in declaration order, so boundSend above is
    // already assigned, and it is readonly — this cannot go stale.
    send: this.boundSend,
    // A handler declaring delegatedEvents registered while this client is
    // live: re-run delegation so the new types get document listeners too.
    // Idempotent — each type's previous listener is replaced, not stacked.
    handlers: () => this.instanceHandlers,
  };

  // Initialization tracking for loading indicator
  private isInitialized: boolean = false;
  private wireWarned = false;
  private fullPageRequest = 0;
  private readonly repair = new Repair({
    ask: (newer) => this.askForFullPage(newer),
    use: (replies) => {
      this.endedUnseen.push(...replies.flatMap((reply) => this.endsOf(reply)));
      this.useReplies(replies, undefined, true);
      for (const { meta, used } of replies) if (meta && !used) this.dispatchUpdated(meta, { ok: false, y: [], z: [] });
    },
    showRest: (reply) => this.showRest(reply),
    gaveUp: () => {
      this.logger.error("The page does not show the state of the server.");
      if (this.wrapperElement) dispatch(this.wrapperElement, new CustomEvent("lvt:error", { detail: { code: "update_failed", errors: {} } }));
    },
  });
  private pageTags: PageTags | undefined;

  // Message tracking for deterministic E2E testing
  private messageCount: number = 0;
  /** The record of the update that runs now, when core records updates. */
  private record: UpdateRecord | undefined;

  // Cross-handler navigation: track the latest in-flight connect() so a
  // subsequent navigation can supersede an earlier one. Incremented on
  // each cross-handler navigation; handlers check the epoch to avoid
  // applying stale connection results.
  private navigationEpoch: number = 0;

  // Override for the live URL used by HTTP send and multipart methods.
  // Updated on cross-handler navigation so HTTP requests go to the new
  // handler path. When null, falls back to options.liveUrl. We avoid
  // mutating the options object so callers holding a reference don't
  // observe side-effects.
  private liveUrlOverride: string | null = null;

  // Visibility-based reconnection: when the browser tab returns from
  // background (iOS app switch, Android task switch), the WebSocket is
  // often silently dead. These fields drive a one-shot reconnect on
  // the visibilitychange event, independent of autoReconnect (which
  // guards against retry loops on persistent network failures).
  // Handlers are stored as instance properties so disconnect() can
  // remove them — without that, SPAs that build a new client per route
  // accumulate listeners that hold closures over destroyed instances.
  private visibilityHandlerAttached: boolean = false;
  private hiddenAt: number = 0;
  private reconnecting: boolean = false;
  private visibilityHandler: (() => void) | null = null;
  private pageshowHandler: ((e: PageTransitionEvent) => void) | null = null;
  private visibilityReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private onlineHandler: (() => void) | null = null;
  private beforeUnloadHandler: (() => void) | null = null;
  private leftAt = -Infinity; // when the browser last began to go to a different page

  // Lost-WebSocket recovery (#160): a RE-connect that failed because the
  // network was down. Actions keep going over HTTP (useHTTP stays true), but the
  // heartbeat tick, a return to visible, pageshow and `online` retry the socket
  // — before #160 every one of those skipped HTTP mode and the page froze.
  private static readonly MAX_WS_RETRY_MS = 5 * 60 * 1000;
  private wsRetryFailures: number = 0; // > 0 ⇔ the socket is lost
  private wsRetryAt: number = 0;

  private get wsLost(): boolean {
    return this.wsRetryFailures > 0;
  }

  // Liveness heartbeat: an app-level ping/pong the client drives to detect a
  // dead OR zombie socket (a socket that still reports OPEN but whose TCP is
  // gone — a documented iOS/mobile behaviour that fires no `close` event, so
  // neither onDisconnected nor visibilitychange can catch it). Every tick sends
  // {action:"__ping__"} and expects a {pong:true} within a fraction of the
  // interval; a missing pong ⇒ reconnect (which re-syncs via the server's
  // push-on-connect render).
  //
  // ON BY DEFAULT at DEFAULT_HEARTBEAT_MS — a socket that silently dies should
  // recover everywhere, not only in apps that remembered to opt in. Tune or
  // OPT OUT with `data-lvt-heartbeat-ms`: "0" disables it, any value ≥ 1000 sets
  // the interval. The retry cadence is one interval (bounded by `reconnecting`),
  // so this is a gentle self-heal, not the tight loop `autoReconnect` guards.
  private static readonly DEFAULT_HEARTBEAT_MS = 20000;
  private static readonly SESSION_ENDED_MS = 1000;
  // How long a page that the user sees stays there while the client asks who is at the browser.
  private static readonly DOUBT_MS = 300;
  // How long core waits for the answer of a sign-in or a sign-out to arrive.
  private static readonly ANSWER_MS = 15_000;
  // How long an answer that is not of core must stay the same.
  private static readonly APP_MS = 1000;
  // How long an answer to a form or a link can take. After it, the page probably stays.
  private static readonly LEAVE_MS = 30_000;
  private heartbeatMs: number = LiveTemplateClient.DEFAULT_HEARTBEAT_MS;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pongDeadlineTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: LiveTemplateClientOptions = {}) {
    const { logger: providedLogger, logLevel, debug, ...restOptions } = options;
    const resolvedLevel = logLevel ?? (debug ? "debug" : "info");
    const baseLogger = providedLogger ?? createLogger({ level: resolvedLevel });

    if (providedLogger) {
      if (logLevel) {
        providedLogger.setLevel(logLevel);
      } else if (debug) {
        providedLogger.setLevel("debug");
      }
    } else {
      baseLogger.setLevel(resolvedLevel);
    }

    this.logger = baseLogger.child("Client");

    this.options = {
      autoReconnect: false, // Disable autoReconnect by default to avoid connection loops
      reconnectDelay: 1000,
      // liveUrl captures the current page URL (path + search) so the
      // initial WebSocket handshake reaches the server with the same
      // query params Mount saw on the HTTP GET. This is intentional —
      // without the search, the WS-side Mount re-runs with empty data
      // and drifts state from the HTTP render.
      //
      // For *same-handler* SPA navigation (changing query params on
      // the same path), the client does NOT reconnect — instead it
      // sends an in-band {action:"__navigate__", data:<params>} message
      // over the existing WebSocket, and the server re-runs Mount with
      // the new data. See sendNavigate() and handleNavigationResponse()
      // for the SPA path. Cross-handler SPA navigation still does the
      // fetch-and-replaceChildren+reconnect dance.
      liveUrl: window.location.pathname + window.location.search,
      ...restOptions,
    };

    this.instanceHandlers = [
      {
        // File-input upload wiring. An attribute scan like any other, but it
        // needs this client's UploadHandler, so it is instance-bound.
        name: "lvt-upload",
        selectors: ['input[type="file"][lvt-upload]'],
        claims: ["lvt-upload", "lvt-upload-with"],
        category: "wire-idempotent",
        // SSR'd inputs are on screen before any render adds nodes, so without
        // the connect pass AutoUpload-on-select silently no-ops (issue #453).
        // initializeFileInputs is WeakMap-guarded, so re-running never
        // double-binds.
        runOnConnect: true,
        setup: ({ scanRoot }) => this.uploadHandler.initializeFileInputs(scanRoot),
      },
    ];

    this.treeRenderer = new TreeRenderer();
    this.turns = new Turns(this.logger);

    this.formLifecycleManager = new FormLifecycleManager({
      newest: () => this.actions.newest,
      isNewer: (control, n) => this.user.isNewer(control, n),
      reset: (control) => this.user.reset(control),
      unlocked: () => this.user.focus.unlocked(),
    }, (submission) => this.submissionEnded(submission));
    this.loadingIndicator = new LoadingIndicator();
    this.formDisabler = new FormDisabler();

    // Initialize upload handler
    this.uploadHandler = new UploadHandler(
      (message) => this.passOn(message, { automatic: true }),
      {
        onProgress: (entry) => {
          // Trigger DOM update to refresh upload progress
          if (this.wrapperElement) {
            dispatch(this.wrapperElement, new CustomEvent("lvt:upload:progress", {
                detail: { entry },
              }));
          }
        },
        onComplete: (uploadName, entries) => {
          this.logger.info(`Upload complete: ${uploadName}`, entries);
          if (this.wrapperElement) {
            dispatch(this.wrapperElement, new CustomEvent("lvt:upload:complete", {
                detail: { uploadName, entries },
              }));
          }
        },
        onError: (entry, error) => {
          this.logger.error(`Upload error for ${entry.id}:`, error);
          if (this.wrapperElement) {
            dispatch(this.wrapperElement, new CustomEvent("lvt:upload:error", {
                detail: { entry, error },
              }));
          }
        },
        postMultipartUpload: (formData, signal) =>
          this.postUploadMultipart(formData, signal),
        isConnected: () =>
          !this.useHTTP && this.webSocketManager.getReadyState() === 1,
        postUploadStart: (message, signal) =>
          this.postUploadStartHTTP(message, signal),
        postUploadComplete: (message, signal) =>
          this.postUploadCompleteHTTP(message, signal),
      }
    );

    this.eventDelegator = new EventDelegator(
      { getWrapperElement: () => this.wrapperElement },
      this.logger.child("EventDelegator")
    );

    this.linkInterceptor = new LinkInterceptor(
      {
        getWrapperElement: () => this.wrapperElement,
        ownsPage: () => this.ownsPage,
        handleNavigationResponse: (html: string, destinationHref: string) =>
          this.handleNavigationResponse(html, destinationHref),
        sendNavigate: (href) => this.sendNavigate(href),
        leaving: () => {
          this.events?.flush();
          return this.actions.saved(LONGEST_SAVE_MS);
        },
        // Only take the in-band fast path when the WS is actually OPEN.
        // If WS is CONNECTING or CLOSED, falling through to the normal fetch
        // path is safer: pushState fires after the fetch resolves (not before),
        // so the browser URL never gets ahead of server state.
        canSendNavigate: () =>
          !this.useHTTP &&
          this.webSocketManager.getReadyState() === 1 /* WebSocket.OPEN */,
        // Core then gives the page at once, and the new connection brings the result of slow
        // work. Without a WebSocket, nothing would bring it.
        pageHeaders: (href: string) => (this.useHTTP ? {} : this.pageToken.headers(href)),
      }
    );

    this.observerManager = new ObserverManager(
      {
        getWrapperElement: () => this.wrapperElement,
        send: (message: any) => this.passOn(message, { automatic: true }),
      },
      this.logger.child("ObserverManager")
    );

    this.webSocketManager = new WebSocketManager({
      options: this.options,
      pageToken: this.pageToken,
      logger: this.logger.child("Transport"),
      onConnected: () => {
        this.ws = this.webSocketManager.getSocket();
        this.awaitsFirstTree = true;
        this.shownAnswers = [];
        this.beforeSocket = this.actions.newest;
        this.logger.info("WebSocket connected");
        if (typeof document !== "undefined" && document.hidden) this.ping(); // opened in the background

        // Clear flash-related query params from URL to prevent stale flash on reload
        // This handles the redirect pattern: /auth?error=invalid_credentials
        if (this.ownsPage) this.clearFlashQueryParams();

        this.options.onConnect?.();
        if (this.wrapperElement) dispatch(this.wrapperElement, new Event("lvt:connected"));
        // Arm the liveness heartbeat on every (re)connect. Idempotent, and a
        // no-op unless the app opted in via data-lvt-heartbeat-ms.
        this.startHeartbeat();
      },
      onDisconnected: (isSessionOver) => {
        this.questions.forEach((end) => end(false));
        this.sequence.close();
        this.ws = null;
        // The saves that wait go out now, into the page that the user still sees. After a sign-out,
        // they would go out as the next user.
        if (!isSessionOver) this.events?.flush();
        this.repair.closed();
        this.actions.socketClosed();
        this.uploadHandler.connectionLost();
        this.logger.info("WebSocket disconnected");
        this.options.onDisconnect?.();
        if (this.wrapperElement) dispatch(this.wrapperElement, new Event("lvt:disconnected"));
        // The full page went away with the socket. A new connection brings its own, and
        // after this call a close by the client itself is complete.
        queueMicrotask(() => {
          if (this.repair.waits) this.askForFullPage();
        });
      },
      onSessionEnded: (why) => {
        if (why === BY_PAGE) this.sessionEnded({ byPage: true });
        else if (why === PAGE_GONE) this.sessionEnded();
        else void this.askWho();
      },
      onMessage: (text) => this.receive(text),
      onReconnectAttempt: () => {
        this.logger.info("Attempting to reconnect...");
      },
      onError: (error) => {
        this.logger.error("WebSocket error:", error);
        this.options.onError?.(error);
      },
    });
  }

  /**
   * Registers a custom `lvt-*` attribute handler.
   *
   * Static, not an instance method, and that is not an accident: under the
   * documented `<script defer>` load pattern autoInit() has already
   * constructed and connected a client by the time a second script evaluates,
   * so there is no pre-init instance to call a method on — and a separate IIFE
   * bundle reaches core only through the global. Registering after a client
   * exists is fully supported: the handler catches up against every live
   * wrapper immediately.
   *
   * Mirrors the module-level `registerAttribute` export. The IIFE build sets
   * `--global-name=LiveTemplateClient` on the module namespace, so a page
   * script calls `LiveTemplateClient.registerAttribute(handler)` and reaches
   * the named export; this static is the path for ESM consumers who imported
   * the class alone.
   */
  static registerAttribute(handler: AttributeHandler): void {
    registerAttribute(handler);
  }

  /**
   * Connects the app of the page when the DOM is ready. browser.ts calls it, so a script tag needs
   * no code. The library starts nothing.
   */
  static autoInit(): void {
    const autoInitLogger = createLogger({ scope: "Client:autoInit" });
    const init = () => {
      const wrapper = document.querySelector("[data-lvt-id]");
      if (wrapper) {
        // Debug mode: opt in with `data-lvt-debug` on the wrapper, falling back
        // to <body>. Presence turns it on; "false" keeps it off.
        const debugAttr =
          getAttribute(wrapper, "data-lvt-debug") ??
          (document.body && getAttribute(document.body, "data-lvt-debug")) ??
          null;

        const client = new LiveTemplateClient({
          debug: debugAttr !== null && debugAttr !== "false",
        });
        client.wrapperElement = wrapper;

        // Check if loading indicator should be shown
        const shouldShowLoading =
          getAttribute(wrapper, "data-lvt-loading") === "true";
        if (shouldShowLoading) {
          client.loadingIndicator.show();
          client.formDisabler.disable(client.wrapperElement);
        }

        // Per-action loading indicator: opt-in via the
        // `data-lvt-loading-debounce-ms="<N>"` attribute. Read from the
        // wrapper first (server-set), then fall back to `<body>` —
        // because the wrapper is auto-injected by the framework, template
        // authors typically place the attribute on body themselves. The
        // attribute arms a timer on every `lvt:pending` and shows the
        // loading bar if it fires before `lvt:updated` arrives — used to
        // mask round-trip latency without flashing a bar on instant
        // responses.
        const debounceAttr =
          getAttribute(wrapper, "data-lvt-loading-debounce-ms") ??
          (document.body && getAttribute(document.body, "data-lvt-loading-debounce-ms")) ??
          null;
        // Pre-validate as a pure integer string: parseInt is lenient
        // and would accept "200abc" as 200, silently masking a typo.
        if (debounceAttr !== null && /^\d+$/.test(debounceAttr)) {
          const debounceMs = parseInt(debounceAttr, 10);
          if (Number.isFinite(debounceMs) && debounceMs >= 0) {
            // Defer wiring until after the first `lvt:updated`. If we
            // wired it now and `data-lvt-loading="true"` is also set,
            // the initial-connect bar would be up when the first
            // user-initiated `lvt:pending` fires (no debounce armed,
            // since `bar !== null`), and the very next `lvt:updated` —
            // which is the initial payload, not the action response —
            // would decrement the count to zero and consume the
            // action's pending credit. Waiting one render makes the
            // per-action machinery start in steady state.
            call(wrapper, "addEventListener", "lvt:updated", () => {
                client.loadingIndicator.enablePerActionIndicator(debounceMs);
              }, { once: true, capture: true });
          }
        }

        // Liveness heartbeat: ON by default (see the field). Override via
        // `data-lvt-heartbeat-ms` on the wrapper (server-set), falling back to
        // <body> like the debounce attr: "0" opts OUT, any value ≥ 1000 sets the
        // interval. An absent/typo'd value keeps the default. The 1s floor avoids
        // a pathological tight ping loop from a fat-fingered "20" etc.
        const heartbeatAttr =
          getAttribute(wrapper, "data-lvt-heartbeat-ms") ??
          (document.body && getAttribute(document.body, "data-lvt-heartbeat-ms")) ??
          null;
        if (heartbeatAttr !== null && /^\d+$/.test(heartbeatAttr)) {
          const hb = parseInt(heartbeatAttr, 10);
          if (hb === 0 || hb >= 1000) {
            client.heartbeatMs = hb;
          }
        }

        client.connect().catch((error) => {
          autoInitLogger.error("Auto-initialization connect failed:", error);
        });

        // Expose as global for programmatic access
        (window as any).liveTemplateClient = client;
      }
    };

    // Initialize when DOM is ready
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init);
    } else {
      init();
    }
  }

  /** Takes a message of the socket. */
  private receive(text: string): void {
    this.socketLives(); // also if it is no message that the client can read
    const message = decode(text);
    if (message.kind === "page" && message.update.place) this.sequence.start(message.update.place);
    else if (hasPlace(message) && this.sequence.arrive(message)) return;
    this.act(message, { overSocket: true });
  }

  /** Ends the action of a message whose tree is for a different page. */
  private useResult(message: PageMessage | ErrorMessage): void {
    if (message.kind === "error") {
      this.act(message, { overSocket: true });
      return;
    }
    const { meta, answers, reset, read } = message.update;
    if (meta && answers !== undefined && !this.actions.waits(answers)) return;
    if (meta) this.act({ ...message, update: { tree: {}, meta, answers, reset, read } }, { overSocket: true });
  }

  /** The request ended without the update, so only the full page is right. */
  private updateIsLost(result: ResultMessage): void {
    const message = asPage(result);
    if (this.webSocketManager.getReadyState() !== WebSocket.OPEN) {
      this.useResult(message); // the new socket brings the page
      return;
    }
    const reply = this.replyIn(message, { overSocket: true });
    if (this.repair.takes(message, reply)) this.repair.took(false, reply);
  }

  /**
   * An answer for a socket that is gone. If the new socket is open, it brings what the action
   * changed. If not, the page shows the answer until the new socket opens.
   */
  private takeOldAnswer(message: PageMessage): void {
    const hasSocket = this.isInitialized && this.webSocketManager.getReadyState() === WebSocket.OPEN;
    if (message.update.tree.s && !hasSocket) this.act(message, { overSocket: true });
    else this.useResult(message);
  }

  /** The socket brings nothing, but requests work. */
  private async askWithRequest(): Promise<void> {
    const n = this.actions.next();
    const { page } = this;
    this.sequence.request(n);
    try {
      const body = JSON.stringify({ action: FULL_PAGE });
      const response = await this.post("The request for the full page", body, { "Content-Type": "application/json" }, { n });
      const text = await this.read(response, n);
      if (page === this.page) this.takeUpdate(response, text);
    } catch (error) {
      if (page !== this.page) return;
      this.logger.warn("The full page did not come:", error);
      this.onHeartbeatDead("the page has no connection on the server");
    } finally {
      this.sequence.requestEnded(n);
    }
  }

  /** Gives the page the update of an answer with a place on the socket. */
  private takeUpdate(response: Response, text: string): void {
    const message = decode(text);
    if (message.kind !== "page") throw new Error("The answer has no update");
    this.showNewAddress(response);
    if (!this.sequence.answer(placeOf(response), message)) this.takeOldAnswer(message);
  }

  /** The text of an answer. Each part of it says that the request lives. */
  private async read(response: Response, n: number): Promise<string> {
    const reader = response.body?.getReader?.();
    if (!reader) return response.text();
    const decoder = new TextDecoder();
    for (let text = ""; ; ) {
      const { done, value } = await reader.read();
      this.sequence.hears(n);
      if (done) return text + decoder.decode();
      text += decoder.decode(value, { stream: true });
    }
  }

  /** A request ended without the answer of core. Does core have its action? Then the socket brings the result. */
  private serverHas(n: number): Promise<boolean> {
    if (this.useHTTP || this.webSocketManager.getReadyState() !== WebSocket.OPEN) return Promise.resolve(false);
    return new Promise((resolve) => {
      const end = (has: boolean) => {
        clearTimeout(timer);
        this.questions.delete(n);
        resolve(has);
      };
      const timer = setTimeout(() => end(false), POSTED_ANSWER_MS);
      this.questions.set(n, end);
      this.ping(n);
    });
  }

  /** Each ping says if the user sees the page. The server refreshes a hidden page rarely. */
  private ping(n?: number): void {
    const hidden = (typeof document !== "undefined" && document.hidden) || undefined;
    this.webSocketManager.send(JSON.stringify({ action: "__ping__", n, data: { wire: WIRE, hidden } }));
  }

  /** Acts on one message of the server, whichever transport brought it. */
  private act(message: Message, from: Origin = {}): void {
    switch (message.kind) {
      case "pong": // mostly it only says that the socket lives, see receive
        if (message.n !== undefined) this.questions.get(message.n)?.(message.has === true);
        return;
      case "result":
        return; // see SocketSequence
      case "error":
        this.actOnError(message, from);
        return;
      case "upload":
        this.actOnUpload(message);
        return;
      case "page":
        this.actOnPage(message, from);
    }
  }

  /**
   * The form lifecycle also has an `lvt:error`, on the form and with the reply. This one
   * is on the wrapper, and an app reads its code. It has errors too, so that one listener can
   * read both events. The page and the connection stay.
   */
  private actOnError({ code, topic, message, answers }: ErrorMessage, from: Origin): void {
    const errors = message ? { _general: message } : {};
    if (this.wrapperElement) dispatch(this.wrapperElement, new CustomEvent("lvt:error", { detail: { code, topic, message, answers, errors } }));
    // Often it is about a later result, and the action ended before.
    if (!from.overSocket || answers === undefined || !this.actions.waits(answers)) return;
    const { action, submission = 0 } = this.actions.get(answers)!;
    const meta = failed(action, message);
    this.useReplies([{ meta, answers, submission }]);
    this.dispatchUpdated(meta, { ok: true, y: [], z: [] });
  }

  /**
   * Changes the page, then the title of the tab and the attributes of <html> and
   * <body>. The server sends these only when a tag with an action changed. The title
   * is plain text, and document.title never parses it as HTML.
   */
  private actOnPage(message: PageMessage, from: Origin): void {
    this.turns.take(() => this.useMessage(message, from));
  }

  private useMessage(message: PageMessage, from: Origin): void {
    const { update } = message;
    if (!this.isInitialized) {
      this.loadingIndicator.hide();
      this.formDisabler.enable(this.wrapperElement);
      if (this.wrapperElement) removeAttribute(this.wrapperElement, "data-lvt-loading");
      this.isInitialized = true;
      // Re-run after first render — setupHashLink()'s internal call
      // fired before server content existed in the DOM.
      if (this.ownsPage) openFromHash();
    }
    if (update.page) this.pageToken.opened(update.page);
    const element = this.wrapperElement;
    if (!element) return;
    const reply = this.replyIn(message, from);
    const before = this.getTreeState();
    if (!this.repair.takes(message, reply, this.shownAnswers)) {
      if (update.number !== undefined) this.sendRecord(notApplied(message), from.overSocket);
      return;
    }
    if (update.tree.s) this.compareWire(update.wire);
    if (update.meta?.capabilities) {
      this.hasChange = update.meta.capabilities.includes("change");
    }
    if (update.meta?.attributes) {
      reportUnclaimedAttributes(update.meta.attributes, this.instanceHandlers);
    }
    this.ticks.note(update.tree);

    const cause = { ...this.causeOfPage(message, reply), uploads: update.uploads };
    const record = update.number === undefined ? undefined : new UpdateRecord(element, message, before);
    this.record = record;
    let shown: UpdateRules | undefined;
    try {
      shown = this.updateInTurn(element, update.tree, cause);
    } finally {
      this.record = undefined;
    }
    const rules: UpdateRules = shown ?? { ok: true, y: [], z: [] };
    const isDecided = shown?.ok === true;
    const tell = () => {
      if (record && !from.again) this.sendRecord(record.message(rules), from.overSocket);
    };
    const replies = this.repair.took(rules.ok, reply);
    const again = from.overSocket ? replies.filter((r) => r.message) : [];
    const done = replies.filter((r) => !again.includes(r) && !r.used);
    const fullOverHTTP = !from.overSocket && update.meta?.action === FULL_PAGE;
    if (fullOverHTTP) {
      tell(); // the errors come from the answers before, and not from this message
      this.showErrors(element, replies);
    }
    this.useReplies(done, isDecided ? reply : undefined);
    this.keepAnswer(reply, before, done);
    this.showTags(update);
    if (!fullOverHTTP) tell();
    for (const { meta } of done) this.dispatchUpdated(meta, rules);
    // The newest one last, because it wins.
    for (const { message, used } of again.sort((a, b) => (a.answers ?? 0) - (b.answers ?? 0))) {
      const { tree, title, tags } = message!.update;
      this.useMessage(used ? { ...message!, update: { tree, title, tags } } : message!, { again: true });
    }
  }

  /**
   * The page cannot take an answer over HTTP, and the socket does not bring the full page. An
   * older core compares the answer with a different page than the one of the socket, so a
   * list can lack a row. The form ends now, with the texts of the answer. They go on the
   * full page too, if it still comes.
   */
  private showRest(reply: Reply): void {
    if (this.useHTTP || !this.wrapperElement) return;
    const message = reply.message!;
    const tree = withoutLists(message.update.tree, this.getTreeState());
    const shown = this.updateInTurn(this.wrapperElement, tree, this.causeOf(reply));
    const rules: UpdateRules = shown ?? { ok: true, y: [], z: [] };
    this.useReplies([reply], shown?.ok === true ? reply : undefined);
    if (reply.meta) this.dispatchUpdated(reply.meta, rules);
    reply.used = true;
    reply.message = { ...message, update: { ...message.update, tree } };
  }

  /** Keeps an answer over HTTP that the page shows, while a late one can come. */
  private keepAnswer(reply: Reply, before: TreeNode, done: Reply[]): void {
    if (!this.actions.hasOvertaken) {
      this.shownAnswers = [];
      this.inOrder.forget();
    } else if (reply.message && done.includes(reply)) {
      const shown = this.useHTTP ? [] : this.shownAnswers; // over HTTP, the full page has their changes
      this.shownAnswers = [...shown, { ...reply, used: true }];
      this.inOrder.add(reply.message.update, before);
    }
  }

  private showTags({ title, tags, tree }: UpdateResponse): void {
    if (typeof title === "string") this.setDocumentTitle(title);
    if (tags && this.ownsPage) this.pageTags?.update(tags, "s" in tree);
  }

  private replyIn(message: PageMessage, from: Origin): Reply {
    const { meta, answers, reset, read } = message.update;
    const { actions, formLifecycleManager: forms } = this;
    const found = meta && actions.answer(answers, meta.action, message.update.order, from.overSocket);
    let submission = found ? (found.action.submission ?? 0) : forms.named(meta?.action);
    // An older core refuses an action without its name, as it refuses a ping.
    if (meta && !meta.success && !meta.action && answers === undefined && !actions.hasNumbers) {
      submission = forms.waiting;
    }
    const late = !from.again && found?.late;
    if (late && !found!.needsPage) this.inOrder.addLate(message.update);
    else if (late) this.inOrder.forget();
    const isOld = late && found!.action.n <= this.beforeSocket;
    return {
      meta,
      answers: found?.action.n ?? answers,
      reset,
      read,
      submission,
      message: from.overSocket || from.again || isOld ? undefined : message,
      late,
    };
  }

  private causeOfPage({ update: { meta, tree } }: PageMessage, reply: Reply): Cause {
    const { reset } = reply;
    if (this.awaitsFirstTree && tree.s && reply.answers === undefined) {
      return { from: "connect", ended: this.endedUnseen, reset };
    }
    if (meta?.action === FULL_PAGE) {
      return { from: "full", held: this.repair.held.flatMap((held) => this.endsOf(held)), reset };
    }
    return this.causeOf(reply);
  }

  /** The cause that a reply is. A later result of an action has its number, and ends nothing. */
  private causeOf(reply: Reply): Cause {
    const { answers: n, reset, read } = reply;
    const from = n === undefined ? "push" : { n, automatic: this.actions.isAutomatic(n) };
    return { from, ended: this.endsOf(reply), reset, read };
  }

  private endsOf({ meta, answers, used }: Reply): EndedAction[] {
    if (!meta || answers === undefined || used) return [];
    return this.actions.ending(answers, meta.success ? "accepted" : "refused");
  }

  /** `decided`: the rule for the fields had this one with its update. `unseen`: the page never shows these. */
  private useReplies(replies: Reply[], decided?: Reply, unseen = false): void {
    for (const reply of replies) {
      const { meta, answers, submission, used } = reply;
      if (reply !== decided && !used && (!unseen || answers !== undefined)) {
        this.showing(() => this.user.decide({ ...this.causeOf(reply), unseen }));
      }
      if (!meta || used) continue;
      if (meta.noMethod) {
        this.logger.warn(`No method has the name of the button "${meta.action}". It only closes its dialog.`);
      }
      if (answers !== undefined) {
        this.uploadEnds.get(answers)?.(meta);
        this.actions.end(answers, meta.success ? "accepted" : "refused");
        if (!submission) this.formLifecycleManager.releaseUnsent();
      }
      this.endForm(meta, submission);
    }
    this.showing(() => this.scriptMoves.settle());
  }

  /** Compares the page again, with the order of the server in these lists. */
  private toServerOrder(lists: Set<Node>): void {
    const element = this.wrapperElement;
    if (!element || this.shown?.element !== element) return;
    this.memory.toServerOrder(lists);
    this.domBehindState = true;
    this.updateInTurn(element, {}, { from: "push" });
  }

  /** Hears of the end of each action, one time, the oldest first. */
  private actionEnded(end: ActionEnd): void {
    const { n, result, over, submission, action, automatic, element, withoutAnswer } = end;
    const meta = withoutAnswer ? { success: true, errors: {}, action } : undefined;
    this.uploadEnds.get(n)?.(meta); // after its answer, this does nothing
    if (meta && submission) this.endForm(meta, submission);
    this.scriptMoves.end(n, result === "refused");
    this.showing(() => this.user.saveEnds(end));
    if (result !== "lost") return;
    if (over === "socket" || over === "posted") this.formLifecycleManager.release(submission);
    // With a socket, a later message can be the reason that it has no answer. A request that
    // failed did not get to the server, also if a new socket is open by now.
    if ((this.ws && over !== "request") || !automatic || action !== "change" || !element || hasAttribute(element, "lvt-on:input")) return;
    // Only one time, because this message can be the reason that the server closed the connection.
    if (this.repeated.has(element) || this.user.isInLaterAction(element, n)) return;
    this.repeated.add(element);
    this.toRepeat.add(element);
  }

  /** The lost saves of Change(), if nobody else changed the value of the field. */
  private repeatSaves(): void {
    for (const field of this.toRepeat) {
      this.toRepeat.delete(field);
      if (!isInPage(field) || !this.user.canRepeat(field)) continue;
      this.isRepeating = true;
      try {
        this.events?.repeat(field);
      } finally {
        this.isRepeating = false;
      }
    }
  }

  /** Puts the errors of the answers back that the full page over HTTP does not have. */
  private showErrors(element: Element, replies: Reply[]): void {
    const newest = replies.filter((r) => r.used).pop(); // its action removed the errors of those before
    for (const reply of replies) {
      const { meta, message } = reply;
      if (!message || !meta || meta.success || (reply.used && reply !== newest)) continue;
      const parts = errorParts(message.update.tree, this.getTreeState(), Object.values(meta.errors ?? {}));
      if (parts && this.updateInTurn(element, parts, { from: "push" })?.ok === false) {
        this.repair.took(false, { submission: 0 });
        return;
      }
    }
  }

  /**
   * Asks for the full page, because the page is wrong. newer: the answer that is on its
   * way can be too old. Over the socket it is not, because it never has the changes of HTTP.
   */
  private askForFullPage(newer?: boolean): void {
    if (!this.useHTTP && this.webSocketManager.getReadyState() === WebSocket.OPEN) {
      if (!newer) this.webSocketManager.send(JSON.stringify({ action: FULL_PAGE }));
      return;
    }
    const known = this.useHTTP ? this.inOrder.page() : undefined;
    if (known) {
      this.actOnFullPage({ tree: known.tree, wire: WIRE });
      known.answers.forEach((answer) => this.showTags(answer));
      return;
    }
    this.inOrder.forget(); // the page of the server has changes that they do not have
    const request = ++this.fullPageRequest;
    const { page } = this;
    let movedTo: string | undefined;
    void fetchInitialState(this.getLiveUrl(), this.logger, this.pageToken, (url) => (movedTo = url)).then((message) => {
      // Another answer or a new connection brought the page, or a later request asks for it.
      if (!this.repair.waits || request !== this.fullPageRequest || page !== this.page) return;
      if (movedTo) {
        this.performFullNavigation(movedTo);
        return;
      }
      if (message?.kind !== "page" || !message.update.tree.s) {
        this.repair.failed();
        return;
      }
      this.actOnFullPage(message.update);
    });
  }

  private actOnFullPage(update: UpdateResponse): void {
    const meta = { success: true, errors: {}, action: FULL_PAGE };
    this.actOnPage({ kind: "page", rule: IS_PAGE, update: { ...update, meta } }, {});
  }

  private actOnUpload(message: UploadMessage): void {
    switch (message.step) {
      case "progress":
        this.uploadHandler.handleProgressMessage(message.reply);
        return;
      case "start":
        this.uploadHandler
          .handleUploadStartResponse(message.reply)
          .catch((error) => this.logger.error("The upload did not start:", error));
    }
  }

  /** A server with another message format gets one warning. wire is its number. */
  private compareWire(wire: number | undefined): void {
    if (wire === WIRE || this.wireWarned) return;
    this.wireWarned = true;
    this.logger.warn(
      `The server sends messages of format ${wire ?? "3 or older"}, and this client reads format ${WIRE}. ` +
        "Use the version of the client that belongs to the version of livetemplate on the server."
    );
  }

  /**
   * Connect to WebSocket and start receiving updates
   * @param wrapperSelector - CSS selector for the LiveTemplate wrapper (defaults to '[data-lvt-id]')
   */
  async connect(wrapperSelector: string = "[data-lvt-id]"): Promise<void> {
    // Find the wrapper element
    this.wrapperElement = document.querySelector(wrapperSelector);
    if (!this.wrapperElement) {
      throw new Error(
        `LiveTemplate wrapper not found with selector: ${wrapperSelector}`
      );
    }

    if (!this.beforeUnloadHandler) { // before the first request, because the user can leave during it
      this.beforeUnloadHandler = () => {
        this.leftAt = Date.now();
      };
      window.addEventListener("beforeunload", this.beforeUnloadHandler);
    }
    removeOldRedacted();
    this.pageTags ??= new PageTags(this.wrapperElement);
    this.pageToken.connectTo(getAttribute(this.wrapperElement, PAGE_ATTRIBUTE));
    this.user.attach(this.wrapperElement);
    this.webSocketManager.disconnect();

    // Arm everything that sends before the handshake, not after it: on a
    // remote site the SSR'd markup is clickable well before the socket opens.
    // That is the listeners for lvt-on:* and the registry; attaching to the
    // registry runs the connect pass, which arms declarative handlers and
    // low-level ones with runOnConnect (file inputs), and lets a
    // handler registered later catch up against the live DOM. Their sends
    // queue in pendingSends until the transport is chosen, rather than taking
    // send()'s CONNECTING→HTTP fallback, whose POST would race the WS mount.
    // Form submits stay native until a first transport is chosen
    // (transportChosen). All of this is idempotent, so a later connect() re-runs
    // it safely. The listeners send nothing while being set up, so they run
    // before the queue opens and one that throws cannot leave it open;
    // attaching can send (runOnConnect), so it runs after.
    this.attachActions(this.wrapperElement);
    this.pendingSends ??= [];
    const generation = ++this.connectGeneration;
    if (this.changes?.element !== this.wrapperElement) {
      this.forgetChanges();
      this.memory.touch(undefined); // nobody saw what scripts did until now
      this.changes = new Changes(this.wrapperElement, this.edited, this.scriptMoves).watch(true);
      this.scriptMoves.listen();
    }
    this.looksAtAll = true;
    attachRegistryRoot(this.registryRoot);

    let connectionResult;
    try {
      connectionResult = await this.webSocketManager.connect();
    } catch (error) {
      if (generation === this.connectGeneration) {
        const queued = this.pendingSends ?? [];
        this.pendingSends = null;
        if (queued.length) {
          this.logger.warn(`connect() failed; dropping ${queued.length} message(s) sent before it finished`);
        }
        for (const { message, sent } of queued) this.handleFailedRequest(message.action, sent);
      }
      throw error;
    }
    if (generation !== this.connectGeneration) return;
    try {
      this.transportChosen = true;
      this.useHTTP = !connectionResult.usingWebSocket;

      if (this.useHTTP) {
        this.ws = null;
        this.logger.info("WebSocket not available, using HTTP mode");
        this.options.onConnect?.();
        if (connectionResult.initialState && this.wrapperElement) {
          this.awaitsFirstTree = true;
          this.act(connectionResult.initialState);
        } else if (this.isLoadingPage) {
          this.askAgain(connectionResult.reason === "failed");
        }
      }
      // Set up click-away delegation
      this.eventDelegator.setupClickAwayDelegation();

      // Set up DOM event trigger delegation for lvt-el:*:on:{event} attributes
      this.eventDelegator.setupDOMEventTriggerDelegation();

      // Set up click-outside listener for client-managed toast stack
      setupToastClickOutside();

      // Set up focus trap delegation for lvt-focus-trap attribute
      this.eventDelegator.setupFocusTrapDelegation();

      // Set up autofocus delegation for lvt-autofocus attribute
      this.eventDelegator.setupAutofocusDelegation();

      // Set up link interception for SPA navigation
      this.linkInterceptor.setup(this.wrapperElement);

      // Set up reactive attribute listeners for lvt-el:*:on:* attributes
      setupReactiveAttributeListeners();

      setupInvokerPolyfill();
      if (this.ownsPage) setupHashLink();

      this.setupInfiniteScroll();

      this.setupVisibilityReconnect();
    } finally {
      // Last, so any response to a queued action meets a fully set-up client.
      // In finally, so a setup step that throws cannot leave the queue open,
      // which would hold every later send() back.
      this.flushPendingSends();
    }
  }

  /** Only with a transport, because a visible end of the list sends at once. */
  private setupInfiniteScroll(): void {
    this.observerManager.setupInfiniteScrollObserver();
    this.observerManager.setupInfiniteScrollMutationObserver();
  }

  private flushPendingSends(): void {
    if (this.doubt) return; // performVisibilityReconnect does it after a yes
    const queued = this.pendingSends;
    this.pendingSends = null;
    for (const { message, sent, send } of queued ?? []) {
      try {
        // A page that replaced `send` while the message waited gets it now, and one
        // that replaced it before that had it already.
        if (send === this.send) {
          this.sendFor(message, sent);
          continue;
        }
        this.actions.forget(sent.n);
        this.passOn(message, sent);
      } catch (error) {
        this.logger.warn("Failed to send a message queued during connect():", error);
        this.handleFailedRequest(message.action, sent);
      }
    }
  }

  /**
   * Disconnect from WebSocket
   */
  disconnect(): void {
    this.detachActions(); // first, so that a save that waits does not go out
    this.endDoubt();
    this.pendingSends = null;
    this.connectGeneration++;
    this.page++;
    this.transportChosen = false;
    this.webSocketManager.disconnect();
    this.ws = null;
    this.useHTTP = false;
    this.hiddenAt = 0;
    this.reconnecting = false;
    this.clearWSLost();
    this.stopHeartbeat();
    this.teardownVisibilityReconnect();
    this.uploadHandler.revokePreviews();
    this.eventDelegator.teardownDOMEventTriggerDelegation();
    this.linkInterceptor.teardown((this.wrapperElement && getAttribute(this.wrapperElement, "data-lvt-id")) ?? null);
    if (this.ownsPage) teardownHashLink();
    this.loadingIndicator.disablePerActionIndicator();
    if (this.wrapperElement) {
      // Mirror of the post-render loop: every registered handler gets its
      // teardown, in registration order. A handler that can be registered but
      // not torn down is half an interface — and Phase 4 cannot relocate a
      // handler whose cleanup is still named in core.
      teardownRegisteredHandlers(this.wrapperElement);
      for (const handler of this.instanceHandlers) {
        teardownHandler(handler, this.wrapperElement);
      }
    }
    detachRegistryRoot(this.registryRoot);

    // Root-less cleanup, deliberately outside the wrapper guard above: a
    // handler whose state is module-global still has to be cleaned up when the
    // client disconnects without ever having had a wrapper.
    //
    // instanceHandlers belong to THIS client, so they dispose unconditionally.
    // The module registry is shared by every client on the page, so its
    // handlers' global state may only be torn down once the last client has
    // detached — which is why this runs after detachRegistryRoot rather than
    // before it. In the single-client case autoInit produces, the two are the
    // same moment.
    disposeHandlers(this.instanceHandlers);
    if (!hasLiveRoots()) {
      disposeRegisteredHandlers();
    }

    this.nodeKeys.clear();
    this.memory = new PageMemory(this.nodeKeys);
    this.scriptMoves.reset();
    this.shown = undefined;
    this.turns.clear();
    this.user.detach();
    this.awaitsFirstTree = false;
    this.endedUnseen = [];
    this.formLifecycleManager.reset();
    this.submissionOf.clear();
    this.toRepeat.clear();
    this.hasChange = false;
    this.repair.reset();
    this.actions.reset();
    this.uploadEnds.forEach((end) => end());
    this.resetSessionState();
    this.forgetChanges();
  }

  // resetSessionState forgets the session. Called by disconnect(), which also forgets
  // the page and tears down the transport and the events, and by
  // performVisibilityReconnect(): there the page stays, and the user can be in a field.
  // Essential for cross-handler SPA navigation: without treeRenderer.reset(),
  // accumulated tree state from the old handler merges into the new one.
  //
  // isInitialized becomes false, so the next payload is an initial render: the
  // loading indicator shows, forms are enabled, data-lvt-loading is removed.
  private resetSessionState(): void {
    this.sequence.end();
    this.treeRenderer.reset();
    this.shownAnswers = [];
    this.inOrder.forget();
    this.domBehindState = false;
    // The notes about the scripts stay, because the page stays too.
    this.lookAt = undefined;
    this.looksAtAll = true;
    this.observerManager.teardown();
    this.ticks.clear();
    this.loadingIndicator.hide();
    this.formDisabler.enable(this.wrapperElement);
    this.isInitialized = false;
  }

  private setupVisibilityReconnect(): void {
    if (this.visibilityHandlerAttached || typeof document === "undefined") return;
    this.visibilityHandlerAttached = true;

    this.visibilityHandler = () => {
      if (!this.useHTTP && this.webSocketManager.getReadyState() === 1) this.ping();
      if (document.hidden) {
        // Only track hidden time if WebSocket is currently open.
        // Prevents stale handlers from triggering reconnection on
        // already-disconnected clients (e.g. after cross-handler
        // navigation or explicit disconnect).
        if (!this.useHTTP && this.webSocketManager.getReadyState() === 1) {
          this.hiddenAt = Date.now();
        }
        return;
      }
      if (this.checkSession(true)) return;
      // A lost socket has no hiddenAt (that is only recorded while OPEN) and no
      // live connection to protect, so any return to visible retries it.
      if (this.wsLost) {
        this.hiddenAt = 0;
        this.scheduleVisibilityReconnect();
        return;
      }
      if (this.hiddenAt === 0) return;
      const elapsed = Date.now() - this.hiddenAt;
      this.hiddenAt = 0;
      if (elapsed < 3000) return;
      this.scheduleVisibilityReconnect();
    };

    // pageshow's persisted=true means the page came back from bfcache —
    // its in-memory connection state is unknown, so reconnect unconditionally
    // (no 3s threshold). visibilitychange handles ordinary tab-switch cases.
    this.pageshowHandler = (event: PageTransitionEvent) => {
      if (event.persisted && !this.checkSession(true)) {
        this.scheduleVisibilityReconnect();
      }
    };

    // The network came back: retry a lost socket now rather than waiting out
    // the backoff. For an app that opted out of the heartbeat, this and a
    // return to visible are the only retries.
    this.onlineHandler = () => {
      if (this.doubt) this.doubt.askNow();
      else if (this.wsLost) this.scheduleVisibilityReconnect();
    };

    document.addEventListener("visibilitychange", this.visibilityHandler);
    window.addEventListener("pageshow", this.pageshowHandler);
    window.addEventListener("online", this.onlineHandler);
    this.browserSession.listen();
  }

  private teardownVisibilityReconnect(): void {
    if (this.visibilityReconnectTimer !== null) {
      clearTimeout(this.visibilityReconnectTimer);
      this.visibilityReconnectTimer = null;
    }
    if (this.beforeUnloadHandler) {
      window.removeEventListener("beforeunload", this.beforeUnloadHandler);
      this.beforeUnloadHandler = null;
    }
    if (!this.visibilityHandlerAttached || typeof document === "undefined") return;
    if (this.visibilityHandler) {
      document.removeEventListener("visibilitychange", this.visibilityHandler);
      this.visibilityHandler = null;
    }
    if (this.pageshowHandler) {
      window.removeEventListener("pageshow", this.pageshowHandler);
      this.pageshowHandler = null;
    }
    if (this.onlineHandler) {
      window.removeEventListener("online", this.onlineHandler);
      this.onlineHandler = null;
    }
    this.browserSession.close();
    this.visibilityHandlerAttached = false;
  }

  /**
   * The session of this page is over. Maybe a different person is at the browser now, and maybe the
   * same user signed in again, for example after his login ran out. Only core knows it. Until it
   * says it, nothing goes out, and the page is hidden. If a different tab signed in or out, core
   * waits for the answer to it, because the browser then has the new cookies.
   *
   * `atOnce`: nobody saw the page until now. Else it shows for a moment more. Most answers come in
   * this time, and then the user sees nothing of it.
   */
  private async askWho(atOnce = false): Promise<void> {
    const wrapper = this.wrapperElement;
    if (!wrapper) return;
    if (atOnce) this.curtain.drop(wrapper);
    if (this.doubt) return this.doubt.askNow();
    let end!: () => void;
    const isOver = new Promise<void>((resolve) => (end = resolve));
    const doubt = (this.doubt = { isOver, end, askNow: () => {} });
    this.pendingSends ??= [];
    this.webSocketManager.disconnect();
    this.ws = null;
    const hide = () => this.doubt === doubt && this.curtain.drop(wrapper);
    if (document.hidden) hide();
    else setTimeout(hide, LiveTemplateClient.DOUBT_MS);
    const wait = (ms: number) => new Promise<void>((resolve) => {
      doubt.askNow = resolve;
      setTimeout(resolve, ms);
    });
    const asksFrom = Date.now();
    // A new load of the page would take the answer to its own sign-in or sign-out away.
    while (this.posts + this.linkInterceptor.loading > 0 && Date.now() - asksFrom < LiveTemplateClient.ANSWER_MS) await wait(100);
    // One server said yes and the other one no.
    if (Date.now() - this.stayedAt < LiveTemplateClient.SESSION_ENDED_MS) await wait(LiveTemplateClient.SESSION_ENDED_MS);
    let who: Awaited<ReturnType<PageToken["askCore"]>>;
    let refusedAt: number | undefined;
    for (let pause = 200; this.doubt === doubt; pause = Math.min(2 * pause, 2000)) {
      who = await this.pageToken.askCore(this.getLiveUrl());
      const isByApp = who?.byApp !== undefined; // a redirect has the status 0
      if (isByApp) refusedAt ??= Date.now();
      const isYoung = isByApp && Date.now() - refusedAt! < LiveTemplateClient.APP_MS;
      const isFault = who?.byApp === 401 && Date.now() - asksFrom < LiveTemplateClient.ANSWER_MS;
      if (who && !this.reconnecting && !isYoung && !isFault) break;
      await wait(pause);
    }
    if (this.doubt !== doubt || !who) return; // a link brought a different page, or the app disconnected
    if (!who.isSame) {
      this.browserSession.set(who.answer ? sessionIn(who.answer) : "");
      this.sessionEnded({ now: true });
      return;
    }
    this.movesTo = this.browserSession.get();
    this.stayedAt = Date.now();
    this.endDoubt();
    void this.performVisibilityReconnect();
  }

  private endDoubt(): void {
    this.curtain.lift(true);
    this.doubt?.end();
    this.doubt = null;
  }

  /**
   * All that the page has is of a user who is no more at the browser. The next user must not see
   * it, and nothing of it may go out with the cookies of the next user. The page then loads again,
   * or connects as a new page if it cannot load.
   *
   * `byPage`: the page did it over the WebSocket, and waits one second for its new cookie. `now`:
   * the browser has the cookie. `to`: the answer of its action sends the browser there.
   */
  private sessionEnded({ byPage = false, now = false, to }: { byPage?: boolean; now?: boolean; to?: string } = {}): void {
    const wrapper = this.wrapperElement;
    if (!wrapper) return;
    const loads = this.ownsPage && this.pageToken.canLoadAgain;
    const goesUp = this.ownsPage && this.pageToken.endsSession && this.useHTTP;
    const url = this.getLiveUrl();
    const headers = this.pageToken.headers(url);
    if (byPage && headers[PAGE_HEADER]) this.askForSession(url, headers);
    this.forgetUser();
    const empties = this.curtain.isDown || !this.isLeaving;
    this.curtain.lift(false);
    this.disconnect();
    const { page } = this;
    if (empties) call(wrapper, "replaceChildren");
    if (to !== undefined) {
      this.leftAt = Date.now(); // if the address is a download, the page stays and connects below
      if (to === window.location.href.split("#")[0]) this.loadAgain();
      else this.performFullNavigation(to);
    }
    setTimeout(() => {
      if (page !== this.page) return; // a link brought a different page, or the app disconnected
      if (loads && !this.isLeaving) {
        this.loadAgain();
        return;
      }
      call(wrapper, "replaceChildren");
      if (goesUp && to === undefined) return this.goUp();
      this.goToPage(this.pageToken.emptied);
      this.connect(wrapperSelector(wrapper)).catch((error) => this.logger.error("The page after a sign-out has no connection:", error));
    }, now && to === undefined ? 0 : LiveTemplateClient.SESSION_ENDED_MS);
  }

  /** Without a WebSocket, a sign-out page would run its Mount again, and sign out the next user. */
  private goUp(): void {
    const { href, pathname } = window.location;
    if (pathname !== "/") window.location.replace(new URL(pathname.endsWith("/") ? ".." : ".", href));
  }

  /** Core gives the browser its new session, also if this server does not know of the end. */
  private askForSession(url: string, headers: Record<string, string>): void {
    fetch(url, { method: "HEAD", credentials: "include", keepalive: true, headers })
      .then((answer) => this.browserSession.set(sessionIn(answer)))
      .catch(() => {});
  }

  /** A tab that slept did not hear the others. */
  private checkSession(atOnce = false): boolean {
    const now = this.browserSession.get();
    const asks = this.doubt !== null || (now !== this.movesTo && this.pageToken.isOver(now, this.transportChosen));
    if (asks) void this.askWho(atOnce);
    return asks;
  }

  /** Nothing that the user typed, chose or kept in this page goes to the next user. */
  private forgetUser(): void {
    this.events?.forgetAll();
    this.uploadHandler.forgetAll();
    forgetRedacted();
    if (this.wrapperElement) findAll(this.wrapperElement, "input, select, textarea").forEach((el) => this.user.reset(el));
  }

  /**
   * Loads the page with GET. location.reload() would send a form again if the page is its
   * answer, and Firefox would put the typed text back. Without the hash, because the browser
   * else only scrolls.
   */
  private loadAgain(param = ""): void {
    const [address] = window.location.href.split("#");
    window.location.replace(param ? `${address}${address.includes("?") ? "&" : "?"}${param}` : address);
  }

  /**
   * An app inside a page that it does not own cannot load that page again. And a form that the
   * browser sends itself is on its way to its answer: a new load would stop it.
   */
  private get canLoadAgain(): boolean {
    return this.ownsPage && !this.isLeaving;
  }

  private get isLeaving(): boolean {
    return Date.now() - this.leftAt < LiveTemplateClient.LEAVE_MS;
  }

  /** Core gave the page before its slow data, and marks its name. */
  private get isLoadingPage(): boolean {
    return !!(this.wrapperElement && getAttribute(this.wrapperElement, PAGE_ATTRIBUTE))?.endsWith(WAITING_MARK);
  }

  /**
   * The data of a page with "Loading" did not come. Ask for the full page again, with a growing
   * pause, and keep the page until a good answer, so that a short fault takes no typed text
   * away. An error that stays must show, so the browser then loads the page (see isLasting).
   */
  private askAgain(lostSocket: boolean, pause = 1000, page = this.page, tries = 1): void {
    setTimeout(async () => {
      if (page !== this.page || this.isInitialized) return;
      let movedTo: string | undefined;
      let status = 0;
      const message = await fetchInitialState(this.getLiveUrl(), this.logger, this.pageToken, (url) => (movedTo = url), (s) => (status = s));
      if (page !== this.page || this.isInitialized) return;
      if (movedTo) this.performFullNavigation(movedTo);
      else if (message) {
        this.act(message);
        if (lostSocket) void this.performVisibilityReconnect();
      } else if (isLasting(status, tries) && this.canLoadAgain) this.loadAgain(FULL_PAGE_PARAM);
      else this.askAgain(lostSocket, Math.min(2 * pause, 30000), page, tries + 1);
    }, pause);
  }

  private scheduleVisibilityReconnect(): void {
    // 500ms delay lets onclose deliver before we ask for a new socket.
    // Tracked on the instance so teardownVisibilityReconnect() can
    // cancel a pending timer when disconnect() runs mid-window —
    // otherwise a timer queued before disconnect can fire after a
    // subsequent connect on the same instance and trigger an
    // unwanted reconnect.
    //
    // Cancel any in-flight timer first so a rapid
    // visibilitychange+pageshow sequence doesn't leak the earlier
    // setTimeout (the tracked ref would only point at the last one,
    // leaving the first orphaned).
    if (this.visibilityReconnectTimer !== null) {
      clearTimeout(this.visibilityReconnectTimer);
    }
    this.visibilityReconnectTimer = setTimeout(() => {
      this.visibilityReconnectTimer = null;
      // Guard: only reconnect if a WebSocket transport exists. After
      // disconnect(), transport is null (readyState undefined) so we
      // correctly skip intentionally disconnected clients.
      // Note: we intentionally do NOT check readyState !== 1 (OPEN)
      // because iOS 15+ can leave zombie sockets that report OPEN while
      // the underlying TCP connection is dead. Always reconnecting after
      // a long background is cheap (an equal tree changes nothing on the page
      // on a healthy connection) and handles the zombie case.
      // A lost socket (wsLost) passes too: it is in HTTP mode with no
      // transport, which would otherwise read as "intentionally disconnected".
      if (
        this.wrapperElement &&
        !this.reconnecting &&
        (this.wsLost ||
          (!this.useHTTP && this.webSocketManager.getReadyState() !== undefined))
      ) {
        this.performVisibilityReconnect();
      }
    }, 500);
  }

  private async performVisibilityReconnect(): Promise<void> {
    if (this.reconnecting || this.doubt) return;
    this.reconnecting = true;
    const queue = this.pendingSends ?? []; // of clicks while there is no transport

    try {
      this.logger.info("Reconnecting after visibility change");

      this.webSocketManager.disconnect();
      this.ws = null;
      this.formLifecycleManager.connectionLost();
      this.repair.reconnect();
      this.resetSessionState();
      if (!this.useHTTP || queue.length) this.pendingSends = queue;
      this.events?.flush();

      // With a transport, a click does not wait for the new WebSocket: it goes over HTTP.
      const result = await this.webSocketManager.connect(() => {
        if (this.pendingSends === queue) this.flushPendingSends();
      });

      // disconnect() may have run during the await above. It clears the
      // reconnecting flag, so the absence of that flag here is our
      // "torn down while suspended" signal — abort without mutating
      // state. Without this, useHTTP / payload application would land
      // on a client the consumer expects to be inert (or, worse, on a
      // freshly-reconnected client created by a subsequent connect()).
      if (!this.reconnecting) return;

      this.useHTTP = !result.usingWebSocket;

      // "failed": the server speaks WS but the socket could not open (network
      // down) — keep retrying. Live, or "unavailable" (a genuine, permanent
      // fallback): nothing to retry.
      if (result.reason === "failed") this.markWSLost();
      else this.clearWSLost();

      if (this.useHTTP) {
        this.ws = null;
        if (result.initialState && this.wrapperElement) {
          this.awaitsFirstTree = true;
          this.act(result.initialState);
        }
      }
      this.setupInfiniteScroll();

      if (this.wrapperElement) dispatch(this.wrapperElement, new Event("lvt:reconnected"));
    } catch (err) {
      this.logger.error("Visibility reconnect failed:", err);
      if (this.wsLost) this.markWSLost(); // still lost: advance the backoff
    } finally {
      this.reconnecting = false;
      if (this.pendingSends === queue) this.flushPendingSends(); // else disconnect() took it
    }
  }

  // markWSLost records one more failed retry of a lost socket and schedules the
  // next timed one: after failure 1 the retry is due on the next tick; after
  // failure n ≥ 2 it waits heartbeatMs × 2^(n-1) (2×, 4×, …), capped at
  // MAX_WS_RETRY_MS.
  private markWSLost(): void {
    this.wsRetryFailures++;
    const wait =
      this.wsRetryFailures <= 1
        ? 0
        : Math.min(
            this.heartbeatMs * 2 ** (this.wsRetryFailures - 1),
            LiveTemplateClient.MAX_WS_RETRY_MS
          );
    this.wsRetryAt = Date.now() + wait;
  }

  private clearWSLost(): void {
    this.wsRetryFailures = 0;
    this.wsRetryAt = 0;
  }

  // startHeartbeat arms the liveness interval (idempotent; no-op unless
  // heartbeatMs > 0). Called on every (re)connect from onConnected.
  private startHeartbeat(): void {
    if (this.heartbeatMs <= 0 || this.heartbeatTimer !== null) return;
    this.heartbeatTimer = setInterval(
      () => this.heartbeatTick(),
      this.heartbeatMs
    );
  }

  // stopHeartbeat clears the interval and any pending pong-deadline. Called by
  // disconnect() so a torn-down client leaves no timers behind.
  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pongDeadlineTimer !== null) {
      clearTimeout(this.pongDeadlineTimer);
      this.pongDeadlineTimer = null;
    }
  }

  // heartbeatTick sends one ping and arms a pong-deadline. Skips while hidden
  // (the visibility path owns that case), mid-reconnect, or in HTTP mode.
  private heartbeatTick(): void {
    if (
      this.reconnecting ||
      this.doubt ||
      (typeof document !== "undefined" && document.hidden)
    ) {
      return;
    }
    // A lost socket has no transport to ping; the tick is its retry clock
    // instead. Checked before the useHTTP / no-transport early returns, which
    // would otherwise skip it forever (#160).
    if (this.wsLost) {
      if (Date.now() >= this.wsRetryAt) void this.performVisibilityReconnect();
      return;
    }
    if (this.useHTTP) return;
    const readyState = this.webSocketManager.getReadyState();
    // undefined ⇒ no transport (intentionally disconnected) → nothing to probe.
    if (readyState === undefined) return;
    // Not OPEN (CLOSING/CLOSED) while we still believe we're live ⇒ dead socket
    // that fired no usable close on this client → reconnect.
    if (readyState !== 1) {
      this.onHeartbeatDead("socket not open");
      return;
    }
    // Expect a pong within half the interval (min 2s).
    this.probe(Math.max(2000, Math.floor(this.heartbeatMs / 2)));
  }

  /**
   * Sends a ping, and connects again if the socket brings nothing until the deadline. A
   * zombie socket accepts the send() silently but never delivers the reply.
   */
  private probe(deadline: number): void {
    // A still-pending deadline means the previous ping went unanswered; let it
    // fire rather than stacking a second probe.
    if (this.pongDeadlineTimer !== null) return;
    try {
      // Send the ping directly over the socket — never via send()'s HTTP
      // fallback, which would trigger a full render instead of a pong.
      this.ping();
    } catch {
      this.onHeartbeatDead("ping send threw");
      return;
    }
    this.pongDeadlineTimer = setTimeout(() => {
      this.pongDeadlineTimer = null;
      this.onHeartbeatDead("pong timeout");
    }, deadline);
  }

  /**
   * Ends the wait for the pong. Each message of the socket does, because a pong can come
   * after a large page. An answer over HTTP says nothing about the socket.
   */
  private socketLives(): void {
    if (this.pongDeadlineTimer !== null) {
      clearTimeout(this.pongDeadlineTimer);
      this.pongDeadlineTimer = null;
    }
  }

  // onHeartbeatDead reconnects a socket the heartbeat judged dead. Reuses the
  // visibility-reconnect path (re-open the WS; the server pushes a fresh render
  // on connect, re-syncing any state missed during the outage). The
  // `reconnecting` guard bounds this to one attempt in flight; the next tick
  // retries if it's still down — a gentle, self-healing cadence, not a storm.
  private onHeartbeatDead(reason: string): void {
    if (this.reconnecting) return;
    if (this.pongDeadlineTimer !== null) {
      clearTimeout(this.pongDeadlineTimer);
      this.pongDeadlineTimer = null;
    }
    this.logger.info(`Heartbeat: socket dead (${reason}) — reconnecting`);
    void this.performVisibilityReconnect();
  }

  /**
   * Clear flash-related query parameters (error, success) from the URL.
   * This prevents stale flash messages from reappearing on page reload.
   * Uses history.replaceState to update URL without triggering navigation.
   */
  private clearFlashQueryParams(): void {
    const url = new URL(window.location.href);
    const flashParams = ["error", "success"];
    let hasFlashParams = false;

    for (const param of flashParams) {
      if (url.searchParams.has(param)) {
        url.searchParams.delete(param);
        hasFlashParams = true;
      }
    }

    if (hasFlashParams) {
      this.logger.debug("Clearing flash query params from URL");
      window.history.replaceState(null, "", url.toString());
    }
  }

  /**
   * Determine whether the client finished its initial load and has an active transport.
   */
  isReady(): boolean {
    const wrapper = this.wrapperElement;

    if (!wrapper || hasAttribute(wrapper, "data-lvt-loading")) {
      return false;
    }

    if (this.useHTTP) {
      return true;
    }

    const readyState = this.webSocketManager.getReadyState();
    return readyState === 1; // WebSocket.OPEN = 1
  }

  /**
   * Send a message to the server via WebSocket or HTTP
   * @param message - Message to send (will be JSON stringified)
   */
  send(message: any): void {
    const { n = this.actions.next(), ...known } = this.sends.get(message) ?? {};
    const sent: Sent = { n, ...known };
    sent.from ??= originOf(message);
    if (sent.from?.event === "input") sent.automatic = true;
    if (this.sends.has(message)) this.sends.set(message, known); // the same message, sent again, has a new number
    else this.findOrigin(message, sent);
    if (message === this.passed?.message) this.passed!.isOut = true;
    if (sent.submission !== undefined) this.formLifecycleManager.isSent(sent.submission);
    this.sendFor(message, sent);
  }

  /** Gives `send` a message of the client, with what the message has no place for. */
  private passOn(message: any, { submission, element, automatic, ...sent }: Known & Partial<Sent>): void {
    const known = { submission, element, automatic };
    if (submission !== undefined) this.formLifecycleManager.hasAction(submission, message.action);
    this.sends.set(message, { ...known, ...sent });
    const passed: Passed = { message, known, isOut: false };
    const before = this.passed;
    this.passed = passed;
    try {
      this.send(message);
    } finally {
      this.passed = before;
    }
    // The page sent something else for it.
    if (!passed.isOut && passed.other) this.belongsTo(passed.other, known);
  }

  /** The page sends a message of its own, or a copy of one that the client gave it now or before. */
  private findOrigin(message: any, sent: Sent): void {
    const { passed, formLifecycleManager: forms } = this;
    if (passed && message.action !== passed.message.action) {
      passed.other = sent;
    } else if (passed && !passed.isOut) {
      passed.isOut = true;
      Object.assign(sent, passed.known);
    } else if (!passed) {
      const submission = forms.named(message.action);
      if (submission) Object.assign(sent, { submission, element: forms.form(submission) });
    }
  }

  /** The action is out already. */
  private belongsTo(sent: Sent, known: Known): void {
    Object.assign(sent, known);
    const action = this.actions.get(sent.n);
    if (action) Object.assign(action, known);
    if (known.submission === undefined) return;
    this.formLifecycleManager.isSent(known.submission);
    if (action?.over === "request") this.formLifecycleManager.waitForRequest(known.submission);
  }

  /** The action waits for its answer from now on. */
  private startWaiting(over: OpenAction["over"], sent: Sent, action?: string, data?: object): void {
    if (over !== "request" && NO_NUMBER.has(action!)) return;
    if (over === "request" && sent.submission !== undefined) this.formLifecycleManager.waitForRequest(sent.submission);
    const { from, ...known } = sent;
    if (known.automatic) known.element ??= from?.element;
    this.actions.sent({ ...known, over, action, data: { ...data } });
    if (sent.n <= this.lastNoted) return; // it waited in the queue
    this.lastNoted = sent.n;
    const { n, automatic = false, element } = sent;
    this.user.saveStarts({ n, automatic }, data as Record<string, unknown> ?? {}, from ?? { element });
    // What the user did not ask for, such as a save during the typing, moved nothing.
    if (!automatic) this.scriptMoves.claim(n);
  }

  private attachActions(root: Element): void {
    if (this.events?.root === root) return this.events.scan(root); // it keeps the saves that wait, and what it knows
    this.detachActions();
    const end = new AbortController();
    const events = attachEvents(root, {
      send: (act) => this.sendAct(act),
      signal: end.signal,
      ready: () => this.transportChosen,
      hasChange: () => this.hasChange,
      isOther: (field) => this.user.hasOtherValue(field),
    }, this.lockedForms);
    this.events = { ...events, root, stop: end };
  }

  private detachActions(): void {
    this.events?.stop.abort();
    this.events = undefined;
  }

  /** `send` opened the entry of the form, and the events code locks it then. */
  private readonly lockedForms: Forms = {
    setActiveSubmission: (form, button, label, act) =>
      this.formLifecycleManager.lock(this.submissionOf.get(act) ?? this.formLifecycleManager.open(form), form, button, label),
    handleResponse: (meta, submission) => this.formLifecycleManager.handleResponse(meta, submission),
    release: (submission) => this.formLifecycleManager.release(submission),
  };

  /**
   * Sends one act of the user. True: a form or a button waits, and `events.end` follows. Never
   * false, because that gives the act back to the browser.
   */
  private sendAct(act: Act): true | void {
    const { id, action, data, element, field, submitter, event, dialog } = act;
    // A new save of Change() can be repeated again, one time.
    if (action === "change" && act.automatic && field && !this.isRepeating) this.repeated.delete(field);
    const form = event === "submit" && element instanceof HTMLFormElement ? element : null;
    const message: any = { action, data };
    if (submitter?.name) message.submitter = submitter.name;
    if (dialog) message.dialog = true;
    const waits = !!form || (event === "click" && element instanceof HTMLButtonElement && element.hasAttribute("lvt-form:disable-with"));
    const submission = waits ? this.formLifecycleManager.open(form) : undefined;
    if (submission !== undefined) this.submissionOf.set(id, submission);
    if (form) {
      // Before the form is locked: a field in a locked fieldset does not travel with an upload.
      const files = formWithFiles(form, submitter, action);
      fileInputs(form).forEach((input) => {
        const upload = input.getAttribute("lvt-upload");
        if (upload) this.uploadHandler.triggerPendingUploads(upload, input);
      });
      if (files) {
        this.sendHTTPMultipart(form, action, files, submission, dialog);
        return true;
      }
    }
    setOrigin(message, element, event, submitter);
    const automatic = act.automatic || undefined; // a save that the user did not ask for
    // The page can replace `send`. What it returns does not give the act back to the browser.
    if (submission === undefined && !automatic) return void this.send(message);
    this.passOn(message, { submission, automatic, element: form ?? undefined });
    if (waits) return true;
  }

  /** The answer to a form, or the end of its action without one. */
  private endForm(meta: ResponseMetadata, submission: number): void {
    const act = this.takeAct(submission);
    if (act !== undefined) this.events?.end(act, meta); // it locked the form, so it opens it
    this.formLifecycleManager.handleResponse(meta, submission);
  }

  /** The form is open again, also without an answer. */
  private submissionEnded(submission: number): void {
    const act = this.takeAct(submission);
    if (act !== undefined) this.events?.end(act, "lost");
  }

  private takeAct(submission: number): number | undefined {
    for (const [act, other] of this.submissionOf) {
      if (other !== submission) continue;
      this.submissionOf.delete(act);
      return act;
    }
    return undefined;
  }

  /** A change that the client makes in the page. An act that waits learns what it does. */
  private showing(run: () => void): void {
    if (!this.events || this.isShowing) return run();
    this.isShowing = true;
    try {
      this.events.update(run);
    } finally {
      this.isShowing = false;
    }
  }

  /** The message has a field, so the user can have a text in it. */
  private hasFields({ automatic, element, from }: Sent): boolean {
    const origin = from?.element ?? element;
    return !!automatic || origin instanceof HTMLFormElement || (!!origin && !!kindOf(origin));
  }

  private sendFor(message: any, sent: Sent): void {
    // The parts of an upload are no act of the user.
    if (message.action !== "upload_chunk" && message.action !== "upload_complete") this.repair.userActs();
    message = redactOutgoingMessage(message);
    // Core then says which fields the app read: see UpdateResponse.read.
    if (this.hasFields(sent) && !NO_NUMBER.has(message.action) && message.action !== "upload_complete") message = { ...message, reads: true };
    if (this.pendingSends) {
      this.startWaiting("queue", sent, message.action, message.data);
      this.pendingSends.push({ message, sent, send: this.send });
      return;
    }
    const readyState = this.webSocketManager.getReadyState();

    if (this.logger.isDebugEnabled()) {
      this.logger.debug("send() invoked", {
        message,
        useHTTP: this.useHTTP,
        hasWebSocket: readyState !== undefined,
        readyState,
      });
    }

    if (this.useHTTP) {
      this.logger.debug("Using HTTP mode for send");
      this.sendHTTP(message, sent);
    } else if (readyState === 1) { // WebSocket.OPEN = 1
      this.logger.debug("Sending via WebSocket");
      this.startWaiting("socket", sent, message.action, message.data);
      if (!NO_NUMBER.has(message.action)) message = { ...message, n: sent.n };
      this.webSocketManager.send(JSON.stringify(message));
    } else if (readyState !== undefined) {
      this.logger.warn(
        `WebSocket not ready (state: ${readyState}), using HTTP fallback`
      );
      this.sendHTTP(message, sent);
    } else {
      this.logger.error("No transport available");
      this.handleFailedRequest(message.action, sent);
    }
  }

  /**
   * Get the current live URL for HTTP methods. Falls back to
   * options.liveUrl when no override is set. Cross-handler navigation
   * uses setLiveUrl() to update the override without mutating options.
   */
  private getLiveUrl(): string {
    return this.liveUrlOverride || this.options.liveUrl || "/live";
  }

  /**
   * Send an in-band navigate message over the existing WebSocket.
   *
   * This is the client side of the same-handler SPA navigation flow.
   * Rather than disconnect + reconnect to land a URL change (which is
   * what cross-handler nav does and what the old same-handler path
   * silently skipped), we parse the target URL's query params into a
   * data map and send {action: "__navigate__", data: params}. The
   * server special-cases this action name in its event loop (see
   * livetemplate/mount.go) and re-runs Mount with the new data without
   * tearing down the connection.
   *
   * Equivalent to Phoenix LiveView's live_patch / handle_params:
   * path-level identity for the socket, Mount-level re-projection for
   * query-string changes.
   *
   * @param href - The target URL to navigate to. Only the search params
   *               are consumed; the pathname is assumed to match the
   *               current page (caller checks same-handler first).
   */
  private sendNavigate(href: string): boolean {
    const url = new URL(href, window.location.origin);
    const data: Record<string, string> = {};
    // Note: duplicate keys (e.g. ?tag=a&tag=b) are last-write-wins here.
    // LiveTemplate routes use scalar string params by convention. Routes
    // that need repeated params should not use sendNavigate directly.
    const seenKeys = new Set<string>();
    url.searchParams.forEach((v, k) => {
      if (seenKeys.has(k)) {
        this.logger.warn("sendNavigate: duplicate query param key — last value wins; server may receive incomplete data", { key: k, href });
      }
      seenKeys.add(k);
      data[k] = v;
    });

    const newLiveUrl = url.pathname + url.search;

    // __navigate__ is a WebSocket-only in-band action — only call send()
    // when the socket is actually OPEN.
    //
    // Note: this.useHTTP is not checked here because sendNavigate() is only
    // reachable when canSendNavigate() returns true (i.e. !this.useHTTP and
    // readyState === 1), enforced by LinkInterceptor. Checking useHTTP or
    // re-checking readyState here would be dead code in the normal call path.
    // The guard below is a defensive fallback for direct callers that bypass
    // canSendNavigate().
    if (this.webSocketManager.getReadyState() !== 1 /* WebSocket.OPEN */) {
      const readyState = this.webSocketManager.getReadyState();
      if (readyState === 3 /* CLOSED */) {
        this.logger.error(
          "sendNavigate: WebSocket is CLOSED and autoReconnect may be disabled; " +
          "navigate message dropped. Reload or re-enable autoReconnect.",
          { href }
        );
      } else {
        // CONNECTING (0) or CLOSING (2). autoReconnect defaults to false.
        if (!this.options.autoReconnect) {
          this.logger.error(
            "sendNavigate: WS not open and autoReconnect is disabled; navigate may be permanently lost",
            { href, readyState }
          );
        } else {
          this.logger.warn(
            "sendNavigate: WS not open; browser URL is ahead of server state until reconnect",
            { href, readyState }
          );
        }
      }
      return false;
    }

    // Socket is OPEN: commit the URL update and send the navigate message.
    // liveUrlOverride is updated here (not before the guard) so it only
    // advances when the message is actually sent — keeping it consistent
    // with window.location throughout.
    this.liveUrlOverride = newLiveUrl;
    this.webSocketManager.setLiveUrl(newLiveUrl);
    this.logger.debug("sendNavigate", { href, data });
    this.events?.flush(); // the next page can have other values
    this.send({ action: "__navigate__", data });
    return true;
  }

  /**
   * Send action via HTTP POST. The message has no number, because fetch knows
   * which answer belongs to it.
   */
  private sendHTTP(message: any, sent: Sent = { n: this.actions.next() }): Promise<void> {
    this.startWaiting("request", sent, message.action, message.data);
    return this.postAction(message.action, sent, () => JSON.stringify(message), {
      "Content-Type": "application/json",
    });
  }

  private async postAction(
    action: string,
    sent: Sent,
    body: () => BodyInit,
    headers: Record<string, string> = {}
  ): Promise<void> {
    const { n } = sent;
    const { page, ws } = this;
    this.sequence.request(n);
    try {
      const response = await this.post("HTTP request", body(), headers, { n });
      if (page !== this.page) return;
      let other = otherPage(response);
      const hasWorked = other !== undefined && worked(response);
      if (placeOf(response)) {
        const text = await this.read(response, n);
        if (page === this.page) this.takeUpdate(response, text);
        return;
      }
      if (!other && this.takeFromSocket(response, n, ws)) return;
      const text = other ? "" : await response.text();
      if (page !== this.page) return;
      const redirect = locationIn(text, response.url); // a proxy can remove the header
      const shown = response.redirected ? decodePage(text) : undefined;
      if (response.redirected && !this.canShow(response.url, shown)) other ??= withoutToken(response.url);
      other ??= redirect?.address;
      if (other) { // the page stays if the address is a download
        const isDone = hasWorked || redirect?.worked === true;
        this.actions.end(n, isDone ? "accepted" : "lost");
        if (isDone && sent.submission) this.endForm({ success: true, errors: {}, action }, sent.submission);
        else this.formLifecycleManager.release(sent.submission);
        this.performFullNavigation(other);
        return;
      }
      // Only a page has the reply for which a form waits.
      if (this.actOnAnswer(text, n, response, ws).kind !== "page") this.handleFailedRequest(action, sent);
      if (shown) this.openRedirected(response.url, shown);
    } catch (error) {
      if (page !== this.page) return;
      this.logger.error("Failed to send HTTP request:", error);
      // With a status of 4xx, the server did not do the action.
      const { status } = error as { status?: number };
      if (status && status >= 400 && status < 500) {
        this.scriptMoves.end(n, true);
        this.scriptMoves.settle();
      }
      if (ws !== null && ws === this.ws && this.sequence.isKnown && canBeAtCore(error)) {
        this.sequence.requestEnded(n); // the socket can have the result already
        if (await this.serverHas(n)) {
          this.actions.answerOnSocket(n, false, ws === this.ws);
          return;
        }
        if (page !== this.page || !this.actions.waits(n)) return;
      }
      this.handleFailedRequest(action, sent);
    } finally {
      this.sequence.requestEnded(n);
    }
  }

  /** Can this page show the answer to a redirect? */
  private canShow(address: string, answer: PageMessage | undefined): boolean {
    if (this.isHere(address)) return true;
    return answer !== undefined && (Boolean(answer.update.meta?.action) || new URL(address).origin === location.origin);
  }

  private isHere(address: string): boolean {
    const [live] = new URL(this.getLiveUrl(), location.href).href.split("#");
    return live === withoutToken(address).split("#")[0];
  }

  /**
   * The answer to a redirect brought a whole page of the app, and the client shows it. The
   * fetch used up the flash of this page, so the browser does not load it again. The old
   * socket has a different page. After a status 307 the answer is the one of an action, and
   * belongs to this page. An older core gives no name, and keeps its socket at the same address.
   */
  private openRedirected(address: string, { update: { meta, page: name } }: PageMessage): void {
    if (meta?.action || (!name && this.isHere(address))) return;
    this.showAddress(address);
    if (this.useHTTP) return;
    const epoch = ++this.navigationEpoch;
    this.events?.flush();
    this.disconnect();
    this.goToPage(name?.split(".")[0] ?? null);
    this.connect(wrapperSelector(this.wrapperElement)).catch((error) => {
      if (epoch !== this.navigationEpoch) return;
      this.logger.error("The page after a redirect has no connection:", error);
      window.location.reload();
    });
  }

  /** The action redirected to its own page with a new query. */
  private showNewAddress(response: Response): void {
    const address = newAddress(response);
    if (address) this.showAddress(address);
  }

  /** The page now has this address, and no request loads it. */
  private showAddress(address: string): void {
    const to = new URL(withoutToken(address), location.href);
    const live = to.pathname + to.search;
    // A client in a page of a different address does not change this address.
    if (this.ownsPage && this.isHere(location.href) && to.href !== location.href) history.pushState(null, "", to);
    this.liveUrlOverride = live;
    this.webSocketManager.setLiveUrl(live);
  }

  /** Does the answer to the request n come over the socket that was there when it started? */
  private takeFromSocket(response: Response, n: number, ws: WebSocket | null): boolean {
    const answer = goesOverSocket(response);
    if (!answer) return false;
    this.showNewAddress(response);
    this.actions.answerOnSocket(n, answer.worked, ws !== null && ws === this.ws);
    // The network can take the socket away without a close. The form would wait for minutes.
    if (this.actions.waits(n)) this.probe(Math.max(POSTED_ANSWER_MS, this.heartbeatMs / 2));
    return true;
  }

  /** Acts on the answer to the request n, and returns it. */
  private actOnAnswer(text: string, n: number, response?: Response, ws = this.ws): Message {
    const message = decode(text);
    if (message.kind === "page") message.update.answers = n;
    // Core did not find the socket of this action, so a new one brings what it changed. Core
    // knows nothing of an action that had no socket.
    if (message.kind === "page" && !response?.redirected && ws !== null && ws !== this.ws && this.sequence.isKnown) this.takeOldAnswer(message);
    else this.act(message);
    return message;
  }

  /**
   * Posts to the page. It throws when the server refuses, with the reason. For the action n,
   * the answer is the status 204 if its update goes over the open socket.
   */
  private async post(
    what: string,
    body: BodyInit,
    headers: Record<string, string>,
    { n, signal }: { n?: number; signal?: AbortSignal } = {}
  ): Promise<Response> {
    const { page } = this;
    let response: Response;
    let isRefused: boolean;
    do {
      if (this.doubt) {
        await this.doubt.isOver;
        if (page !== this.page) throw new Error(`${what} did not go out, because its user signed out`);
      }
      const url = this.getLiveUrl();
      const isOpen = !this.useHTTP && this.webSocketManager.getReadyState() === WebSocket.OPEN;
      this.posts++;
      response = await fetch(url, {
        method: "POST",
        credentials: "include", // Include cookies for session
        headers: { ...headers, ...this.pageToken.headers(url, isOpen ? n : undefined), Accept: "application/json" },
        body,
        signal,
      }).finally(() => this.posts--);
      isRefused = page === this.page && this.pageToken.isRefused(response);
    } while (isRefused && this.doubt); // core did nothing, because it does not know the person yet
    const session = page === this.page && !isRefused && response.ok && sessionIn(response);
    if (session) { // the action signed in or out, and the answer brought the new cookie
      this.browserSession.set(session);
      const own = newAddress(response) ?? (response.redirected ? response.url : undefined);
      this.sessionEnded({ now: true, to: otherPage(response) ?? (own && withoutToken(new URL(own, location.href).href)) });
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).trim();
      throw Object.assign(new Error(`${what} failed: ${response.status}${detail ? ` — ${detail}` : ""}`), { status: response.status });
    }
    return response;
  }

  /**
   * Ends the wait for a request that got no reply, as a refusal of the server
   * does: the form opens and keeps its text.
   */
  private handleFailedRequest(action: string, { n, submission }: Sent): void {
    this.actions.end(n, "lost");
    if (!submission) return;
    const meta = failed(action);
    this.endForm(meta, submission);
    this.dispatchUpdated(meta, { ok: true, y: [], z: [] });
  }

  /**
   * Send form with file inputs via HTTP POST multipart/form-data.
   * Used for Tier 1 file uploads where binary files are submitted via
   * HTTP fetch instead of WebSocket (avoids base64 encoding overhead).
   *
   * IMPORTANT: Callers must pass pre-captured form data (formData).
   * FormData must be built BEFORE setActiveSubmission disables the
   * form's fieldset — otherwise FormData would be empty because
   * disabled fieldsets exclude all child fields. The caller is also
   * responsible for setting the "lvt-action" entry; this method will
   * not mutate the passed FormData. Redacted fields are replaced in a copy.
   * dialog says that the action is the name of a button that only closes a dialog.
   */
  sendHTTPMultipart(
    form: HTMLFormElement,
    action: string,
    formData: FormData,
    submission?: number,
    dialog?: boolean
  ): void {
    this.repair.userActs();
    // No Content-Type: the browser sets it, with the multipart boundary.
    const sent: Sent = { n: this.actions.next(), submission, element: form };
    void this.postAction(action, sent, () => {
      const body = redactFormData(formData, form);
      this.startWaiting("request", sent, action, fieldsOf(body));
      return body;
    }, dialog ? this.pageToken.dialogHeader(this.getLiveUrl()) : {});
  }

  /**
   * POST a Proxied upload's multipart body to the live URL and apply the tree
   * response. Unlike sendHTTPMultipart this REJECTS on a non-2xx response so the
   * upload handler can surface the failure to the app; it is transport-agnostic
   * (works whether or not the WebSocket is connected).
   */
  private async postUploadMultipart(
    formData: FormData,
    signal?: AbortSignal
  ): Promise<void> {
    // X-Lvt-Upload is a non-safelisted header, so it forces a CORS preflight:
    // a cross-site page can't silently POST the user's cookies here. No
    // Content-Type: the browser sets it, with the multipart boundary.
    const headers = { "X-Lvt-Upload": "proxied" };
    await this.postUpload("Multipart upload", redactFormData(formData), headers, signal);
  }

  /**
   * Post an upload_start handshake over HTTP (WebSocket-disabled fallback) and
   * return the parsed UploadStartResponse. The X-Lvt-Upload header tells the
   * server to answer with the handshake response rather than treating the body
   * as a normal action.
   */
  private async postUploadStartHTTP(
    message: UploadStartMessage,
    signal?: AbortSignal
  ): Promise<UploadStartResponse> {
    const headers = { "Content-Type": "application/json", "X-Lvt-Upload": "start" };
    const { page } = this;
    const response = await this.post("upload_start handshake", JSON.stringify(message), headers, { signal });
    this.follow(response, page);
    const answer = decode(await response.text());
    if (answer.kind === "upload" && answer.step === "start") return answer.reply;
    throw new Error("The server gave no answer to the start of the upload");
  }

  /**
   * Post an upload_complete handshake over HTTP (Direct without the WebSocket of
   * its start, #448) and apply the server's tree response. The message has the
   * sealed file of the start, so the server can run the upload_<field>_complete
   * action.
   */
  private async postUploadCompleteHTTP(
    message: UploadCompleteHTTPMessage,
    signal?: AbortSignal
  ): Promise<void> {
    const headers = { "Content-Type": "application/json", "X-Lvt-Upload": "complete" };
    await this.postUpload("upload_complete handshake", JSON.stringify(message), headers, signal);
  }

  /** Goes to the page to which the server sent an upload, for example to log in. */
  private follow(response: Response, page: number): void {
    const other = otherPage(response);
    if (!other) return;
    if (page === this.page) this.performFullNavigation(other);
    throw new Error("The server sent the browser to a different page");
  }

  /** Posts a finished upload. Its answer is an update of the page, also if the app refused the file. */
  private async postUpload(
    what: string,
    body: BodyInit,
    headers: Record<string, string>,
    signal?: AbortSignal
  ): Promise<void> {
    const n = this.actions.next();
    const { page, ws } = this;
    this.startWaiting("request", { n, automatic: true, upload: true });
    this.sequence.request(n);
    let meta: ResponseMetadata | undefined;
    const overSocket = new Promise<ResponseMetadata | undefined>((resolve) => this.uploadEnds.set(n, resolve));
    try {
      const response = await this.post(what, body, headers, { n, signal });
      this.follow(response, page);
      const isPlaced = placeOf(response) > 0;
      if (isPlaced) {
        const text = await this.read(response, n);
        if (page !== this.page) return;
        this.takeUpdate(response, text);
      }
      if (isPlaced || this.takeFromSocket(response, n, ws)) {
        this.sequence.requestEnded(n);
        meta = await overSocket;
        if (!meta && page === this.page) throw new Error("The connection closed before the answer to the upload");
      } else {
        const text = await response.text();
        if (page !== this.page) return;
        const answer = this.actOnAnswer(text, n, response, ws);
        if (answer.kind !== "page") throw new Error(UPLOAD_REFUSED);
        if (response.redirected) this.openRedirected(response.url, answer);
        meta = answer.update.meta;
      }
    } catch (error) {
      this.actions.end(n, "lost");
      throw error;
    } finally {
      this.sequence.requestEnded(n);
      this.uploadEnds.delete(n);
    }
    if (meta?.success === false) throw new Error(refusalOf(meta));
  }

  /**
   * Handle navigation response from link interception.
   * Extracts the wrapper content from the full HTML page and replaces
   * the current wrapper content. Content comes from same-origin fetch
   * responses only (link interceptor skips external origins).
   *
   * Supports both same-handler navigation (same data-lvt-id) and
   * cross-handler navigation (different data-lvt-id). Cross-handler
   * navigation disconnects the old WebSocket, replaces the wrapper
   * content and ID, and reconnects to the new handler. The URL must
   * already be updated via pushState before this method is called
   * (done in LinkInterceptor.navigate) so the WebSocket connects to
   * the correct handler.
   */
  /**
   * Compare the set of <link rel="stylesheet"> URLs in the current
   * document's <head> against those in a fetched (parsed) document.
   * Returns true when the two pages declare different stylesheets,
   * which is our signal that swapping the body alone would leave the
   * new content styled by the wrong app's CSS. URLs are compared as
   * absolute (the live doc's via the browser-resolved .href; the
   * fetched doc's via explicit base-URL resolution against the
   * destination, since the parsed Document has no inherent base) so
   * that "/foo.css" and "https://host/foo.css" don't appear to differ.
   */
  private stylesheetsDiffer(doc: Document, destinationHref: string): boolean {
    const currentLinks = document.querySelectorAll(
      'link[rel~="stylesheet"][href]'
    );
    const current = new Set<string>();
    currentLinks.forEach((l) => {
      const href = get(l as HTMLLinkElement, "href");
      if (href) current.add(href);
    });

    const fetchedLinks = doc.querySelectorAll('link[rel~="stylesheet"][href]');
    const fetched = new Set<string>();
    fetchedLinks.forEach((l) => {
      const raw = getAttribute(l, "href");
      if (!raw) return;
      try {
        fetched.add(new URL(raw, destinationHref).href);
      } catch {
        fetched.add(raw);
      }
    });

    if (current.size !== fetched.size) return true;
    let differs = false;
    current.forEach((href) => {
      if (!fetched.has(href)) differs = true;
    });
    return differs;
  }

  /**
   * Force a full document navigation to `destinationHref`. Used when
   * an SPA-style body-swap is unsafe (e.g. cross-app navigation). The
   * indirection exists for testability — jsdom locks the real Location
   * object, so tests spy on this method instead.
   */
  private performFullNavigation(destinationHref: string): void {
    window.location.href = destinationHref;
  }

  private handleNavigationResponse(html: string, destinationHref: string): void {
    if (!this.wrapperElement) return;

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    const oldId = getAttribute(this.wrapperElement, "data-lvt-id");

    this.events?.flush(); // the user can have typed during the fetch

    // Update document title from the fetched page. Only apply if the
    // new title is non-empty — blanking the title would be surprising
    // and unhelpful.
    const newTitleText = doc.querySelector("title")?.textContent;
    if (newTitleText) {
      this.setDocumentTitle(newTitleText);
    }

    // sameWrapper: the fetched page has the same data-lvt-id as the current
    // wrapper. This means two different paths share the same handler ID.
    // handleNavigationResponse is only reached via LinkInterceptor for
    // cross-pathname navigations (same-pathname links are caught by the fast
    // path before a fetch is issued and handled via sendNavigate directly).
    // For cross-pathname same-ID, a full reconnect is correct: the server
    // must receive the new URL to re-run Mount on the right route. We fall
    // through to the newWrapper block below, which handles both same-ID and
    // different-ID handler switches identically.
    //
    // Same-pathname same-ID navigation (query-param change on the same route)
    // is covered exclusively by LinkInterceptor's fast path and navigate.test.ts.

    // Cross-app boundary: the SPA optimization (swap body, keep head)
    // only works when both pages share the same <head> contract. When
    // a user navigates from one deployed app to another that shares
    // the origin (e.g., a docs site reverse-proxying a separately-
    // deployed pattern showcase), the two apps may declare different
    // <link rel="stylesheet"> URLs. Patching only the body would leave
    // the new body styled by the previous app's CSS — broken layout
    // that "fixes itself on refresh" because a real navigation reloads
    // the head too. This guard runs BEFORE either branch (with-wrapper
    // and no-wrapper) below, because both branches end up swapping body
    // content while the head stays unchanged. The destination page may
    // not have a data-lvt-id at all (e.g., a static docs page), so the
    // check cannot live inside the wrapper-found branch.
    if (this.stylesheetsDiffer(doc, destinationHref)) {
      this.logger.info(
        "Cross-app navigation detected (different <link rel=\"stylesheet\"> set in fetched HTML); falling back to full navigation"
      );
      this.performFullNavigation(destinationHref);
      return;
    }

    // A client in a page that it does not own leaves these tags to the host page.
    if (this.ownsPage) this.pageTags?.goTo(doc);

    // Check for any handler wrapper (same-ID cross-path or different handler)
    const newWrapper = doc.querySelector("[data-lvt-id]");
    if (newWrapper) {
      const newId = getAttribute(newWrapper, "data-lvt-id");
      // Guard: attribute exists (we queried by [data-lvt-id]) but could be empty
      if (!newId) {
        this.logger.warn("Cross-handler navigation: new wrapper has empty data-lvt-id");
        window.location.reload();
        return;
      }


      // Clean up stale event listeners keyed to the old wrapper ID.
      // Each component knows its own listener keys, so we delegate.
      this.linkInterceptor.teardownForWrapper(oldId);

      // Supersede any previous in-flight connect() from an earlier navigation
      const myEpoch = ++this.navigationEpoch;

      this.disconnect();
      setAttribute(this.wrapperElement, "data-lvt-id", newId);
      this.goToPage(getAttribute(newWrapper, PAGE_ATTRIBUTE));
      call(this.wrapperElement, "replaceChildren", ...nodesIn(newWrapper).map((n) => cloneOf(n, true)));

      // Set up event delegation and link interception immediately so the
      // new content has working listeners BEFORE the async connect() runs.
      // connect() will re-run these internally, which is safe: both setup
      // methods are idempotent — they remove any existing listener with
      // the same key before adding the new one. Calling them twice in
      // quick succession results in a single active listener per event
      // type per wrapper ID.
      this.attachActions(this.wrapperElement);
      this.linkInterceptor.setup(this.wrapperElement);

      // Scroll to top for cross-handler navigation
      window.scrollTo(0, 0);

      // Update the live URL used by HTTP methods AND the WebSocket
      // manager to derive the reconnect path. We use private overrides
      // on both so the caller-provided options object is never mutated.
      // Hash fragments are intentionally excluded — the WebSocket path
      // comes from pathname+search only.
      //
      // liveUrl convention: it is always the CURRENT PAGE PATH, not a
      // separate endpoint. Each LiveTemplate handler route is both the
      // HTTP page and the WebSocket endpoint for that handler, so the
      // page path and the WebSocket path are always the same. Apps that
      // need a different WebSocket endpoint should set `wsUrl`, which
      // takes precedence over `liveUrl` in WebSocketManager.
      //
      // Invariant: link-interceptor.ts calls pushState BEFORE invoking
      // handleNavigationResponse, so window.location here always
      // reflects the final target URL (not the previous one). This is
      // why liveUrlOverride is never stale for cross-pathname navigations
      // even if sendNavigate had previously set it to a same-pathname URL.
      const newLiveUrl =
        window.location.pathname + window.location.search;
      this.liveUrlOverride = newLiveUrl;
      this.webSocketManager.setLiveUrl(newLiveUrl);

      // In HTTP mode there is no persistent WebSocket connection — skip
      // connect() so we don't unexpectedly create a WebSocket. The DOM swap
      // and event re-setup above are sufficient for HTTP-mode apps; the next
      // user action will POST via the normal HTTP send path.
      if (!this.useHTTP) {
        // Reconnect to the new handler. The server sends an initial tree
        // that produces the same DOM as the fetched HTML.
        //
        // Escape the wrapper ID to defend against (pathological) server
        // responses with special characters that would break the
        // attribute selector. Only `"` and `\` need escaping inside a
        // double-quoted attribute value selector (`[attr="..."]`), and
        // we prefer a manual escape over CSS.escape() which is not
        // available in jsdom test environments.
        //
        // Epoch semantics: the failure branch is guarded by the epoch
        // check to avoid stale reloads. The success branch has no work
        // to do — there's nothing for handleNavigationResponse to undo
        // on success.
        //
        // Known limitation: if two cross-handler navigations run in rapid
        // succession (A then B), A's connect() might still be executing
        // its post-await setup (useHTTP assignment, initial state
        // rendering, event delegation) when B starts. Because there's
        // only one WebSocketManager transport at a time, B's disconnect()
        // kills A's in-flight transport, and B's setup happens on the
        // wrapper with B's ID. If A's post-await code runs AFTER B sets
        // the wrapper ID, A's querySelector lookup would already be
        // stale (it captured the wrapper synchronously before the await).
        // A true fix requires making connect() itself cancellable with
        // an AbortSignal, which is out of scope for this PR. In practice,
        // two successive SPA navigations within a single event loop tick
        // are rare, and the idempotent setup methods minimize fallout.
        const escapedId = newId.replace(/[\\"]/g, "\\$&");
        const selector = `[data-lvt-id="${escapedId}"]`;
        this.connect(selector).catch((err) => {
          if (myEpoch !== this.navigationEpoch) return;
          this.logger.error("Cross-handler reconnect failed:", err);
          window.location.reload();
        });
      }
      return;
    }

    // Non-LiveTemplate page — disconnect the old WebSocket (it's pointing
    // to a handler whose DOM is about to be replaced) and tear down the
    // old listeners keyed to the previous wrapper ID, then use body
    // content fallback.
    this.linkInterceptor.teardownForWrapper(oldId);
    this.disconnect();
    this.goToPage(null);
    const body = doc.querySelector("body");
    if (body) {
      call(this.wrapperElement, "replaceChildren", ...Array.from(body.childNodes).map((n) => cloneOf(n, true)));
    }
    this.attachActions(this.wrapperElement);
    this.linkInterceptor.setup(this.wrapperElement);
  }

  /** The wrapper now has a different page. An older core gives it no name. */
  private goToPage(name: string | null): void {
    if (this.wrapperElement && name === null) removeAttribute(this.wrapperElement, PAGE_ATTRIBUTE);
    else if (this.wrapperElement) setAttribute(this.wrapperElement, PAGE_ATTRIBUTE, name!);
    this.pageToken.newPage(name);
  }

  private dispatchUpdated(meta: ResponseMetadata | undefined, { y, z }: UpdateRules): void {
    this.messageCount++;
    if (this.wrapperElement) dispatch(this.wrapperElement, new CustomEvent("lvt:updated", {
        detail: {
          messageCount: this.messageCount,
          action: meta?.action,
          success: meta?.success,
          rules: { y, z },
        },
      }));
  }

  /** Core takes the answer only from the connection or the session of the update. */
  private sendRecord(message: string, overSocket?: boolean): void {
    if (overSocket) {
      this.webSocketManager.send(message);
      return;
    }
    fetch(this.getLiveUrl(), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", "X-Lvt-Inspect": "1" },
      body: message,
    }).catch((error) => this.logger.warn("The record of the update did not arrive:", error));
  }

  /** False for an app in a page that it does not own. */
  private get ownsPage(): boolean {
    return !this.options.embedded;
  }

  private setDocumentTitle(title: string): void {
    if (this.ownsPage) Reflect.set(Document.prototype, "title", title, document); // a form with the name "title" hides document.title
  }

  /**
   * Update a live DOM element with new tree data
   * @param element - DOM element containing the LiveTemplate content (the wrapper div)
   * @param update - Tree update object from LiveTemplate server. The client keeps parts of
   * it, so do not change it after the call.
   * @param meta - Optional metadata about the update (action, success, errors)
   * @returns The rules that decided how the page changes, and ok. When ok is false, the
   * page is wrong: ask the server for the full tree, and call this again with it and
   * with the same meta, because no form got the reply yet. If a page script calls this
   * while an update changes the page, or while others wait, the new update waits too. Its
   * result then has no rules, and ok says nothing about it.
   */
  updateDOM(element: Element, update: TreeNode, meta?: ResponseMetadata): UpdateRules {
    let rules: UpdateRules = { ok: true, y: [], z: [] };
    this.turns.take(() => {
      this.user.forgetOtherValues(); // what this message brings is new
      this.showing(() => (rules = this.updateNow(element, update, meta)));
    });
    return rules;
  }

  /**
   * A page can replace `updateDOM`, so the messages of the server go through it too. Such
   * a function can give back anything, and it can call the one of the client later or never.
   * So the rules do not come from it. Undefined if the page did not change yet.
   */
  private updateInTurn(element: Element, update: TreeNode, cause: Cause): UpdateRules | undefined {
    const sent: SentUpdate = { cause };
    this.sent.set(update, sent);
    this.sentNow = sent;
    try {
      this.turns.asPart(() => void this.updateDOM(element, update));
    } finally {
      this.sentNow = undefined;
    }
    return sent.rules;
  }

  private updateNow(element: Element, update: TreeNode, meta?: ResponseMetadata): UpdateRules {
    const rules: UpdateRules = { ok: true, y: [], z: [] };
    const known = this.sent.get(update) ?? this.sentNow; // the page can give a copy of the tree
    const sent = known?.rules ? undefined : known;
    if (sent) sent.rules = rules;
    const cause: Cause = sent?.cause ?? { from: "push" };
    this.keepsFiles = cause.uploads === true;
    this.user.start(element, cause);
    let changed: boolean;
    try {
      changed = this.turns.change(() => this.changePage(element, update, rules, typeof cause.from === "object"));
    } catch (error) {
      this.logger.error(`An update of the page failed in ${this.stage}:`, error);
      rules.ok = false;
      rules.failed = { stage: this.stage, because: String(error) };
      // The old tree stays, and the next update compares the full page with it.
      this.domBehindState = true;
      if (this.stage === "patch") this.memory.broke(element);
      this.forgetChanges();
      this.user.focus.giveBack();
      this.user.end();
      if (sent && sent !== this.sentNow) this.repair.took(false, { submission: 0 }); // nobody waits for the result
      return rules;
    } finally {
      this.record?.endOfMorph();
      this.keepsFiles = false;
    }
    if (changed) this.user.focus.giveBack();
    this.user.end(cause, changed);
    if (cause.from === "connect" || cause.from === "full") {
      this.endedUnseen = [];
      this.awaitsFirstTree = false;
    }
    if (changed) this.afterChange(element);
    if (meta) {
      this.endForm(meta, this.formLifecycleManager.waiting);
    }
    return rules;
  }

  /** Merge, Render and Patch. Returns false when the page stays as it is. */
  private changePage(element: Element, update: TreeNode, rules: UpdateRules, isAnswer: boolean): boolean {
    this.stage = "merge";
    if (this.changes?.element !== element) this.forgetChanges();
    const { record, domBehindState } = this;
    const merged = this.treeRenderer.applyUpdate(update, record?.merge);
    this.stage = "render";
    record?.merged(merged.tree);
    if (this.writeTexts(element, update, merged)) {
      decide(rules, "z7");
      return true;
    }

    // The action still completed, so updateDOM uses its reply. Without it, an action
    // that changes nothing leaves its form locked. A page that waits for an earlier
    // update, or that has an element that did not take it, is compared in any case.
    // Without a WebSocket, core can answer an action with the full page. If it is the page
    // that the client has, the action changed nothing, and what a script moved stays.
    const watch = this.changes ?? new Changes(element, this.edited, this.scriptMoves);
    const hooks = new PageHooks(this.user, this.changes, watch, this.scriptMoves.held());
    if (!merged.changed && (isAnswer || !hasStatics(update)) && !domBehindState && !hooks.isBehind(this.memory)) {
      decide(rules, "z1");
      return false;
    }
    const { shown } = this;
    const isAsShown = shown?.element === element && !domBehindState && this.isRight;
    if (!isAsShown) this.texts.forget();
    const rendered = render(merged.tree, shown?.element === element ? shown.tree : undefined, merged.lists);
    const wanted = parsePage(element, rendered.html);
    rules.y = rendered.rules;
    this.stage = "patch";
    const wrote = this.show(element, merged, rendered, wanted, hooks, watch, rules);
    if (wrote && isAsShown) this.texts.learn(element, shown.tree, merged.tree, update, wrote);
    else this.texts.forget();
    this.treeRenderer.keep(merged.tree);
    this.shown = { element, tree: merged.tree };
    this.domBehindState = false;
    if (!shown) this.noteRowsLater();
    return true;
  }

  /** After the first tree, when the browser has time: see `noteRows`. */
  private noteRowsLater(): void {
    const { shown } = this;
    const note = (): void => {
      const { changes, memory } = this;
      if (!shown || this.shown !== shown || this.domBehindState || !memory.isRight || !changes?.isQuiet) return;
      noteRows(shown.element, shown.tree, memory);
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(note, { timeout: 1000 });
    else setTimeout(note, 50);
  }

  /** The page is as the last tree says, but not in an element that the client leaves alone. */
  private get isRight(): boolean {
    return this.memory.isRight && !this.user.owes && !!this.changes?.isQuiet;
  }

  /** The short way for a message that changes only texts of which the place is known. */
  private writeTexts(element: Element, update: TreeNode, { tree, changed }: Merged): boolean {
    const { changes, shown } = this;
    if (!changed || !changes || this.looksAtAll || this.record || this.domBehindState || this.memory.hasDrawn || shown?.element !== element) return false;
    const writes = this.texts.find(shown.tree, tree, update);
    if (!writes || !this.isRight) return false;
    for (const [node, text] of writes) node.data = text;
    changes.leaveOut();
    this.treeRenderer.keep(tree);
    this.shown = { element, tree };
    this.lookAt = changes;
    return true;
  }

  /** Patch. Gives the texts that it wrote, if it wrote nothing else. */
  private show(
    element: Element,
    { tree, lists }: Merged,
    rendered: Rendered,
    wanted: ReturnType<typeof parsePage>,
    hooks: PageHooks,
    watch: Changes,
    rules: UpdateRules
  ): readonly TextWrite[] | undefined {
    const { changes, memory } = this;
    let wrote: readonly TextWrite[] | undefined;
    const shown = this.shown?.element === element ? this.shown.tree : undefined;
    const parents = changes?.takeParents();
    memory.touch(parents?.keys());
    memory.scriptChanged(changes?.takeChanged() ?? []);
    memory.cameBack(changes?.takeBack() ?? []);
    watch.patch();
    this.scriptMoves.paused = true;
    this.user.compares();
    this.nodeKeys.update(rowIdsOf(tree, lists));
    this.user.focus.remember(element);
    if (this.logger.isDebugEnabled()) warnDuplicateKeys(element, this.logger, this.nodeKeys);
    this.eventsLookAt = changes;
    this.lookAt = this.looksAtAll ? undefined : changes;
    const emptyMovedFiles = rememberRows(element, this.nodeKeys, this.keepsFiles, (input) => this.uploadHandler.inputEmptied(input));
    decide(rules, shown ? "z7" : "z3");
    try {
      wrote = patch(element, wanted, hooks, memory, rendered);
    } catch (err) {
      // Patch throws NeedsAllRows before the first change.
      if (!(err instanceof NeedsAllRows)) {
        this.logger.error("A change of the page failed; comparing the full page:", err);
        this.lookAt = this.eventsLookAt = undefined; // it can stop before it notes an element
      }
      decideAgain(rules, String(err));
      const full = render(tree);
      patch(element, parsePage(element, full.html), hooks, memory, full);
    } finally {
      if (memory.touchedInUpdate(watch.patched())) wrote = undefined;
      this.scriptMoves.paused = false;
      if (this.lookAt !== watch) watch.stop();
      // A script can change the page from here on, for example when a field gets the focus back.
      this.changes = new Changes(element, this.edited, this.scriptMoves).watch(true);
      this.scriptMoves.listen();
      emptyMovedFiles(); // also after an error, because the page can have a part of the update
    }
    if (hooks.drag) {
      // The lists that the user holds do not have the order of the tree.
      memory.changedByScript(hooks.drag.lists);
      return undefined;
    }
    return wrote;
  }

  /** What the page needs after its elements changed. */
  private afterChange(element: Element): void {
    // Preview-mode hydration: fill [data-lvt-redact] elements from sessionStorage
    // (.value for inputs, textContent for spans). Runs on the LIVE element AFTER
    // Patch (not the detached new HTML before it): a redacted element is
    // static, so it's never re-walked in an update patch — the committed DOM is
    // the only place to catch it. No-op when nothing is tagged/stored.
    hydrateRedactedTokens(element);

    // Preview-mode uploads: re-attach local object URLs to any
    // [data-lvt-upload-preview] placeholder the server just re-rendered, so the
    // on-device preview survives server updates (same rationale as redact).
    this.uploadHandler.hydratePreviews(element);

    // Post-render attribute pass.
    //
    // Every lvt-* attribute handler — built-in and third-party alike — is a
    // registry entry, and this loop is the only thing that runs them. The
    // registry is read LIVE on every render rather than snapshotted at
    // construction, so a handler registered by a bundle that loaded after core
    // participates from its very next render.
    //
    // A handler's category decides whether it runs on a render that changed
    // nothing structural (see attribute-registry.ts). `wire-idempotent`
    // handlers only attach listeners, and find nothing new on a page with the
    // same elements, so they are skipped unless an element was added or got a
    // new lvt-* attribute.
    const changes = this.lookAt;
    this.looksAtAll = false;
    // It notes what a handler adds for the handlers after it, and `this.changes` for the
    // next look. After a direct write, both are the same.
    const isOwn = changes !== this.changes;
    if (isOwn) changes?.watch();
    const domChanged = changes?.any ?? true;
    const roots = {
      scanRoot: element,
      wrapperRoot: this.wrapperElement || element,
      changes,
    };
    runRegisteredHandlers(roots, this.boundSend, domChanged);

    if (domChanged) {
      this.eventDelegator.setupDOMEventTriggerDelegation(changes);
    }

    // Instance-bound built-ins: handlers that need a per-client object rather
    // than module state, so they cannot be registered at module load. They run
    // after the module registry, holding the position their hardcoded calls had.
    runHandlers(this.instanceHandlers, roots, this.boundSend, domChanged);

    // Action routing stays OUTSIDE the registry by design: lvt-on:, lvt-mod: and lvt-key
    // have one implementation. It finds the new event names and the new fields.
    if (this.events) {
      // If the handlers read the full page, `this.changes` has what they added.
      const looks = changes ? [changes] : this.eventsLookAt ? [this.eventsLookAt, this.changes!] : [];
      if (!looks.length) this.events.scan(element);
      for (const look of looks) {
        look.places().filter((el) => isInPage(el)).forEach((el) => this.events!.scan(el));
        look.touched.forEach((el) => isInPage(el) && this.events!.scan(el, true));
      }
      this.eventsLookAt = undefined;
    }
    this.repeatSaves();
    if (isOwn) changes?.stop();
  }

  /** The next look for lvt-* attributes reads the full page. */
  private forgetChanges(): void {
    this.changes?.stop();
    this.lookAt?.stop();
    this.changes = this.lookAt = this.eventsLookAt = undefined;
  }

  /**
   * Get current tree state (for debugging)
   */
  getTreeState(): TreeNode {
    return this.treeRenderer.getTreeState();
  }
}

// Built-ins register first, at module load, before any page script can run.
// That ordering is what gives them the earliest registry slots — so a
// third-party handler claiming a built-in name is the one that gets warned
// about, and built-ins keep the order their hardcoded call sequence had.
registerBuiltinHandlers();

// Then anything a page script queued on `window.lvtAttributes` before this
// bundle evaluated — an inline script ignores `defer`, so it runs first.
installAttributeQueue();
