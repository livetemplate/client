/**
 * LiveTemplate TypeScript Client
 *
 * Reconstructs HTML from tree-based updates using cached static structure,
 * following the Phoenix LiveView optimization approach.
 */

import { matches } from "./dom/form-methods";
import { warnDuplicateKeys } from "./dom/duplicate-keys";
import { keepChoice, unpickDefault } from "./utils/select-choice";
import { NodeKeys } from "./utils/node-key";
import { rememberRows } from "./utils/chosen-files";
import { controlKey, countControlKeys } from "./utils/control-key";
import { LOST_PLACE, morphByKey } from "./utils/repeated-keys";
import { decode, IS_PAGE, WIRE, type ErrorMessage, type Message, type PageMessage, type ResultMessage, type UploadMessage } from "./state/decode";
import { FocusManager } from "./dom/focus-manager";
import { setupToastClickOutside } from "./dom/directives";
import { EventDelegator } from "./dom/event-delegation";
import { LinkInterceptor } from "./dom/link-interceptor";
import { PageTags } from "./dom/page-tags";
import { ObserverManager } from "./dom/observer-manager";
import { LoadingIndicator } from "./dom/loading-indicator";
import { FormDisabler } from "./dom/form-disabler";
import { setupReactiveAttributeListeners } from "./dom/reactive-attributes";
import { preserveOneShotGuards, reapplyClientOwnedState } from "./dom/client-owned-state";
import { setupInvokerPolyfill } from "./dom/invoker-polyfill";
import { setupHashLink, teardownHashLink, openFromHash, safeMatchesPopoverOpen } from "./dom/hash-link";
import { hydrateRedactedTokens, redactFormData, redactOutgoingMessage } from "./dom/redact";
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
import { TreeRenderer } from "./state/tree-renderer";
import {
  RangeDomApplier,
  RANGE_PLACEHOLDER_ATTR,
} from "./state/range-dom-applier";
import { FormLifecycleManager } from "./state/form-lifecycle-manager";
import { ChangeAutoWirer, OWN_FORM } from "./state/change-auto-wirer";
import { NO_NUMBER, OpenActions, type ActionEnd, type OpenAction } from "./state/open-actions";
import { InOrder } from "./state/in-order";
import { asPage, type PlacedMessage, SocketSequence } from "./state/socket-sequence";
import { errorParts, FULL_PAGE, Repair, type Reply, withoutLists } from "./state/repair";
import { Changes } from "./state/changes";
import { keepElement, notApplied, UpdateRecord, visitElement } from "./state/update-record";
import { fetchInitialState, WebSocketManager } from "./transport/websocket";
import { FULL_PAGE_PARAM, goesOverSocket, locationIn, newAddress, otherPage, PAGE_ATTRIBUTE, PageToken, placeOf, WAITING_MARK, withoutToken, worked } from "./transport/page-token";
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
export { setupReactiveAttributeListeners } from "./dom/reactive-attributes";

// The public attribute-handler API. `registerAttribute` MUST be a module-level
// named export, not only a class static: the browser build runs
// `--global-name=LiveTemplateClient` over this module, so `window.LiveTemplateClient`
// is the module NAMESPACE object and `LiveTemplateClient.registerAttribute(...)`
// — the spelling every doc example uses — resolves to this export. The class
// itself sits at `LiveTemplateClient.LiveTemplateClient` in that build.
export { registerAttribute } from "./attribute-registry";
export { LIFECYCLE_EVENTS } from "./event-spec";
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

// The checked state the server last rendered for each checkbox and radio. It
// tells "the server changed its mind" from "the server re-rendered what it
// already had", and the user's pick from the server's (see onBeforeElUpdated).
const lastRenderedChecked = new WeakMap<Element, boolean>();

// With no record yet, the attribute is still the server's first render.
function renderedChecked(el: HTMLInputElement): boolean {
  return lastRenderedChecked.get(el) ?? el.hasAttribute("checked");
}

// userPicked reports whether the user changed the control since the server
// last rendered it. A radio group is one choice, so a radio counts as picked
// when the user chose any radio of its group.
function userPicked(el: HTMLInputElement): boolean {
  if (el.type !== "radio" || !el.name) return el.checked !== renderedChecked(el);
  const root = el.getRootNode() as ParentNode;
  return Array.from(
    root.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked')
  ).some(
    (radio) =>
      radio.name === el.name && radio.form === el.form && !renderedChecked(radio)
  );
}

/** How often one update compares the page, when morphdom loses its place. */
const MAX_MORPH_PASSES = 5;

// Input types whose value the user does not type, so the keep-typed-value
// rule in onBeforeElUpdated leaves them to their own handling. A hidden
// input's value is the server's, as before.
const UNTYPED_INPUTS = new Set(["checkbox", "radio", "file", "hidden"]);

/** Core counts these messages, see SocketSequence. */
function hasPlace(message: Message): message is PlacedMessage {
  return message.kind === "page" || message.kind === "result" || (message.kind === "error" && message.code === "render");
}

/** Core can have the action of a request that ended this way. The other refusals come from core. */
function canBeAtCore(error: unknown): boolean {
  const status = (error as { status?: number }).status;
  return status === undefined || (status >= 502 && status <= 504);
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

/** Where a message comes from. */
interface Origin {
  overSocket?: boolean;
  /** An answer over HTTP comes again, after the full page of the socket. */
  again?: boolean;
}

const UPLOAD_REFUSED = "The server refused the upload";

/** Why the app refused an upload. Its action is upload_<field>_complete. */
function refusalOf({ errors, action }: ResponseMetadata): string {
  const field = /^upload_(.*)_complete$/.exec(action ?? "")?.[1] ?? "";
  return errors?.[field] ?? Object.values(errors ?? {})[0] ?? UPLOAD_REFUSED;
}

/**
 * Gives an element of a document that is not shown its new HTML. A <noscript> has
 * only text where scripts run, so HTML with one is parsed in the shown document.
 */
function fill(wrapper: Element, html: string): void {
  if (!/<noscript[\s>]/i.test(html)) {
    wrapper.innerHTML = html;
    return;
  }
  const shown = document.createElement(wrapper.tagName);
  shown.innerHTML = html;
  wrapper.replaceChildren(...Array.from(shown.childNodes));
}

/** The fields of a form that goes as multipart. A name with more than one value has a list. */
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
type Sent = { -readonly [K in keyof Known]: Known[K] } & { readonly n: number };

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
  private readonly rangeDomApplier: RangeDomApplier;
  private readonly nodeKeys = new NodeKeys();
  /** The page does not show the tree: an update waits or failed. */
  private domBehindState = false;
  /** The stage of the update that runs now. */
  private stage: "merge" | "render" | "patch" = "merge";
  /** Without it, the next look for lvt-* attributes reads the full page. */
  private changes: Changes | undefined;
  private readonly focusManager: FocusManager;
  private readonly logger: Logger;

  // Transport properties
  private readonly pageToken = new PageToken();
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
  // false the delegator leaves form submits to the browser (see
  // EventDelegationContext.hasTransport).
  private transportChosen: boolean = false;

  // Rate limiting: cache of debounced/throttled handlers per element+eventType
  private rateLimitedHandlers: WeakMap<Element, Map<string, Function>> =
    new WeakMap();

  private eventDelegator: EventDelegator;
  private linkInterceptor: LinkInterceptor;
  private observerManager: ObserverManager;
  private formLifecycleManager: FormLifecycleManager;
  private loadingIndicator: LoadingIndicator;
  private formDisabler: FormDisabler;
  private uploadHandler: UploadHandler;
  private changeAutoWirer: ChangeAutoWirer;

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
    delegatedEventsChanged: () => this.eventDelegator.setupEventDelegation(),
    handlers: () => this.instanceHandlers,
  };

  // Initialization tracking for loading indicator
  private isInitialized: boolean = false;
  private wireWarned = false;
  private fullPageRequest = 0;
  private readonly repair = new Repair({
    ask: (newer) => this.askForFullPage(newer),
    use: (replies) => {
      this.useReplies(replies);
      for (const { meta, used } of replies) if (meta && !used) this.dispatchUpdated(meta, { ok: false, y: [], z: [] });
    },
    showRest: (reply) => this.showRest(reply),
    gaveUp: () => {
      this.logger.error("The page does not show the state of the server.");
      this.wrapperElement?.dispatchEvent(
        new CustomEvent("lvt:error", { detail: { code: "update_failed", errors: {} } })
      );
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

    this.treeRenderer = new TreeRenderer(this.logger.child("TreeRenderer"));
    this.rangeDomApplier = new RangeDomApplier({
      logger: this.logger.child("RangeDomApplier"),
      nodeKeys: this.nodeKeys,
      renderItem: (item, statics) => this.treeRenderer.renderRangeItem(item, statics),
      renderSlot: (item, slot) => this.treeRenderer.renderSlot(item, slot),
      onNodeAdded: (row) => this.changes?.add(row),
    });
    this.focusManager = new FocusManager(this.logger.child("FocusManager"));

    this.formLifecycleManager = new FormLifecycleManager();
    this.loadingIndicator = new LoadingIndicator();
    this.formDisabler = new FormDisabler();

    // Initialize upload handler
    this.uploadHandler = new UploadHandler(
      (message) => this.passOn(message, { automatic: true }),
      {
        onProgress: (entry) => {
          // Trigger DOM update to refresh upload progress
          if (this.wrapperElement) {
            this.wrapperElement.dispatchEvent(
              new CustomEvent("lvt:upload:progress", {
                detail: { entry },
              })
            );
          }
        },
        onComplete: (uploadName, entries) => {
          this.logger.info(`Upload complete: ${uploadName}`, entries);
          if (this.wrapperElement) {
            this.wrapperElement.dispatchEvent(
              new CustomEvent("lvt:upload:complete", {
                detail: { uploadName, entries },
              })
            );
          }
        },
        onError: (entry, error) => {
          this.logger.error(`Upload error for ${entry.id}:`, error);
          if (this.wrapperElement) {
            this.wrapperElement.dispatchEvent(
              new CustomEvent("lvt:upload:error", {
                detail: { entry, error },
              })
            );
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
      {
        getWrapperElement: () => this.wrapperElement,
        getRateLimitedHandlers: () => this.rateLimitedHandlers,
        parseValue: (value: string) => this.parseValue(value),
        send: (message: any, submission?: number) => {
          if (submission === undefined) this.send(message);
          else this.passOn(message, { submission, element: this.formLifecycleManager.form(submission) });
        },
        sendHTTPMultipart: (
          form: HTMLFormElement,
          action: string,
          formData: FormData,
          submission?: number,
          dialog?: boolean
        ) => this.sendHTTPMultipart(form, action, formData, submission, dialog),
        setActiveSubmission: (
          form: HTMLFormElement | null,
          button: HTMLButtonElement | null,
          originalButtonText: string | null
        ) =>
          this.formLifecycleManager.setActiveSubmission(
            form,
            button,
            originalButtonText
          ),
        getWebSocketReadyState: () => this.webSocketManager.getReadyState(),
        triggerPendingUploads: (uploadName: string, input: HTMLInputElement) =>
          this.uploadHandler.triggerPendingUploads(uploadName, input),
        hasTransport: () => this.transportChosen,
      },
      this.logger.child("EventDelegator")
    );

    this.linkInterceptor = new LinkInterceptor(
      {
        getWrapperElement: () => this.wrapperElement,
        handleNavigationResponse: (html: string, destinationHref: string) =>
          this.handleNavigationResponse(html, destinationHref),
        sendNavigate: (href: string) => this.sendNavigate(href),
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

    this.changeAutoWirer = new ChangeAutoWirer(
      {
        getWrapperElement: () => this.wrapperElement,
        send: (message) => this.passOn(message, { automatic: true }),
      },
      this.logger.child("ChangeAutoWirer")
    );

    this.webSocketManager = new WebSocketManager({
      options: this.options,
      pageToken: this.pageToken,
      logger: this.logger.child("Transport"),
      onConnected: () => {
        this.ws = this.webSocketManager.getSocket();
        this.shownAnswers = [];
        this.beforeSocket = this.actions.newest;
        this.logger.info("WebSocket connected");
        if (typeof document !== "undefined" && document.hidden) this.ping(); // opened in the background

        // Clear flash-related query params from URL to prevent stale flash on reload
        // This handles the redirect pattern: /auth?error=invalid_credentials
        this.clearFlashQueryParams();

        this.options.onConnect?.();
        this.wrapperElement?.dispatchEvent(new Event("lvt:connected"));
        // Arm the liveness heartbeat on every (re)connect. Idempotent, and a
        // no-op unless the app opted in via data-lvt-heartbeat-ms.
        this.startHeartbeat();
      },
      onDisconnected: () => {
        this.questions.forEach((end) => end(false));
        this.sequence.close();
        this.repair.closed();
        this.actions.socketClosed();
        this.uploadHandler.connectionLost();
        this.ws = null;
        this.logger.info("WebSocket disconnected");
        this.options.onDisconnect?.();
        this.wrapperElement?.dispatchEvent(new Event("lvt:disconnected"));
        // The full page went away with the socket. A new connection brings its own, and
        // after this call a close by the client itself is complete.
        queueMicrotask(() => {
          if (this.repair.waits) this.askForFullPage();
        });
      },
      onSessionEnded: () => this.sessionEnded(),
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
   * Auto-initialize when DOM is ready
   * Called automatically when script loads
   */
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

  static autoInit(): void {
    const autoInitLogger = createLogger({ scope: "Client:autoInit" });
    const init = () => {
      const wrapper = document.querySelector("[data-lvt-id]");
      if (wrapper) {
        // Debug mode: opt in with `data-lvt-debug` on the wrapper, falling back
        // to <body>. Presence turns it on; "false" keeps it off.
        const debugAttr =
          wrapper.getAttribute("data-lvt-debug") ??
          document.body?.getAttribute("data-lvt-debug") ??
          null;

        const client = new LiveTemplateClient({
          debug: debugAttr !== null && debugAttr !== "false",
        });
        client.wrapperElement = wrapper;

        // Check if loading indicator should be shown
        const shouldShowLoading =
          wrapper.getAttribute("data-lvt-loading") === "true";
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
          wrapper.getAttribute("data-lvt-loading-debounce-ms") ??
          document.body?.getAttribute("data-lvt-loading-debounce-ms") ??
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
            wrapper.addEventListener(
              "lvt:updated",
              () => {
                client.loadingIndicator.enablePerActionIndicator(debounceMs);
              },
              { once: true, capture: true }
            );
          }
        }

        // Liveness heartbeat: ON by default (see the field). Override via
        // `data-lvt-heartbeat-ms` on the wrapper (server-set), falling back to
        // <body> like the debounce attr: "0" opts OUT, any value ≥ 1000 sets the
        // interval. An absent/typo'd value keeps the default. The 1s floor avoids
        // a pathological tight ping loop from a fat-fingered "20" etc.
        const heartbeatAttr =
          wrapper.getAttribute("data-lvt-heartbeat-ms") ??
          document.body?.getAttribute("data-lvt-heartbeat-ms") ??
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
    const { meta, answers, reset } = message.update;
    if (meta && answers !== undefined && !this.actions.waits(answers)) return;
    if (meta) this.act({ ...message, update: { tree: {}, meta, answers, reset } }, { overSocket: true });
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
    this.wrapperElement?.dispatchEvent(new CustomEvent("lvt:error", { detail: { code, topic, message, answers, errors } }));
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
    const { update } = message;
    if (!this.isInitialized) {
      this.loadingIndicator.hide();
      this.formDisabler.enable(this.wrapperElement);
      this.wrapperElement?.removeAttribute("data-lvt-loading");
      this.isInitialized = true;
      // Re-run after first render — setupHashLink()'s internal call
      // fired before server content existed in the DOM.
      openFromHash();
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
      this.changeAutoWirer.setCapabilities(update.meta.capabilities);
    }
    if (update.meta?.attributes) {
      reportUnclaimedAttributes(update.meta.attributes, this.instanceHandlers);
    }
    // Analyze statics before updateDOM so wireElements() inside updateDOM
    // has bound fields to work with. Additive: new fields from conditionally
    // rendered templates are detected as they appear in updates.
    this.changeAutoWirer.analyzeStatics(update.tree);

    const record = update.number === undefined ? undefined : new UpdateRecord(element, message, before);
    this.record = record;
    let rules: UpdateRules;
    try {
      this.keepsFiles = update.uploads === true;
      rules = this.updateDOM(element, update.tree);
    } finally {
      this.record = undefined;
      this.keepsFiles = false;
    }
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
    this.useReplies(done);
    this.keepAnswer(reply, before, done);
    this.showTags(update);
    if (!fullOverHTTP) tell();
    for (const { meta } of done) this.dispatchUpdated(meta, rules);
    // The newest one last, because it wins.
    for (const { message, used } of again.sort((a, b) => (a.answers ?? 0) - (b.answers ?? 0))) {
      const { tree, title, tags } = message!.update;
      this.actOnPage(used ? { ...message!, update: { tree, title, tags } } : message!, { again: true });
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
    const rules = this.updateDOM(this.wrapperElement, tree);
    this.useReplies([reply]);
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
    const { meta, answers, reset } = message.update;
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
      submission,
      message: from.overSocket || from.again || isOld ? undefined : message,
      late,
    };
  }

  private useReplies(replies: Reply[]): void {
    for (const { meta, answers, submission, used } of replies) {
      if (!meta || used) continue;
      if (meta.noMethod) {
        this.logger.warn(`No method has the name of the button "${meta.action}". It only closes its dialog.`);
      }
      if (answers !== undefined) {
        this.uploadEnds.get(answers)?.(meta);
        this.actions.end(answers, meta.success ? "accepted" : "refused");
        if (!submission) this.formLifecycleManager.releaseUnsent();
      }
      this.formLifecycleManager.handleResponse(meta, submission);
    }
  }

  /** Hears of the end of each action, one time, the oldest first. */
  private actionEnded({ n, result, over, submission, action, withoutAnswer }: ActionEnd): void {
    const meta = withoutAnswer ? { success: true, errors: {}, action } : undefined;
    this.uploadEnds.get(n)?.(meta); // after its answer, this does nothing
    if (meta && submission) this.formLifecycleManager.handleResponse(meta, submission);
    if (result === "lost" && (over === "socket" || over === "posted")) this.formLifecycleManager.release(submission);
  }

  /** Puts the errors of the answers back that the full page over HTTP does not have. */
  private showErrors(element: Element, replies: Reply[]): void {
    const newest = replies.filter((r) => r.used).pop(); // its action removed the errors of those before
    for (const reply of replies) {
      const { meta, message } = reply;
      if (!message || !meta || meta.success || (reply.used && reply !== newest)) continue;
      const parts = errorParts(message.update.tree, this.getTreeState(), Object.values(meta.errors ?? {}));
      if (parts && !this.updateDOM(element, parts).ok) {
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
        return;
      case "complete":
        if (message.reply.success) {
          this.logger.info(`Upload complete: ${message.reply.upload_name}`);
        } else {
          this.logger.error(`Upload failed: ${message.reply.upload_name}`, message.reply.error);
        }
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

    this.pageTags ??= new PageTags(this.wrapperElement);
    this.pageToken.connectTo(this.wrapperElement.getAttribute(PAGE_ATTRIBUTE));
    this.webSocketManager.disconnect();

    // Arm everything that sends before the handshake, not after it: on a
    // remote site the SSR'd markup is clickable well before the socket opens.
    // That is the lvt-on:* delegators and the registry; attaching to the
    // registry runs the connect pass, which arms declarative handlers and
    // low-level ones with runOnConnect (file inputs), and lets a
    // handler registered later catch up against the live DOM. Their sends
    // queue in pendingSends until the transport is chosen, rather than taking
    // send()'s CONNECTING→HTTP fallback, whose POST would race the WS mount.
    // Form submits stay native until a first transport is chosen
    // (hasTransport). All of this is idempotent, so a later connect() re-runs
    // it safely. The delegators send nothing while being set up, so they run
    // before the queue opens and one that throws cannot leave it open;
    // attaching can send (runOnConnect), so it runs after.
    this.eventDelegator.setupEventDelegation();
    this.eventDelegator.setupWindowEventDelegation();
    this.pendingSends ??= [];
    const generation = ++this.connectGeneration;
    this.forgetChanges();
    this.changes = new Changes(this.wrapperElement);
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
      setupHashLink();

      // Initialize focus tracking
      this.focusManager.attach(this.wrapperElement);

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
    teardownHashLink();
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
    this.focusManager.reset();
    this.formLifecycleManager.reset();
    this.repair.reset();
    this.actions.reset();
    this.uploadEnds.forEach((end) => end());
    this.resetSessionState();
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
    this.rangeDomApplier.endUpdate();
    this.domBehindState = false;
    this.forgetChanges();
    this.observerManager.teardown();
    this.changeAutoWirer.teardown();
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
      if (event.persisted) {
        this.scheduleVisibilityReconnect();
      }
    };

    // The network came back: retry a lost socket now rather than waiting out
    // the backoff. For an app that opted out of the heartbeat, this and a
    // return to visible are the only retries.
    this.onlineHandler = () => {
      if (this.wsLost) this.scheduleVisibilityReconnect();
    };

    this.beforeUnloadHandler = () => {
      this.leftAt = Date.now();
    };

    window.addEventListener("beforeunload", this.beforeUnloadHandler);
    document.addEventListener("visibilitychange", this.visibilityHandler);
    window.addEventListener("pageshow", this.pageshowHandler);
    window.addEventListener("online", this.onlineHandler);
  }

  private teardownVisibilityReconnect(): void {
    if (this.visibilityReconnectTimer !== null) {
      clearTimeout(this.visibilityReconnectTimer);
      this.visibilityReconnectTimer = null;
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
    if (this.beforeUnloadHandler) {
      window.removeEventListener("beforeunload", this.beforeUnloadHandler);
      this.beforeUnloadHandler = null;
    }
    if (this.onlineHandler) {
      window.removeEventListener("online", this.onlineHandler);
      this.onlineHandler = null;
    }
    this.visibilityHandlerAttached = false;
  }

  /**
   * A different tab ended the session, so this page can show data of a user who signed out.
   * It waits one second, because that tab must first get the answer with the new cookie.
   */
  private sessionEnded(): void {
    const { page } = this;
    setTimeout(() => {
      if (page !== this.page) return; // a link brought a different page, or the app disconnected
      if (this.canLoadAgain) this.loadAgain();
      else if (this.webSocketManager.getReadyState() !== 1) void this.performVisibilityReconnect();
    }, LiveTemplateClient.SESSION_ENDED_MS);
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
    return this.ownsPage && Date.now() - this.leftAt >= LiveTemplateClient.LEAVE_MS;
  }

  /** Core gave the page before its slow data, and marks its name. */
  private get isLoadingPage(): boolean {
    return !!this.wrapperElement?.getAttribute(PAGE_ATTRIBUTE)?.endsWith(WAITING_MARK);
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
      // a long background is cheap (morphdom diffs produce no DOM changes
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
    if (this.reconnecting) return;
    this.reconnecting = true;
    const queue: typeof this.pendingSends = []; // of clicks while there is no transport

    try {
      this.logger.info("Reconnecting after visibility change");

      this.webSocketManager.disconnect();
      this.ws = null;
      this.formLifecycleManager.connectionLost();
      this.repair.reconnect();
      this.resetSessionState();
      if (!this.useHTTP) this.pendingSends = queue;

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
          this.act(result.initialState);
        }
      }
      this.setupInfiniteScroll();

      this.wrapperElement?.dispatchEvent(new Event("lvt:reconnected"));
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

    if (!wrapper || wrapper.hasAttribute("data-lvt-loading")) {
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
    this.actions.sent({ ...sent, over, action, data: { ...data } });
  }

  private sendFor(message: any, sent: Sent): void {
    // The parts of an upload are no act of the user.
    if (message.action !== "upload_chunk" && message.action !== "upload_complete") this.repair.userActs();
    message = redactOutgoingMessage(message);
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
        if (isDone && sent.submission) this.formLifecycleManager.handleResponse({ success: true, errors: {}, action }, sent.submission);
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
    this.disconnect();
    this.goToPage(name?.split(".")[0] ?? null);
    const id = this.wrapperElement?.getAttribute("data-lvt-id")?.replace(/[\\"]/g, "\\$&");
    this.connect(`[data-lvt-id="${id}"]`).catch((error) => {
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
    if (this.isHere(location.href) && to.href !== location.href) history.pushState(null, "", to);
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
    const url = this.getLiveUrl();
    const isOpen = !this.useHTTP && this.webSocketManager.getReadyState() === WebSocket.OPEN;
    const response = await fetch(url, {
      method: "POST",
      credentials: "include", // Include cookies for session
      headers: { ...headers, ...this.pageToken.headers(url, isOpen ? n : undefined), Accept: "application/json" },
      body,
      signal,
    });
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
    this.formLifecycleManager.handleResponse(meta, submission);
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
   * Post an upload_complete handshake over HTTP (WebSocket-disabled Direct, #448)
   * and apply the server's tree response. The client re-sends the entry metadata
   * + the ref it uploaded to so the server can reconstruct the completed entry
   * (its per-request registry no longer holds the presigned entry) and run the
   * upload_<field>_complete action.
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
      const href = (l as HTMLLinkElement).href;
      if (href) current.add(href);
    });

    const fetchedLinks = doc.querySelectorAll('link[rel~="stylesheet"][href]');
    const fetched = new Set<string>();
    fetchedLinks.forEach((l) => {
      const raw = l.getAttribute("href");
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
    const oldId = this.wrapperElement.getAttribute("data-lvt-id");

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
      const newId = newWrapper.getAttribute("data-lvt-id");
      // Guard: attribute exists (we queried by [data-lvt-id]) but could be empty
      if (!newId) {
        this.logger.warn("Cross-handler navigation: new wrapper has empty data-lvt-id");
        window.location.reload();
        return;
      }


      // Clean up stale event listeners keyed to the old wrapper ID.
      // Each component knows its own listener keys, so we delegate.
      this.linkInterceptor.teardownForWrapper(oldId);
      this.eventDelegator.teardownForWrapper(oldId);

      // Supersede any previous in-flight connect() from an earlier navigation
      const myEpoch = ++this.navigationEpoch;

      this.disconnect();
      this.wrapperElement.setAttribute("data-lvt-id", newId);
      this.goToPage(newWrapper.getAttribute(PAGE_ATTRIBUTE));
      this.wrapperElement.replaceChildren(
        ...Array.from(newWrapper.childNodes).map((n) => n.cloneNode(true))
      );

      // Set up event delegation and link interception immediately so the
      // new content has working listeners BEFORE the async connect() runs.
      // connect() will re-run these internally, which is safe: both setup
      // methods are idempotent — they remove any existing listener with
      // the same key before adding the new one. Calling them twice in
      // quick succession results in a single active listener per event
      // type per wrapper ID.
      this.eventDelegator.setupEventDelegation();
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
    this.eventDelegator.teardownForWrapper(oldId);
    this.disconnect();
    this.goToPage(null);
    const body = doc.querySelector("body");
    if (body) {
      this.wrapperElement.replaceChildren(
        ...Array.from(body.childNodes).map((n) => n.cloneNode(true))
      );
    }
    this.eventDelegator.setupEventDelegation();
    this.linkInterceptor.setup(this.wrapperElement);
  }

  /** The wrapper now has a different page. An older core gives it no name. */
  private goToPage(name: string | null): void {
    if (name === null) this.wrapperElement?.removeAttribute(PAGE_ATTRIBUTE);
    else this.wrapperElement?.setAttribute(PAGE_ATTRIBUTE, name);
    this.pageToken.newPage(name);
  }

  /**
   * Guess the type of the value of a button or of a data-* attribute: number, boolean or string
   * @param value - String value to parse
   * @returns Parsed value with correct type
   */
  private parseValue(value: string): any {
    // Trim once for consistent handling
    const trimmed = value.trim();

    // Try to parse as number
    const num = parseFloat(trimmed);
    if (!isNaN(num)) {
      // Check range FIRST - large integers (like UnixNano timestamps) must stay as strings
      // to preserve precision. JavaScript's Number can only safely represent integers
      // up to 2^53-1 (MAX_SAFE_INTEGER = 9,007,199,254,740,991).
      if (Number.isInteger(num) && Math.abs(num) > Number.MAX_SAFE_INTEGER) {
        return trimmed;
      }
      // Only convert to number if string representation matches (no precision loss)
      if (trimmed === num.toString()) {
        return num;
      }
    }

    // Try to parse as boolean
    if (value === "true") return true;
    if (value === "false") return false;

    // Return as string
    return value;
  }

  private dispatchUpdated(meta: ResponseMetadata | undefined, { y, z }: UpdateRules): void {
    this.messageCount++;
    this.wrapperElement?.dispatchEvent(
      new CustomEvent("lvt:updated", {
        detail: {
          messageCount: this.messageCount,
          action: meta?.action,
          success: meta?.success,
          rules: { y, z },
        },
      })
    );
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
    return this.options.updateDocumentTitle !== false;
  }

  private setDocumentTitle(title: string): void {
    if (this.ownsPage) document.title = title;
  }

  /**
   * Update a live DOM element with new tree data
   * @param element - DOM element containing the LiveTemplate content (the wrapper div)
   * @param update - Tree update object from LiveTemplate server
   * @param meta - Optional metadata about the update (action, success, errors)
   * @returns The rules that decided how the page changes, and ok. When ok is false, the
   * page is wrong: ask the server for the full tree, and call this again with it and
   * with the same meta, because no form got the reply yet.
   */
  updateDOM(element: Element, update: TreeNode, meta?: ResponseMetadata): UpdateRules {
    const rules: UpdateRules = { ok: true, y: [], z: [] };
    let changed: boolean;
    try {
      changed = this.changePage(element, update, rules);
    } catch (error) {
      this.logger.error(`An update of the page failed in ${this.stage}:`, error);
      rules.ok = false;
      rules.failed = { stage: this.stage, because: String(error) };
      this.domBehindState = true;
      this.forgetChanges();
      this.focusManager.restoreFocusedElement();
      return rules;
    } finally {
      this.record?.endOfMorph();
    }
    if (changed) this.afterChange(element);
    if (meta) {
      this.formLifecycleManager.handleResponse(meta);
    }
    return rules;
  }

  /** Merge, Render and Patch. Returns false when the page stays as it is. */
  private changePage(element: Element, update: TreeNode, rules: UpdateRules): boolean {
    this.stage = "merge";
    this.rangeDomApplier.endUpdate(); // an earlier update may have stopped early
    if (this.changes?.element !== element) this.forgetChanges();
    const domBehindState = this.domBehindState;

    // Apply update to internal state and get reconstructed HTML.
    // A top-level list that canApplyTargeted accepts comes as targetedOps for the
    // DOM, and its rows are not in the HTML. The page keeps its other rows.
    const { record } = this;
    const result = this.treeRenderer.applyUpdate(update, {
      rules: record?.merge,
      onMerged: (tree) => {
        this.stage = "render";
        record?.merged(tree);
      },
      canApplyTargeted: (rangeStructure, rangePath, alone, listsWith) => {
        // An in-place update touches only the rows it names, so it can't show
        // what an earlier, deferred update changed.
        if (domBehindState) return { ok: false, rule: "y2" };
        return this.rangeDomApplier.canApplyTargeted(
          element,
          rangeStructure,
          rangePath,
          alone,
          listsWith
        );
      },
    });
    rules.y = result.lists;
    const decide = (rule: string) =>
      rules.z.push({ rule, at: "Page", applied: true, because: "" });

    // Helper to recursively check if there are any statics in the tree
    const hasStaticsInTree = (node: any): boolean => {
      if (!node || typeof node !== "object") return false;
      if (node.s && Array.isArray(node.s)) return true;
      return Object.values(node).some((v) => hasStaticsInTree(v));
    };

    // A page that waits for an earlier update is compared in any case.
    if (!result.changed && !hasStaticsInTree(update) && !domBehindState) {
      // The action still completed, so updateDOM uses its reply. Without it, an
      // action that changes nothing leaves its form locked.
      decide("z1");
      return false;
    }

    // Create a temporary wrapper to hold the new content
    // We need to create a DOM element of the same type as 'element' to avoid browser HTML corrections
    // For example, if we put <tr> elements in a <div>, the browser strips them out
    // Its document is not shown. In the shown one, Chrome can need 25 s for 10,000
    // forms that a script has read.
    const tempWrapper = document.implementation
      .createHTMLDocument("")
      .createElement(element.tagName);

    if (this.logger.isDebugEnabled()) {
      this.logger.debug("[updateDOM] element.tagName:", element.tagName);
      this.logger.debug(
        "[updateDOM] result.html (first 500 chars):",
        result.html.substring(0, 500)
      );
      this.logger.debug(
        "[updateDOM] Has <table> tag:",
        result.html.includes("<table>")
      );
      this.logger.debug(
        "[updateDOM] Has <tbody> tag:",
        result.html.includes("<tbody>")
      );
      this.logger.debug(
        "[updateDOM] Has <tr> tag:",
        result.html.includes("<tr")
      );
    }

    // Use DOMParser when the HTML contains <script> tags. Browsers'
    // innerHTML parser handles scripts specially and can create phantom
    // duplicate DOM nodes after the closing tag. DOMParser doesn't have
    // this quirk because it returns a standalone document.
    //
    // Regex /<script[\s>]/i is more precise than a bare "<script" string
    // match: it avoids false positives from words ending in "script" that
    // aren't a tag (e.g. "noscript"), while still matching <script>,
    // <script type="..."> and <SCRIPT> case-insensitively.
    // Note: it can still match <script inside attribute values or HTML
    // comments — a false positive is harmless (DOMParser is always safe;
    // we just pay a small allocation cost for the parse).
    //
    // Wrap with the same tagName as the target element (not a hard-coded
    // <div>) so that DOMParser applies the correct HTML parsing rules.
    // Wrapping <tr>/<td>/<option> content in a <div> can trigger
    // browser re-parenting; using the real container tag avoids that.
    if (/<script[\s>]/i.test(result.html)) {
      // Guard: <body> and <html> cannot be used as wrapper tags for
      // parseFromString — doc.body.firstElementChild would return the
      // first child of body, not the body itself, discarding the wrap.
      // Fall back to <div> for these edge cases; updateDOM is called on
      // the lvt wrapper div in practice, so this branch is defensive.
      const rawTag = element.tagName.toLowerCase();
      const wrapTag = (rawTag === "body" || rawTag === "html") ? "div" : rawTag;
      const parser = new DOMParser();
      const doc = parser.parseFromString(
        `<${wrapTag}>${result.html}</${wrapTag}>`,
        "text/html"
      );
      const root = doc.body.firstElementChild;
      if (root) {
        // Array.from snapshots the live NodeList before replaceChildren
        // starts moving nodes, keeping iteration stable.
        //
        // Note: DOMParser still re-parents bare table-cell content (tr/td
        // without surrounding table+tbody) even when wrapTag matches.
        // Slots rendered into table-cell elements with <script> tags are
        // an edge case; a follow-up can add a full-table wrapper for those.
        tempWrapper.replaceChildren(...Array.from(root.childNodes));
      } else {
        // root is null when the HTML parser produced no element child for
        // our wrapper tag (e.g. the wrapper was itself re-parented or the
        // fragment is text-only). Fall back to doc.body children — the
        // content is still present there, already parsed by DOMParser
        // without the script-duplication quirk that innerHTML triggers.
        this.logger.warn("[updateDOM] DOMParser: no wrapper root element; using doc.body children");
        tempWrapper.replaceChildren(...Array.from(doc.body.childNodes));
      }
    } else {
      fill(tempWrapper, result.html);
    }

    if (this.logger.isDebugEnabled()) {
      this.logger.debug(
        "[updateDOM] tempWrapper.innerHTML (first 500 chars):",
        tempWrapper.innerHTML.substring(0, 500)
      );
      this.logger.debug(
        "[updateDOM] tempWrapper has <table>:",
        tempWrapper.innerHTML.includes("<table>")
      );
      this.logger.debug(
        "[updateDOM] tempWrapper has <tbody>:",
        tempWrapper.innerHTML.includes("<tbody>")
      );
      this.logger.debug(
        "[updateDOM] tempWrapper has <tr>:",
        tempWrapper.innerHTML.includes("<tr")
      );
    }

    // Defer the entire morphdom pass while a native datalist dropdown
    // may be showing. Datalist popups are browser-managed overlays with
    // no DOM representation — ANY mutation on the page (not just to the
    // datalist itself) triggers a reflow that dismisses the popup.
    // Since there is no API to query whether the popup is open, we use
    // document.activeElement being a datalist-connected <input> as the
    // signal. The deferred state is naturally applied on the next server
    // push after the user leaves the input (typically within one scan
    // interval).
    const activeEl = document.activeElement;
    if (
      activeEl instanceof HTMLInputElement &&
      activeEl.list instanceof HTMLDataListElement
    ) {
      this.logger.debug("[updateDOM] deferred: datalist input focused");
      this.treeRenderer.keep(result.tree);
      this.domBehindState = true;
      this.focusManager.restoreFocusedElement();
      decide("z2");
      return false;
    }

    this.stage = "patch";
    this.changes?.patch();
    this.nodeKeys.update(result.rowIds); // not for an update that waits

    // Build morphdom options once so the applier's `u` op (which morphdoms
    // a single row) uses the same callback set — focus skip, lvt-ignore,
    // checkbox preservation all stay consistent.
    //
    // A named form control pairs by its name (utils/control-key.ts) when that
    // key occurs once in both trees. Unkeyed siblings pair by position, so an
    // element the server inserts mid-form would otherwise pair each later
    // field with the wrong one and drop what the user typed. A key that
    // occurs twice falls back to position, as before.
    // The targeted row morphs below use these counts; keys are scoped by
    // the row's key, so a row's controls rarely share one. The main
    // morph counts again after them.
    let controlCounts = countControlKeys(this.nodeKeys, element, tempWrapper);
    const emptyMovedFiles = rememberRows(element, this.nodeKeys, this.keepsFiles, (input) => this.uploadHandler.inputEmptied(input));
    const guardAnswers = new Map<Node, boolean>();
    const morphdomOptions: any = {
      childrenOnly: true, // Only update children, preserve the wrapper element itself
      nodeKeys: this.nodeKeys, // for morphByKey and planFrames
      getNodeKey: (node: any) => {
        if (node.nodeType === 1) {
          const key = this.nodeKeys.of(node);
          if (key) return key;
          const control = controlKey(node, this.nodeKeys);
          if (control && (controlCounts.get(control) ?? 0) <= 1) return control;
        }
      },
      onBeforeElUpdated: (fromEl: any, toEl: any) => {
        // lvt-guard: ask the page before replacing this element. A handler that holds
        // state the server has not seen yet (text typed into the element, say) cancels
        // the `lvt:before-update` event, and the element and its subtree stay as they
        // are for this render. The event bubbles, so one listener on a container can
        // guard every row inside it; `detail.to` is the element the server sent. Only
        // guarded elements dispatch, so an unguarded page pays one attribute check.
        // A keyed row updated by RangeDomApplier morphs through these same callbacks.
        // Three rules for a listener. The event bubbles, so a listener on a
        // container sees every guarded element inside it: check e.target before
        // cancelling, or one row's reason keeps another row. It must not change the DOM here: this runs
        // inside the morph's walk, and removing or moving an element breaks it.
        // And a cancelled update is the page's to reconcile: the client's own
        // state has moved on to what the server sent, so the element changes
        // again only when the server sends it again.
        if (
          fromEl.nodeType === Node.ELEMENT_NODE &&
          toEl.nodeType === Node.ELEMENT_NODE &&
          (fromEl as Element).hasAttribute("lvt-guard")
        ) {
          // One question for one update, also when the page is compared again.
          const allowed =
            guardAnswers.get(fromEl) ??
            (fromEl as Element).dispatchEvent(
              new CustomEvent("lvt:before-update", {
                bubbles: true,
                cancelable: true,
                detail: { to: toEl },
              })
            );
          guardAnswers.set(fromEl, allowed);
          if (!allowed) return keepElement(fromEl, "guard");
        }

        // Carry client-created DOM state across the morph. The server never emits any of it, so
        // toEl lacks it and morphdom's attribute diff would strip it on every render. Both helpers
        // write onto toEl — the hook runs before morphAttrs, which stamps toEl onto the live
        // element — and both are registered in dom/client-owned-state.ts:
        //   - one-shot latch guards (lvt-fx:scroll, lvt-autofocus), gated on their directive so
        //     they re-arm if the server drops it;
        //   - the lvt-el: class/attr overlay (toggleClass, setAttr, ...), which is persistent
        //     state and deliberately NOT directive-gated.
        if (
          fromEl.nodeType === Node.ELEMENT_NODE &&
          toEl.nodeType === Node.ELEMENT_NODE
        ) {
          const f = fromEl as Element;
          const t = toEl as Element;
          preserveOneShotGuards(f, t);
          reapplyClientOwnedState(f, t);
        }

        // An element that gets a new lvt-* attribute can need a handler. One
        // whose empty attribute gets a value too, because the registry skips an
        // empty one.
        if (
          toEl.nodeType === Node.ELEMENT_NODE &&
          fromEl.nodeType === Node.ELEMENT_NODE
        ) {
          const toAttrs = (toEl as Element).attributes;
          const fromElement = fromEl as Element;
          for (let i = 0; i < toAttrs.length; i++) {
            const n = toAttrs[i].name;
            if (
              n.length > 4 &&
              n.charCodeAt(0) === 0x6c /* l */ &&
              n.charCodeAt(1) === 0x76 /* v */ &&
              n.charCodeAt(2) === 0x74 /* t */ &&
              n.charCodeAt(3) === 0x2d /* - */ &&
              !fromElement.getAttribute(n) &&
              (toAttrs[i].value !== "" || !fromElement.hasAttribute(n))
            ) {
              this.changes?.touched.add(fromElement);
              break;
            }
          }
        }

        // lvt-ignore: morphdom skips this element and its entire subtree.
        // Equivalent to Phoenix LiveView's phx-update="ignore".
        // Checked on fromEl (live DOM) so both server templates and
        // client JS can add/remove it.
        if (
          fromEl.nodeType === Node.ELEMENT_NODE &&
          (fromEl as Element).hasAttribute("lvt-ignore")
        ) {
          return false;
        }

        // lvt-ignore-attrs: skip attribute diffing but still diff children.
        // Copies fromEl's missing attributes onto toEl so morphdom keeps
        // them. Server-set attributes still win (toEl value used when
        // both sides have the same attr). Checked on fromEl for
        // consistency with lvt-ignore.
        if (
          fromEl.nodeType === Node.ELEMENT_NODE &&
          (fromEl as Element).hasAttribute("lvt-ignore-attrs") &&
          toEl.nodeType === Node.ELEMENT_NODE
        ) {
          const fromAttrs = (fromEl as Element).attributes;
          const toElement = toEl as Element;
          for (let i = 0; i < fromAttrs.length; i++) {
            const attr = fromAttrs[i];
            if (!toElement.hasAttributeNS(attr.namespaceURI, attr.localName)) {
              toElement.setAttributeNode(attr.cloneNode() as Attr);
            }
          }
        }

        // Preserve <datalist> elements while their connected input is
        // focused. Native datalist dropdowns are dismissed if the element
        // is touched — unlike checkbox state, dropdown-open state has no
        // DOM representation and cannot be copied to the new element.
        if (fromEl instanceof HTMLDataListElement) {
          const active = document.activeElement;
          if (
            active instanceof HTMLInputElement &&
            active.list === fromEl
          ) {
            return keepElement(fromEl, "datalist");
          }
        }

        // Copy `open` onto toEl so morphdom's attr sync won't strip it (preserves top-layer state).
        if (
          fromEl instanceof HTMLDialogElement &&
          fromEl.hasAttribute('open')
        ) {
          (toEl as Element).setAttribute('open', '');
        }

        // <details lvt-ignore-attrs>: the user's live open/closed state is
        // authoritative in BOTH directions. Plain lvt-ignore-attrs only revives
        // attributes the server OMITS, so a server-emitted `open` (e.g. a default-
        // expanded folder) would re-open after the user collapsed it. Syncing
        // toEl's `open` to fromEl's live state before morphdom's attr diff keeps
        // the disclosure where the user left it: the server sets the initial
        // default on insert (no fromEl yet), the user owns it thereafter. Bare <details>
        // (no opt-in) keep the default server-wins behaviour.
        //
        // Ordering: we don't rely on lvt-ignore-attrs to suppress the `open`
        // diff — we set toEl's `open` to the live value HERE, so morphdom's
        // subsequent attribute sync copies that same value back onto fromEl (a
        // no-op for `open`). lvt-ignore-attrs is only the opt-in marker.
        if (
          fromEl instanceof HTMLDetailsElement &&
          toEl instanceof HTMLDetailsElement &&
          fromEl.hasAttribute('lvt-ignore-attrs')
        ) {
          if (fromEl.open) {
            toEl.setAttribute('open', '');
          } else {
            toEl.removeAttribute('open');
          }
        }

        // Skip open popovers entirely (top-layer state has no DOM representation).
        if (
          fromEl instanceof HTMLElement &&
          fromEl.hasAttribute("popover") &&
          safeMatchesPopoverOpen(fromEl)
        ) {
          return keepElement(fromEl, "popover");
        }

        // Preserve checkbox/radio checked state across morphdom updates.
        // User selection wins by default — these controls lose focus on
        // click so the focusManager never protects them, and their checked
        // state is user input that must survive scan-loop refreshes.
        //
        // Exception: a control with an lvt-on:click handler routes its own
        // toggle to the server, which echoes back the authoritative state.
        // There is no pending local-only selection to protect, so the server's
        // rendered checked attribute must win — otherwise a server-driven
        // toggle never reflects in the DOM.
        //
        // A control also takes the server's state when the server renders a
        // DIFFERENT checked value than it did last time: the server changed it
        // on its own (another tab saved, a keyboard shortcut), and the DOM has
        // to show that. A control the user has picked since the last render
        // keeps the pick, because the server does not know it yet. The
        // exception is a control whose change is routed by lvt-on:change (on
        // it, or on an ancestor such as its form): the server knows the pick.
        //
        // Known limitation: forcing one radio can uncheck a sibling that was
        // already processed earlier in the same morphdom pass, since browser
        // mutual exclusion fires synchronously mid-loop. To safely reset a
        // radio group, make the server send the authoritative state on ALL
        // radios in the group, not just one.
        if (
          fromEl instanceof HTMLInputElement &&
          toEl instanceof HTMLInputElement &&
          (fromEl.type === "checkbox" || fromEl.type === "radio")
        ) {
          const rendered = toEl.hasAttribute("checked");
          const serverChanged =
            rendered !== renderedChecked(fromEl) &&
            (fromEl.closest("[lvt-on\\:change]") !== null ||
              !userPicked(fromEl));
          lastRenderedChecked.set(fromEl, rendered);
          const serverAuthoritative =
            toEl.hasAttribute("lvt-on:click") || serverChanged;
          if (serverAuthoritative) {
            fromEl.checked = toEl.checked;
            if (fromEl.type === "checkbox") {
              fromEl.indeterminate = toEl.indeterminate;
            }
          } else {
            const picked = fromEl.checked;
            toEl.checked = picked;
            // The checked attribute stays the server's: it is the default
            // that form.reset() goes back to. This write is deliberate: it
            // marks the live control dirty, so when morphdom writes that
            // attribute it no longer changes what the user picked, and a
            // radio does not uncheck the sibling the user chose.
            fromEl.checked = picked;
            if (fromEl.type === "checkbox") {
              toEl.indeterminate = fromEl.indeterminate;
            }
          }
        }

        // Skip update entirely for focused form elements to preserve user
        // input. This also skips attribute updates (class, disabled, aria-*).
        if (this.focusManager.shouldSkipUpdate(fromEl)) {
          return keepElement(fromEl, "focus");
        }
        visitElement(fromEl);

        // A field the server re-renders with the same value keeps what the
        // user typed, even when its other attributes change (aria-invalid or
        // an error class on a failed submit). morphdom copies toEl's value
        // onto the live field, so give toEl the user's value. A changed value
        // attribute still takes the server's. For a
        // textarea, see onBeforeElChildrenUpdated.
        if (
          fromEl instanceof HTMLInputElement &&
          toEl instanceof HTMLInputElement &&
          !UNTYPED_INPUTS.has(fromEl.type) &&
          !UNTYPED_INPUTS.has(toEl.type) &&
          fromEl.getAttribute("value") === toEl.getAttribute("value")
        ) {
          toEl.value = fromEl.value;
        }

        // morphdom copies the value of toEl, and "" empties a file input.
        if (this.keepsFiles && fromEl.type === "file" && toEl.type === "file") {
          Object.defineProperty(toEl, "value", { value: fromEl.value });
        }

        if (fromEl.isEqualNode(toEl)) return false;
        if (toEl.hasAttribute("name")) this.changes?.named.add(fromEl);
        // The client watches the fields in this form from now on.
        if (fromEl.localName === "form" && matches(fromEl, OWN_FORM) && !matches(toEl, OWN_FORM)) {
          this.changes?.add(fromEl);
        }
        return true;
      },
      // The text of a textarea is the server's, and its value is the user's. A
      // changed text replaces the value too. morphdom
      // mixes the two: it writes the value into the text, or drops a text that
      // was empty before. The next update then takes the text for changed, and
      // replaces what the user typed.
      onBeforeElChildrenUpdated: (fromEl: any, toEl: any) => {
        if (fromEl instanceof HTMLSelectElement && !fromEl.multiple) {
          // morphdom has no choice for a select without a mark, and it marks the
          // option that a browser shows by default.
          unpickDefault(toEl);
          keepChoice(
            fromEl,
            () => morphByKey(fromEl, toEl, { ...morphdomOptions, childrenOnly: true })
          );
          return false;
        }
        if (!(fromEl instanceof HTMLTextAreaElement)) return true;
        const text = toEl.textContent ?? "";
        const changed = fromEl.defaultValue !== text;
        // The value first: this puts the caret at the end, and a new default
        // text leaves it at the start.
        if (changed && fromEl.value !== text) {
          fromEl.value = text;
        }
        if (changed) fromEl.defaultValue = text;
        return false;
      },
      onNodeAdded: (node: any) => {
        // Sync textarea value for newly inserted textarea elements
        if (node instanceof HTMLTextAreaElement) {
          node.value = node.textContent ?? "";
        }
        if (node.nodeType === Node.ELEMENT_NODE) {
          this.changes?.add(node);
        }
      },
    };

    // Update the targeted ranges' rows in the live DOM BEFORE the main morph,
    // then plan that morph around them.
    //
    // If an op fails or there is no plan, the live DOM no longer matches what
    // tempWrapper leaves out. The new tree is authoritative, so we render all of
    // it and let morphdom sync from there.
    //
    // Before any morph, the targeted row morphs included, so a field they
    // move keeps its caret.
    this.focusManager.rememberFocus();
    let morphAroundRows: (() => void) | undefined;
    if (result.targetedOps.length === 0) {
      decide("z3");
    } else {
      const applier = this.rangeDomApplier;
      const placeholders = new Map<string, Element>();
      tempWrapper
        .querySelectorAll(`[${RANGE_PLACEHOLDER_ATTR}]`)
        .forEach((el) =>
          placeholders.set(el.getAttribute(RANGE_PLACEHOLDER_ATTR)!, el)
        );
      const ops = result.targetedOps;
      const placed = ops.every(({ rangePath }) => placeholders.has(rangePath));
      const applied =
        placed &&
        ops.every((op) =>
          applier.apply(op, placeholders.get(op.rangePath), morphdomOptions)
        );
      if (applied) {
        // The ops changed the live DOM and tempWrapper, so count again.
        controlCounts = countControlKeys(this.nodeKeys, element, tempWrapper);
        morphAroundRows = applier.planMorph(
          element,
          tempWrapper,
          placeholders,
          morphdomOptions
        );
      }
      decide(!placed ? "z4" : !applied ? "z5" : !morphAroundRows ? "z6" : "z7");
      if (!morphAroundRows) {
        if (!applied) {
          this.forgetChanges(); // an operation can stop before it notes its row
          this.logger.warn(
            "[updateDOM] one or more targeted DOM ops failed; rebuilding tempWrapper from the new tree for a full morphdom sync"
          );
        }
        applier.endUpdate();
        fill(tempWrapper, this.treeRenderer.render(result.tree));
        controlCounts = countControlKeys(this.nodeKeys, element, tempWrapper);
      }
    }

    // Debug only. Reads the live DOM as morphdom is about to index it.
    if (this.logger.isDebugEnabled()) {
      warnDuplicateKeys(element, this.logger, this.nodeKeys);
    }

    try {
      const morphAll = () => {
        // Use morphdom to efficiently update the element
        morphByKey(element, tempWrapper, morphdomOptions);
      };
      // morphdom can lose its place when a keyed element moves into a
      // neighbour, and then it throws, or morphByKey does. The element is in its
      // new place by now, so another pass gets further. Two passes are enough
      // for all but a page with several such moves.
      let morph = morphAroundRows ?? morphAll;
      for (let pass = 1; ; pass++) {
        try {
          morph();
          break;
        } catch (err) {
          if (err !== LOST_PLACE) {
            if (pass === MAX_MORPH_PASSES) throw err;
            this.logger.warn("[updateDOM] morph failed; comparing the page again", err);
          } else if (pass === MAX_MORPH_PASSES) {
            this.logger.warn("[updateDOM] elements still move; the page can keep old ones");
            break;
          }
        }
        if (pass === 1) {
          this.forgetChanges(); // the pass can stop before it notes an element
          Object.assign(rules.z[0], { applied: false, because: "an element lost its place" });
          decide("z8");
        }
        fill(tempWrapper, this.treeRenderer.render(result.tree));
        controlCounts = countControlKeys(this.nodeKeys, element, tempWrapper);
        morph = morphAll;
      }
      this.rangeDomApplier.pruneEmptied();
      this.treeRenderer.keep(result.tree);
      this.domBehindState = false;
    } finally {
      // Also when morphdom threw: the next update must not see these pairs.
      this.rangeDomApplier.endUpdate();
      emptyMovedFiles();
    }
    return true;
  }

  /** What the page needs after its elements changed. */
  private afterChange(element: Element): void {
    // Preview-mode hydration: fill [data-lvt-redact] elements from localStorage
    // (.value for inputs, textContent for spans). Runs on the LIVE element AFTER
    // morphdom (not the detached tempWrapper before it): a redacted element is
    // static, so it's never re-walked in an update patch — the committed DOM is
    // the only place to catch it. Runs before focus restoration so a restored
    // input's value is present when its focus/selection is reapplied. No-op when
    // nothing is tagged/stored.
    hydrateRedactedTokens(element);

    // Preview-mode uploads: re-attach local object URLs to any
    // [data-lvt-upload-preview] placeholder the server just re-rendered, so the
    // on-device preview survives server updates (same rationale as redact).
    this.uploadHandler.hydratePreviews(element);

    // Restore focus to previously focused element
    this.focusManager.restoreFocusedElement();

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
    const { changes } = this;
    // Both note what a handler adds: this look for the handlers after it, and the
    // next look for all.
    changes?.watch();
    this.changes = new Changes(element);
    const domChanged = changes?.any ?? true;
    const roots = {
      scanRoot: element,
      wrapperRoot: this.wrapperElement || element,
      changes,
    };
    runRegisteredHandlers(roots, this.boundSend, domChanged);

    if (domChanged) {
      // Event delegation stays OUTSIDE the registry by design: action routing
      // (lvt-on:, lvt-mod:, lvt-key) must remain single-implementation, and a
      // second delegator would fork the protocol. Handlers extend the event
      // SET via `delegatedEvents`, never the routing.
      this.eventDelegator.setupDOMEventTriggerDelegation(changes);
    }

    // Instance-bound built-ins: handlers that need a per-client object rather
    // than module state, so they cannot be registered at module load. They run
    // after the module registry, holding the position their hardcoded calls had.
    runHandlers(this.instanceHandlers, roots, this.boundSend, domChanged);

    // changeAutoWirer always runs: its eviction loop must process
    // wirings on removed elements too, regardless of additions.
    this.changeAutoWirer.wireElements(changes);
    changes?.stop();
  }

  /** The next look for lvt-* attributes reads the full page. */
  private forgetChanges(): void {
    this.changes?.stop();
    this.changes = undefined;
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

// Auto-initialize when script loads (for browser use)
if (typeof window !== "undefined") {
  LiveTemplateClient.autoInit();
}
