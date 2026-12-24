/**
 * LiveTemplate TypeScript Client
 *
 * Reconstructs HTML from tree-based updates using cached static structure,
 * following the Phoenix LiveView optimization approach.
 */

import morphdom from "morphdom";
import { warnDuplicateKeys } from "./dom/duplicate-keys";
import { keepChoice, unpickDefault } from "./utils/select-choice";
import { nodeKey } from "./utils/node-key";
import { controlKey, countControlKeys } from "./utils/control-key";
import { LOST_PLACE, morphByKey } from "./utils/repeated-keys";
import { expandStaticsTable } from "./state/statics-table";
import { FocusManager } from "./dom/focus-manager";
import {
  setupToastClickOutside,
  teardownFxLifecycleListeners,
  setupFxLifecycleListeners,
} from "./dom/directives";
import { EventDelegator } from "./dom/event-delegation";
import { LinkInterceptor } from "./dom/link-interceptor";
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
import { TreeRenderer, indexOfItemKey } from "./state/tree-renderer";
import {
  RangeDomApplier,
  RANGE_PLACEHOLDER_ATTR,
} from "./state/range-dom-applier";
import { FormLifecycleManager } from "./state/form-lifecycle-manager";
import { ChangeAutoWirer } from "./state/change-auto-wirer";
import { keepElement, UpdateRecord, visitElement } from "./state/update-record";
import { WebSocketManager } from "./transport/websocket";
import { UploadHandler } from "./upload/upload-handler";
import type {
  UploadCompleteHTTPMessage,
  UploadProgressMessage,
  UploadStartMessage,
  UploadStartResponse,
} from "./upload/types";
import type {
  LiveTemplateClientOptions,
  ResponseMetadata,
  TreeNode,
  UpdateResponse,
  UpdateRules,
  UpdateResult,
} from "./types";
import { createLogger, Logger } from "./utils/logger";
export { loadAndApplyUpdate, compareHTML } from "./utils/testing";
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

export class LiveTemplateClient {
  private readonly treeRenderer: TreeRenderer;
  private readonly rangeDomApplier: RangeDomApplier;
  /** A deferred update changed the tree state and not the DOM. */
  private domBehindState = false;
  private nodesAddedThisRender: number = 0;
  private directiveTouchedThisRender: boolean = false;
  private readonly focusManager: FocusManager;
  private readonly logger: Logger;
  private lvtId: string | null = null;

  // Transport properties
  private webSocketManager: WebSocketManager;
  public ws: WebSocket | null = null;
  private wrapperElement: Element | null = null;
  private options: LiveTemplateClientOptions;
  private useHTTP: boolean = false; // True when WebSocket is unavailable
  // Messages sent while connect() is still choosing a transport. Handlers arm
  // on the SSR'd markup before the handshake, so a click can land before there
  // is anywhere to send it; null outside that window.
  // The form submission whose HTTP answer is applied now.
  private answered: number | undefined;
  private pendingSends: { message: unknown; submission?: number; send: unknown }[] | null = null;
  // Bumped by each connect() and by disconnect(). A connect() whose generation
  // is stale when its handshake returns was superseded or torn down, so it
  // stops there: it must neither end a later connect's queue window nor set up
  // listeners on a disconnected client.
  private connectGeneration: number = 0;
  // Set once a connect() has chosen a transport; cleared by disconnect(). While
  // false the delegator leaves form submits to the browser (see
  // EventDelegationContext.hasTransport).
  private transportChosen: boolean = false;
  private sessionCookie: string | null = null; // For HTTP mode session tracking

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
   * The form that waits for the reply to a message. A page can replace `send`
   * and pass on only the message, so the number is not a parameter of it.
   */
  private readonly submissions = new WeakMap<object, number>();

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
      renderItem: (item, idx, statics, sp) =>
        this.treeRenderer.renderRangeItem(item, idx, statics, sp),
      renderSlot: (item, slot) => this.treeRenderer.renderSlot(item, slot),
      executeLifecycleHook: (el, hook) => this.executeLifecycleHook(el, hook),
      itemLookup: (rangePath, key) => {
        // O(N) linear scan over range.d. For one `u` op per render this is
        // ~50µs at N=10k — acceptable. For a render with many u ops on
        // the same range, this becomes O(N×K); building a Map<key, item>
        // once at apply() start would amortize, but the gain is small
        // (whole `u` op cost is dominated by morphdom on the row anyway).
        // Revisit if profiling shows this on the hot path.
        const range = this.treeRenderer.getTreeState()[rangePath];
        if (!range || !Array.isArray(range.d)) return null;
        return range.d[indexOfItemKey(range.d, key, range.m?.idKey)] ?? null;
      },
      onNodeAdded: () => {
        this.nodesAddedThisRender++;
      },
    });
    this.focusManager = new FocusManager(this.logger.child("FocusManager"));

    this.formLifecycleManager = new FormLifecycleManager();
    this.loadingIndicator = new LoadingIndicator();
    this.formDisabler = new FormDisabler();

    // Initialize upload handler
    this.uploadHandler = new UploadHandler(
      (message) => this.send(message),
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
          if (submission !== undefined) this.submissions.set(message, submission);
          this.send(message);
        },
        sendHTTPMultipart: (
          form: HTMLFormElement,
          action: string,
          formData: FormData,
          submission?: number
        ) => this.sendHTTPMultipart(form, action, formData, submission),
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
        triggerPendingUploads: (uploadName: string) =>
          this.uploadHandler.triggerPendingUploads(uploadName),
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
      },
      this.logger.child("LinkInterceptor")
    );

    this.observerManager = new ObserverManager(
      {
        getWrapperElement: () => this.wrapperElement,
        send: (message: any) => this.send(message),
      },
      this.logger.child("ObserverManager")
    );

    this.changeAutoWirer = new ChangeAutoWirer(
      {
        getWrapperElement: () => this.wrapperElement,
        send: (message) => this.send(message),
      },
      this.logger.child("ChangeAutoWirer")
    );

    this.webSocketManager = new WebSocketManager({
      options: this.options,
      logger: this.logger.child("Transport"),
      onConnected: () => {
        this.ws = this.webSocketManager.getSocket();
        this.logger.info("WebSocket connected");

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
        this.ws = null;
        this.logger.info("WebSocket disconnected");
        this.options.onDisconnect?.();
        this.wrapperElement?.dispatchEvent(new Event("lvt:disconnected"));
      },
      onMessage: (response, event) => {
        this.handleWebSocketPayload(response, event);
      },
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

  /**
   * Handle server-sent updates delivered via WebSocket or HTTP fallback.
   */
  private handleWebSocketPayload(
    response: UpdateResponse,
    event?: MessageEvent<string>
  ): void {
    // Liveness pong ({pong:true}) — the reply to our heartbeat ping. It carries
    // no `tree`, so recognise and consume it BEFORE the error/diff paths: clear
    // the pending pong-deadline and return. Cheapest possible discriminator.
    if ((response as unknown as { pong?: boolean }).pong) {
      this.onPong();
      return;
    }
    // Error envelope (proposal §3 / V14): a distinct wire message
    // { type:"error", code, topic? } — NOT an UpdateResponse (it carries no
    // `tree`). Surface as an `lvt:error` CustomEvent on the wrapper and
    // short-circuit BEFORE the diff path, so analyzeStatics()/updateDOM()
    // never see a treeless payload. The server keeps the socket open after
    // emitting this (livetemplate Phase 4 / V14), so there is no disconnect
    // to handle here.
    //
    // Contract lock — `type === "error"` is the general envelope discriminator:
    // every `{type:"error",...}` payload from the server flows through this
    // single branch and surfaces as `lvt:error`. As of livetemplate Phase 4
    // the only `code` emitted is `topic_forbidden`, but the contract is
    // intentionally open-ended: new server-side error codes (e.g. rate-limit,
    // auth) will reuse this same shape and listener — apps consuming
    // `lvt:error` should switch on `event.detail.code`. Don't narrow this
    // check to a `code === "topic_forbidden"` literal: that would silently
    // drop future codes into `updateDOM` as treeless payloads.
    //
    // NOTE: state/form-lifecycle-manager.ts also dispatches an `lvt:error`
    // event — but on the <form> element with a ResponseMetadata detail. These
    // are two distinct, non-bubbling events disambiguated by target (wrapper
    // vs form) and detail shape; they do not collide. See proposal §6 docs.
    const errorEnvelope = response as unknown as {
      type?: string;
      code?: string;
      topic?: string;
    };
    if (errorEnvelope.type === "error") {
      // Always short-circuit a `type:"error"` payload before the diff path —
      // it has no `tree`, so analyzeStatics(undefined) would error. A
      // well-formed envelope carries a string `code` (V14 contract); a bare
      // `{type:"error"}` without one is malformed and is logged + dropped
      // (rather than dispatched as an `lvt:error` with no detail, which
      // would confuse listeners).
      if (typeof errorEnvelope.code !== "string") {
        this.logger.warn(
          "Malformed error envelope (missing string `code`) — dropping",
          errorEnvelope
        );
        return;
      }
      if (this.wrapperElement) {
        this.wrapperElement.dispatchEvent(
          new CustomEvent("lvt:error", {
            detail: { code: errorEnvelope.code, topic: errorEnvelope.topic },
          })
        );
      } else {
        // Reachable only if handleWebSocketPayload runs before connect()
        // wires up wrapperElement — should never happen on the WS-onMessage
        // path, but warn rather than silently swallow so it's visible in
        // production logs.
        this.logger.warn(
          "lvt:error envelope arrived before wrapperElement was set; dropping",
          { code: errorEnvelope.code, topic: errorEnvelope.topic }
        );
      }
      return;
    }

    // Check if this is an upload-specific message
    const uploadMessage = response as any;
    if (uploadMessage.type === "upload_progress") {
      this.uploadHandler.handleProgressMessage(
        uploadMessage as UploadProgressMessage
      );
      return;
    }

    // Check if this is an upload_start response
    if (uploadMessage.upload_name && uploadMessage.entries) {
      const startResponse = uploadMessage as UploadStartResponse;
      // Handle upload start response with error handling
      try {
        this.handleUploadStartResponse(startResponse);
      } catch (error) {
        this.logger.error("Error handling upload start response:", error);
      }
      return;
    }

    // Check if this is an upload_complete response
    if (uploadMessage.upload_name && uploadMessage.hasOwnProperty('success')) {
      // UploadCompleteResponse - just log it, no tree update needed
      if (uploadMessage.success) {
        this.logger.info(`Upload complete: ${uploadMessage.upload_name}`);
      } else {
        this.logger.error(`Upload failed: ${uploadMessage.upload_name}`, uploadMessage.error);
      }
      return;
    }

    if (!this.isInitialized) {
      this.loadingIndicator.hide();
      this.formDisabler.enable(this.wrapperElement);
      if (
        this.wrapperElement &&
        this.wrapperElement.hasAttribute("data-lvt-loading")
      ) {
        this.wrapperElement.removeAttribute("data-lvt-loading");
      }
      this.isInitialized = true;
      // Re-run after first render — setupHashLink()'s internal call
      // fired before server content existed in the DOM.
      openFromHash();
    }

    response.tree ??= {}; // an older core refuses an action with the tree null
    if (this.wrapperElement) {
      if (response.meta?.capabilities) {
        this.changeAutoWirer.setCapabilities(response.meta.capabilities);
      }
      if (response.meta?.attributes) {
        reportUnclaimedAttributes(response.meta.attributes, this.instanceHandlers);
      }
      // analyzeStatics reads statics before applyUpdate would expand them, so
      // the message's statics table is resolved first.
      expandStaticsTable(response.tree);
      // Analyze statics before updateDOM so wireElements() inside updateDOM
      // has bound fields to work with. Additive: new fields from conditionally
      // rendered templates are detected as they appear in updates.
      this.changeAutoWirer.analyzeStatics(response.tree);

      this.applyServerResponse(this.wrapperElement, response, event !== undefined);
    }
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
    attachRegistryRoot(this.registryRoot);

    let connectionResult;
    try {
      connectionResult = await this.webSocketManager.connect();
    } catch (error) {
      if (generation === this.connectGeneration && this.pendingSends?.length) {
        this.logger.warn(
          `connect() failed; dropping ${this.pendingSends.length} message(s) sent before it finished`
        );
      }
      if (generation === this.connectGeneration) this.pendingSends = null;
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
          this.handleWebSocketPayload(connectionResult.initialState);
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

      // Set up lifecycle listeners for lvt-fx:*:on:{lifecycle} attributes
      setupFxLifecycleListeners(this.wrapperElement);

      // Initialize focus tracking
      this.focusManager.attach(this.wrapperElement);

      // Set up infinite scroll observers
      this.observerManager.setupInfiniteScrollObserver();
      this.observerManager.setupInfiniteScrollMutationObserver();

      this.setupVisibilityReconnect();
    } finally {
      // Last, so any response to a queued action meets a fully set-up client.
      // In finally, so a setup step that throws cannot leave the queue open,
      // which would hold every later send() back.
      this.flushPendingSends();
    }
  }

  private flushPendingSends(): void {
    const queued = this.pendingSends;
    this.pendingSends = null;
    for (const { message, submission, send } of queued ?? []) {
      try {
        // A page that replaced `send` while the message waited gets it now, and one
        // that replaced it before that had it already.
        if (send === this.send) {
          this.sendFor(message, submission);
          continue;
        }
        if (submission !== undefined) this.submissions.set(message as object, submission);
        this.send(message);
      } catch (error) {
        this.logger.warn("Failed to send a message queued during connect():", error);
      }
    }
  }

  /**
   * Disconnect from WebSocket
   */
  disconnect(): void {
    this.pendingSends = null;
    this.connectGeneration++;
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
      // Connect-time, not per-render: setupFxLifecycleListeners is wired once
      // in connect(), so it is not a registry entry and needs its own teardown.
      teardownFxLifecycleListeners(this.wrapperElement);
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

    this.resetSessionState();
  }

  // resetSessionState clears all per-session manager state. Called by both
  // disconnect() (with additional transport/event teardown) and reset().
  // Essential for cross-handler SPA navigation: without treeRenderer.reset(),
  // accumulated tree state from the old handler merges into the new one.
  //
  // Note on isInitialized: setting this to false is intentional and is
  // a behavioral change from the prior reset() which left it sticky.
  // The prior behavior was an inconsistency — "reset" that didn't
  // actually put the client in a pre-init state. After reset, the next
  // payload is treated as an initial render: loading indicator shows,
  // forms are enabled, data-lvt-loading is removed. This matches the
  // post-disconnect contract and the documented "useful for testing"
  // intent — tests can observe the init transition a second time.
  private resetSessionState(reconnects = false): void {
    this.treeRenderer.reset();
    this.rangeDomApplier.endUpdate();
    this.domBehindState = false;
    this.focusManager.reset();
    this.observerManager.teardown();
    this.changeAutoWirer.teardown();
    if (reconnects) this.formLifecycleManager.connectionLost();
    else this.formLifecycleManager.reset();
    this.loadingIndicator.hide();
    this.formDisabler.enable(this.wrapperElement);
    this.lvtId = null;
    this.isInitialized = false;
  }

  private setupVisibilityReconnect(): void {
    if (this.visibilityHandlerAttached || typeof document === "undefined") return;
    this.visibilityHandlerAttached = true;

    this.visibilityHandler = () => {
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
    if (this.onlineHandler) {
      window.removeEventListener("online", this.onlineHandler);
      this.onlineHandler = null;
    }
    this.visibilityHandlerAttached = false;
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

    try {
      this.logger.info("Reconnecting after visibility change");

      this.webSocketManager.disconnect();
      this.ws = null;
      this.resetSessionState(true);

      const result = await this.webSocketManager.connect();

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
          this.handleWebSocketPayload(result.initialState);
        }
      }

      this.wrapperElement?.dispatchEvent(new Event("lvt:reconnected"));
    } catch (err) {
      this.logger.error("Visibility reconnect failed:", err);
      if (this.wsLost) this.markWSLost(); // still lost: advance the backoff
    } finally {
      this.reconnecting = false;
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
    // A still-pending deadline means the previous ping went unanswered; let it
    // fire rather than stacking a second probe.
    if (this.pongDeadlineTimer !== null) return;
    try {
      // Send the ping directly over the socket — never via send()'s HTTP
      // fallback, which would trigger a full render instead of a pong.
      this.webSocketManager.send(JSON.stringify({ action: "__ping__" }));
    } catch {
      this.onHeartbeatDead("ping send threw");
      return;
    }
    // Expect a pong within half the interval (min 2s). A zombie socket accepts
    // the send() silently but never delivers the reply — that's what this
    // deadline catches.
    const deadline = Math.max(2000, Math.floor(this.heartbeatMs / 2));
    this.pongDeadlineTimer = setTimeout(() => {
      this.pongDeadlineTimer = null;
      this.onHeartbeatDead("pong timeout");
    }, deadline);
  }

  // onPong clears the pending deadline — the socket answered, so it's alive.
  private onPong(): void {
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
    this.sendFor(message, this.submissions.get(message));
  }

  /** submission is the form that waits for the reply, if there is one. */
  private sendFor(message: any, submission?: number): void {
    message = redactOutgoingMessage(message);
    if (this.pendingSends) {
      this.pendingSends.push({ message, submission, send: this.send });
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
      this.sendHTTP(message, submission);
    } else if (readyState === 1) { // WebSocket.OPEN = 1
      this.logger.debug("Sending via WebSocket");
      this.webSocketManager.send(JSON.stringify(message));
    } else if (readyState !== undefined) {
      this.logger.warn(
        `WebSocket not ready (state: ${readyState}), using HTTP fallback`
      );
      this.sendHTTP(message, submission);
    } else {
      this.logger.error("No transport available");
      this.handleFailedRequest(message.action, submission);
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
   * Send action via HTTP POST
   */
  private sendHTTP(message: any, submission?: number): Promise<void> {
    return this.postAction(message.action, submission, () => JSON.stringify(message), {
      "Content-Type": "application/json",
    });
  }

  private async postAction(
    action: string,
    submission: number | undefined,
    body: () => BodyInit,
    headers: Record<string, string> = {}
  ): Promise<void> {
    if (submission !== undefined) this.formLifecycleManager.waitForRequest(submission);
    try {
      const response = await fetch(this.getLiveUrl(), {
        method: "POST",
        credentials: "include", // Include cookies for session
        headers: { ...headers, Accept: "application/json" },
        body: body(),
      });

      if (!response.ok) {
        throw new Error(`HTTP request failed: ${response.status}`);
      }
      const isJSON =
        !response.redirected || !!response.headers.get("Content-Type")?.includes("json");
      const update: UpdateResponse | null = isJSON ? await response.json() : null;
      // The action redirected to another page. An update of this page, or the answer to
      // this action from another address, stays here.
      if (
        response.redirected &&
        update?.meta?.action !== action &&
        (!update || new URL(this.getLiveUrl(), location.href).href !== response.url)
      ) {
        this.performFullNavigation(response.url);
        return;
      }

      if (update && this.wrapperElement) {
        this.answered = submission;
        try {
          this.applyServerResponse(this.wrapperElement, update);
        } finally {
          this.answered = undefined;
        }
      }
    } catch (error) {
      this.logger.error("Failed to send HTTP request:", error);
      this.handleFailedRequest(action, submission);
    }
  }

  /**
   * Ends the wait for a request that got no reply, as a refusal of the server
   * does: the form opens and keeps its text. Without a submission, no form waits.
   */
  private handleFailedRequest(action: string, submission: number | undefined): void {
    if (submission === undefined) return;
    const meta: ResponseMetadata = {
      success: false,
      errors: { _general: "The request failed. Please try again." },
      action,
    };
    this.formLifecycleManager.handleFailedRequest(submission, meta);
    this.dispatchUpdated(meta, { y: [], z: [] });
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
   */
  sendHTTPMultipart(
    form: HTMLFormElement,
    action: string,
    formData: FormData,
    submission?: number
  ): void {
    // No Content-Type: the browser sets it, with the multipart boundary.
    void this.postAction(action, submission, () => redactFormData(formData, form));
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
    const liveUrl = this.getLiveUrl();
    const response = await fetch(liveUrl, {
      method: "POST",
      credentials: "include",
      headers: {
        Accept: "application/json",
        // X-Lvt-Upload is a non-safelisted header, so it forces a CORS preflight
        // — a cross-site page can't silently POST the user's cookies here.
        "X-Lvt-Upload": "proxied",
        // Do NOT set Content-Type — the browser sets the multipart boundary.
      },
      body: redactFormData(formData),
      signal,
    });

    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).trim();
      throw new Error(
        `Multipart upload failed: ${response.status}${detail ? ` — ${detail}` : ""}`
      );
    }

    const updateResponse: UpdateResponse = await response.json();
    if (this.wrapperElement) {
      this.applyServerResponse(this.wrapperElement, updateResponse);
    }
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
    const response = await fetch(this.getLiveUrl(), {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Lvt-Upload": "start",
      },
      body: JSON.stringify(message),
      signal,
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).trim();
      throw new Error(
        `upload_start handshake failed: ${response.status}${detail ? ` — ${detail}` : ""}`
      );
    }
    return (await response.json()) as UploadStartResponse;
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
    const response = await fetch(this.getLiveUrl(), {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Lvt-Upload": "complete",
      },
      body: JSON.stringify(message),
      signal,
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).trim();
      throw new Error(
        `upload_complete handshake failed: ${response.status}${detail ? ` — ${detail}` : ""}`
      );
    }
    const updateResponse: UpdateResponse = await response.json();
    // No wrapperElement means connect() never resolved (or the root was
    // unmounted mid-upload); drop the tree as the sibling HTTP fallbacks
    // (postUploadStartHTTP / postUploadMultipart) do — there's nothing to morph.
    if (this.wrapperElement) {
      this.applyServerResponse(this.wrapperElement, updateResponse);
    }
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
    const body = doc.querySelector("body");
    if (body) {
      this.wrapperElement.replaceChildren(
        ...Array.from(body.childNodes).map((n) => n.cloneNode(true))
      );
    }
    this.eventDelegator.setupEventDelegation();
    this.linkInterceptor.setup(this.wrapperElement);
  }

  /**
   * Parse a string value into appropriate type (number, boolean, or string)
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

  /**
   * Apply an update to the current state and reconstruct HTML
   * @param update - Tree update object from LiveTemplate server
   * @returns Reconstructed HTML and whether anything changed
   */
  applyUpdate(update: TreeNode): UpdateResult {
    return this.treeRenderer.applyUpdate(update);
  }

  /**
   * Apply updates to existing HTML using morphdom for efficient DOM updates
   * @param existingHTML - Current full HTML document
   * @param update - Tree update object from LiveTemplate server
   * @returns Updated HTML content
   */
  applyUpdateToHTML(existingHTML: string, update: TreeNode): string {
    // Apply the update to our internal state
    const result = this.applyUpdate(update);

    // Extract lvt-id from existing HTML if we don't have it
    if (!this.lvtId) {
      const match = existingHTML.match(/data-lvt-id="([^"]+)"/);
      if (match) {
        this.lvtId = match[1];
      }
    }

    // The new tree includes complete HTML structure, so we can reconstruct properly
    const innerContent = result.html;

    // Find where to insert the reconstructed content
    const bodyMatch = existingHTML.match(/<body>([\s\S]*?)<\/body>/);
    if (!bodyMatch) {
      return existingHTML;
    }

    // Replace the body content with our reconstructed HTML
    // We need to preserve the wrapper div with data-lvt-id
    const wrapperStart = `<div data-lvt-id="${this.lvtId || "lvt-unknown"}">`;
    const wrapperEnd = "</div>";
    const newBodyContent = wrapperStart + innerContent + wrapperEnd;

    return existingHTML.replace(
      /<body>[\s\S]*?<\/body>/,
      `<body>${newBodyContent}</body>`
    );
  }

  /**
   * Applies a server update: the tree to the page, then the title to the
   * tab. Every transport goes through here, so none can drop the title. The
   * server sends a title only when a <title> built from template data
   * changed; it is plain text, and document.title never parses it as HTML.
   */
  private applyServerResponse(
    element: Element,
    update: UpdateResponse,
    overSocket = false
  ): void {
    const record =
      update.number === undefined ? undefined : new UpdateRecord(element, update.number);
    this.record = record;
    let rules: UpdateRules;
    try {
      rules = this.updateDOM(element, update.tree, update.meta);
    } finally {
      this.record = undefined;
      record?.stop();
    }
    if (typeof update.title === "string") {
      this.setDocumentTitle(update.title);
    }
    if (record) this.sendRecord(record.message(rules), overSocket);
    this.dispatchUpdated(update.meta, rules);
  }

  private dispatchUpdated(meta: ResponseMetadata | undefined, rules: UpdateRules): void {
    this.messageCount++;
    this.wrapperElement?.dispatchEvent(
      new CustomEvent("lvt:updated", {
        detail: {
          messageCount: this.messageCount,
          action: meta?.action,
          success: meta?.success,
          rules,
        },
      })
    );
  }

  /** Core takes the answer only from the connection or the session of the update. */
  private sendRecord(message: string, overSocket: boolean): void {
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

  private setDocumentTitle(title: string): void {
    if (this.options.updateDocumentTitle === false) return;
    document.title = title;
  }

  /**
   * Update a live DOM element with new tree data
   * @param element - DOM element containing the LiveTemplate content (the wrapper div)
   * @param update - Tree update object from LiveTemplate server
   * @param meta - Optional metadata about the update (action, success, errors)
   * @returns The rules that decided how the page changes
   */
  updateDOM(element: Element, update: TreeNode, meta?: ResponseMetadata): UpdateRules {
    // Reset per-render counters before applying the update.
    // - nodesAddedThisRender: incremented by morphdom.onNodeAdded and the
    //   applier's onNodeAdded callback for i/a/p ops.
    // - directiveTouchedThisRender: set by morphdom.onBeforeElUpdated when
    //   it processes an element carrying a directive attribute (lvt-fx:*,
    //   lvt-on:*, lvt-el:*) — covers attribute-only morphs that don't add
    //   nodes but do change directive bindings, so the post-render scans
    //   still need to wire them.
    // Either signal triggers the wrapper-wide directive scans below.
    this.nodesAddedThisRender = 0;
    this.directiveTouchedThisRender = false;
    this.rangeDomApplier.endUpdate(); // an earlier update may have stopped early
    const domBehindState = this.domBehindState;

    // Apply update to internal state and get reconstructed HTML.
    // Pass canApplyTargeted so eligible top-level range diff ops mutate
    // treeState in place and are emitted as targetedOps for direct DOM
    // mutation (skipping the full HTML rebuild + morphdom diff for that
    // subtree).
    const result = this.treeRenderer.applyUpdate(update, {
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
    const rules: UpdateRules = { y: result.lists ?? [], z: [] };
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
      // No DOM changes to apply — skip morphdom. But the action still
      // completed, so its loading lifecycle must still resolve: fire the
      // form lifecycle (which dispatches lvt:done → reactive on:done
      // attributes, lvt-form:disable-with restore, form aria-busy). Without
      // this, a no-op action (re-submitting the same value, or any
      // idempotent action that produces an empty render diff) leaves
      // spinners spinning and disabled buttons stuck forever.
      decide("z1");
      this.record?.endOfMorph();
      if (meta) {
        this.formLifecycleManager.handleResponse(meta, this.answered);
      }
      return rules;
    }

    // Create a temporary wrapper to hold the new content
    // We need to create a DOM element of the same type as 'element' to avoid browser HTML corrections
    // For example, if we put <tr> elements in a <div>, the browser strips them out
    const tempWrapper = document.createElement(element.tagName);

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
      tempWrapper.innerHTML = result.html;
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
      activeEl.list instanceof HTMLDataListElement &&
      !this.forcesUpdate(tempWrapper, result)
    ) {
      this.logger.debug("[updateDOM] deferred: datalist input focused");
      this.domBehindState = true;
      this.focusManager.restoreFocusedElement();
      decide("z2");
      return rules;
    }

    // Build morphdom options once so the applier's `u` op (which morphdoms
    // a single row) uses the same callback set — focus skip, lvt-ignore,
    // checkbox preservation, lifecycle hooks all stay consistent.
    //
    // A named form control pairs by its name (utils/control-key.ts) when that
    // key occurs once in both trees. Unkeyed siblings pair by position, so an
    // element the server inserts mid-form would otherwise pair each later
    // field with the wrong one and drop what the user typed. A key that
    // occurs twice falls back to position, as before.
    // The targeted row morphs below use these counts; keys are scoped by
    // the row's data-key, so a row's controls rarely share one. The main
    // morph counts again after them.
    let controlCounts = countControlKeys(element, tempWrapper);
    const guardAnswers = new Map<Node, boolean>();
    const morphdomOptions: any = {
      childrenOnly: true, // Only update children, preserve the wrapper element itself
      getNodeKey: (node: any) => {
        // Use data-key or data-lvt-key for efficient reconciliation
        if (node.nodeType === 1) {
          const key = nodeKey(node);
          if (key) return key;
          const control = controlKey(node);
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
          (fromEl as Element).hasAttribute("lvt-guard") &&
          !(toEl as Element).hasAttribute("data-lvt-force-update")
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

        // Track newly-introduced directive attributes so the post-render
        // scan can wire any new lvt-fx:/lvt-on:/lvt-el: bindings even on
        // renders that wouldn't otherwise trigger a wrapper-wide scan.
        // Only flag when the directive attribute is NEW on toEl (not
        // already present on fromEl) — otherwise high-frequency `u` ops
        // on rows that ALREADY carry a directive (e.g. Todos rows with
        // `lvt-fx:animate`) would trigger a wrapper-wide scan on every
        // render even though no new binding needs wiring.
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
              !fromElement.hasAttribute(n)
            ) {
              this.directiveTouchedThisRender = true;
              break;
            }
          }
        }

        // lvt-ignore: morphdom skips this element and its entire subtree.
        // Equivalent to Phoenix LiveView's phx-update="ignore".
        // Checked on fromEl (live DOM) so both server templates and
        // client JS can add/remove it. Use data-lvt-force-update on
        // the server's version to bypass and resume diffing.
        if (
          fromEl.nodeType === Node.ELEMENT_NODE &&
          (fromEl as Element).hasAttribute("lvt-ignore") &&
          !(toEl as Element).hasAttribute("data-lvt-force-update")
        ) {
          return false;
        }

        // lvt-ignore-attrs: skip attribute diffing but still diff children.
        // Copies fromEl's missing attributes onto toEl so morphdom keeps
        // them. Server-set attributes still win (toEl value used when
        // both sides have the same attr). Checked on fromEl for
        // consistency with lvt-ignore; use data-lvt-force-update to
        // bypass.
        if (
          fromEl.nodeType === Node.ELEMENT_NODE &&
          (fromEl as Element).hasAttribute("lvt-ignore-attrs") &&
          !(toEl as Element).hasAttribute("data-lvt-force-update") &&
          toEl.nodeType === Node.ELEMENT_NODE
        ) {
          const fromAttrs = (fromEl as Element).attributes;
          const toElement = toEl as Element;
          for (let i = 0; i < fromAttrs.length; i++) {
            const attr = fromAttrs[i];
            if (!toElement.hasAttributeNS(attr.namespaceURI, attr.localName)) {
              toElement.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
            }
          }
        }

        // Preserve <datalist> elements while their connected input is
        // focused. Native datalist dropdowns are dismissed if the element
        // is touched — unlike checkbox state, dropdown-open state has no
        // DOM representation and cannot be copied to the new element.
        if (
          fromEl instanceof HTMLDataListElement &&
          !(toEl as Element).hasAttribute('data-lvt-force-update')
        ) {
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
          fromEl.hasAttribute('open') &&
          !(toEl as Element).hasAttribute('data-lvt-force-update')
        ) {
          (toEl as Element).setAttribute('open', '');
        }

        // <details lvt-ignore-attrs>: the user's live open/closed state is
        // authoritative in BOTH directions. Plain lvt-ignore-attrs only revives
        // attributes the server OMITS, so a server-emitted `open` (e.g. a default-
        // expanded folder) would re-open after the user collapsed it. Syncing
        // toEl's `open` to fromEl's live state before morphdom's attr diff keeps
        // the disclosure where the user left it: the server sets the initial
        // default on insert (no fromEl yet), the user owns it thereafter, and
        // data-lvt-force-update lets the server reassert control. Bare <details>
        // (no opt-in) keep the default server-wins behaviour.
        //
        // Ordering: we don't rely on lvt-ignore-attrs to suppress the `open`
        // diff — we set toEl's `open` to the live value HERE, so morphdom's
        // subsequent attribute sync copies that same value back onto fromEl (a
        // no-op for `open`). lvt-ignore-attrs is only the opt-in marker.
        if (
          fromEl instanceof HTMLDetailsElement &&
          toEl instanceof HTMLDetailsElement &&
          fromEl.hasAttribute('lvt-ignore-attrs') &&
          !toEl.hasAttribute('data-lvt-force-update')
        ) {
          if (fromEl.open) {
            toEl.setAttribute('open', '');
          } else {
            toEl.removeAttribute('open');
          }
        }

        // Skip open popovers entirely (top-layer state has no DOM representation).
        if (
          !(toEl as Element).hasAttribute("data-lvt-force-update") &&
          fromEl instanceof HTMLElement &&
          fromEl.hasAttribute("popover") &&
          safeMatchesPopoverOpen(fromEl)
        ) {
          return keepElement(fromEl, "popover");
        }

        // Preserve checkbox/radio checked state across morphdom updates.
        // User selection wins by default — these controls lose focus on
        // click so the focusManager never protects them, and their checked
        // state is user input that must survive scan-loop refreshes. Use
        // data-lvt-force-update to let the server override the user state.
        //
        // Exception: a control with an lvt-on:click handler routes its own
        // toggle to the server, which echoes back the authoritative state.
        // There is no pending local-only selection to protect, so the server's
        // rendered checked attribute must win — otherwise a server-driven
        // toggle never reflects in the DOM. This makes lvt-on:click checkboxes
        // server-authoritative without needing an explicit data-lvt-force-update.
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
        // radio group, make the server send the authoritative state (or
        // data-lvt-force-update) on ALL radios in the group, not just one.
        if (
          fromEl instanceof HTMLInputElement &&
          toEl instanceof HTMLInputElement &&
          (fromEl.type === "checkbox" || fromEl.type === "radio")
        ) {
          const explicitForce = toEl.hasAttribute("data-lvt-force-update");
          const rendered = toEl.hasAttribute("checked");
          const serverChanged =
            rendered !== renderedChecked(fromEl) &&
            (fromEl.closest("[lvt-on\\:change]") !== null ||
              !userPicked(fromEl));
          lastRenderedChecked.set(fromEl, rendered);
          const serverAuthoritative =
            explicitForce || toEl.hasAttribute("lvt-on:click") || serverChanged;
          if (serverAuthoritative) {
            fromEl.checked = toEl.checked;
            if (fromEl.type === "checkbox") {
              fromEl.indeterminate = toEl.indeterminate;
            }
            // data-lvt-force-update is a one-shot signal; strip it so it does
            // not persist. lvt-on:click is a durable handler — leave it.
            if (explicitForce) {
              fromEl.removeAttribute("data-lvt-force-update");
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
        // input. This also skips attribute updates (class, disabled, aria-*)
        // and the lvt-updated hook — use data-lvt-force-update to override.
        if (this.focusManager.shouldSkipUpdate(fromEl)) {
          return keepElement(fromEl, "focus");
        }
        visitElement(fromEl);

        // A field the server re-renders with the same value keeps what the
        // user typed, even when its other attributes change (aria-invalid or
        // an error class on a failed submit). morphdom copies toEl's value
        // onto the live field, so give toEl the user's value. A changed value
        // attribute or data-lvt-force-update still takes the server's. For a
        // textarea, see onBeforeElChildrenUpdated.
        if (
          fromEl instanceof HTMLInputElement &&
          toEl instanceof HTMLInputElement &&
          !UNTYPED_INPUTS.has(fromEl.type) &&
          !toEl.hasAttribute("data-lvt-force-update") &&
          fromEl.getAttribute("value") === toEl.getAttribute("value")
        ) {
          toEl.value = fromEl.value;
        }

        // Only update if content actually changed — but honour
        // data-lvt-force-update which means the server wants morphdom
        // to process this element or one of its descendants
        // unconditionally (e.g. resetting a checkbox whose checked
        // property differs from the attribute).
        // Note: querySelector is a defensive fallback — in steady state
        // the attr is stripped after each render, so isEqualNode returns
        // false and normal diffing reaches the descendant. The scan only
        // matters on the first render of a newly inserted subtree.
        if (fromEl.isEqualNode(toEl)) {
          if (
            !toEl.hasAttribute("data-lvt-force-update") &&
            (toEl.children.length === 0 ||
              toEl.querySelector("[data-lvt-force-update]") === null)
          ) {
            return false;
          }
          // Ancestor itself didn't change — only traversing for a
          // descendant's force-update. Skip the lvt-updated hook.
          return true;
        }
        // Execute lvt-updated lifecycle hook
        this.executeLifecycleHook(fromEl, "lvt-updated");
        return true;
      },
      onElUpdated: (el: any) => {
        // Strip data-lvt-force-update from the live DOM after each
        // render. If the server stops sending it, preservation resumes;
        // if the server keeps including it, each render force-resets.
        if (el instanceof HTMLElement && el.hasAttribute("data-lvt-force-update")) {
          el.removeAttribute("data-lvt-force-update");
        }
      },
      // The text of a textarea is the server's, and its value is the user's. A
      // changed text or data-lvt-force-update replaces the value too. morphdom
      // mixes the two: it writes the value into the text, or drops a text that
      // was empty before. The next update then takes the text for changed, and
      // replaces what the user typed.
      onBeforeElChildrenUpdated: (fromEl: any, toEl: any) => {
        if (fromEl instanceof HTMLSelectElement && !fromEl.multiple) {
          // morphdom has no choice for a select without a mark, and it marks the
          // option that a browser shows by default.
          const force = toEl.hasAttribute("data-lvt-force-update");
          unpickDefault(toEl);
          keepChoice(
            fromEl,
            () => morphdom(fromEl, toEl, { ...morphdomOptions, childrenOnly: true }),
            force
          );
          return false;
        }
        if (!(fromEl instanceof HTMLTextAreaElement)) return true;
        const text = toEl.textContent ?? "";
        const changed = fromEl.defaultValue !== text;
        // The value first: this puts the caret at the end, and a new default
        // text leaves it at the start.
        if ((changed || toEl.hasAttribute("data-lvt-force-update")) && fromEl.value !== text) {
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
        if (node instanceof HTMLElement && node.hasAttribute("data-lvt-force-update")) {
          node.removeAttribute("data-lvt-force-update");
        }
        // Execute lvt-mounted lifecycle hook
        if (node.nodeType === Node.ELEMENT_NODE) {
          this.executeLifecycleHook(node as Element, "lvt-mounted");
          this.nodesAddedThisRender++;
        }
      },
      onBeforeNodeDiscarded: (node: any) => {
        // Execute lvt-destroyed lifecycle hook
        if (node.nodeType === Node.ELEMENT_NODE) {
          this.executeLifecycleHook(node as Element, "lvt-destroyed");
        }
        return true;
      },
    };

    // Update the targeted ranges' rows in the live DOM BEFORE the main morph,
    // then plan that morph around them.
    //
    // If an op fails or there is no plan, the live DOM no longer matches what
    // tempWrapper leaves out. treeState is authoritative, so we render all of
    // it and let morphdom sync from there.
    //
    // Before any morph, the targeted row morphs included, so a field they
    // move keeps its caret.
    this.focusManager.rememberFocus();
    let morphAroundRows: (() => void) | undefined;
    if (!result.targetedOps?.length) {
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
        controlCounts = countControlKeys(element, tempWrapper);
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
          this.logger.warn(
            "[updateDOM] one or more targeted DOM ops failed; rebuilding tempWrapper from treeState for a full morphdom sync"
          );
        }
        applier.endUpdate();
        tempWrapper.innerHTML = this.treeRenderer.renderState();
        controlCounts = countControlKeys(element, tempWrapper);
      }
    }

    // Debug only. Reads the live DOM as morphdom is about to index it.
    if (this.logger.isDebugEnabled()) {
      warnDuplicateKeys(element, this.logger);
    }

    this.domBehindState = false;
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
          Object.assign(rules.z[0], { applied: false, because: "an element lost its place" });
          decide("z8");
        }
        tempWrapper.innerHTML = this.treeRenderer.renderState();
        controlCounts = countControlKeys(element, tempWrapper);
        morph = morphAll;
      }
      this.rangeDomApplier.pruneEmptied();
    } finally {
      // Also when morphdom threw: the next update must not see these pairs.
      this.rangeDomApplier.endUpdate();
    }
    this.record?.endOfMorph();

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
    // handlers walk every descendant to attach listeners; at 80k descendants
    // that walk costs ~150-200ms and finds nothing new, so they are skipped
    // unless morphdom added a node or touched a directive attribute.
    const domChanged =
      this.nodesAddedThisRender > 0 || this.directiveTouchedThisRender;
    const roots = {
      scanRoot: element,
      wrapperRoot: this.wrapperElement || element,
    };
    runRegisteredHandlers(roots, this.boundSend, domChanged);

    if (domChanged) {
      // Event delegation stays OUTSIDE the registry by design: action routing
      // (lvt-on:, lvt-mod:, lvt-key) must remain single-implementation, and a
      // second delegator would fork the protocol. Handlers extend the event
      // SET via `delegatedEvents`, never the routing.
      this.eventDelegator.setupDOMEventTriggerDelegation(element);
    }

    // Instance-bound built-ins: handlers that need a per-client object rather
    // than module state, so they cannot be registered at module load. They run
    // after the module registry, holding the position their hardcoded calls had.
    runHandlers(this.instanceHandlers, roots, this.boundSend, domChanged);

    // changeAutoWirer always runs: its eviction loop must process
    // wirings on removed elements too, regardless of additions.
    this.changeAutoWirer.wireElements();

    if (meta) {
      this.formLifecycleManager.handleResponse(meta, this.answered);
    }
    return rules;
  }

  /**
   * Handle upload_start response from server
   */
  private handleUploadStartResponse(response: UploadStartResponse): void {
    this.uploadHandler.handleUploadStartResponse(response);
  }

  /**
   * Whether the update has an element that must change now. Parses the whole
   * page, but only while a field with a datalist has focus.
   */
  private forcesUpdate(tempWrapper: Element, result: UpdateResult): boolean {
    const selector = "[data-lvt-force-update]";
    if (tempWrapper.querySelector(selector)) return true;
    // The rows that are updated in place are not in tempWrapper.
    if (!result.targetedOps?.length) return false;
    const page = document.createElement("template");
    page.innerHTML = this.treeRenderer.renderState();
    return page.content.querySelector(selector) !== null;
  }

  /**
   * Execute lifecycle hook on an element
   * @param element - Element with lifecycle hook attribute
   * @param hookName - Name of the lifecycle hook attribute (e.g., 'lvt-mounted')
   */
  private executeLifecycleHook(element: Element, hookName: string): void {
    const hookValue = element.getAttribute(hookName);
    if (!hookValue) {
      return;
    }

    try {
      // Create a function from the hook value and execute it
      // The function has access to 'this' (the element) and 'event'
      const hookFunction = new Function("element", hookValue);
      hookFunction.call(element, element);
    } catch (error) {
      this.logger.error(`Error executing ${hookName} hook:`, error);
    }
  }

  /**
   * Reset client state (useful for testing).
   *
   * Puts the client back into its pre-initialization state: tree state,
   * focus state, observers, change auto-wirer, form lifecycle, loading
   * indicator, form disabler, lvtId, AND isInitialized are all cleared.
   *
   * Behavioral note: `isInitialized` is set to false here. Prior to the
   * introduction of `resetSessionState()`, `reset()` left this flag sticky,
   * which was an inconsistency — a "reset" that didn't actually put the
   * client in a pre-init state. After calling reset(), the next payload
   * is treated as an initial render: the loading indicator will briefly
   * appear, forms are re-enabled, and `data-lvt-loading` is cleared. If
   * callers of reset() expected the prior sticky behavior, they should
   * not rely on init-only side effects firing exactly once per client
   * lifetime.
   */
  reset(): void {
    this.resetSessionState();
  }

  /**
   * Get current tree state (for debugging)
   */
  getTreeState(): TreeNode {
    return this.treeRenderer.getTreeState();
  }

  /**
   * Get the static structure if available
   */
  getStaticStructure(): string[] | null {
    return this.treeRenderer.getStaticStructure();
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
