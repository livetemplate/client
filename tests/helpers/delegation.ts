import { LiveTemplateClient } from "../../livetemplate-client";
import { EventDelegator, type EventDelegationContext } from "../../dom/event-delegation";
import type { Logger } from "../../utils/logger";

/** What the client does with an act, for tests that look at the messages. */
export interface DelegationContext extends EventDelegationContext {
  send(message: any, submission?: number): void;
  sendHTTPMultipart(form: HTMLFormElement, action: string, data: FormData, submission?: number, dialog?: boolean): void;
  setActiveSubmission(form: HTMLFormElement | null, button: HTMLButtonElement | null, label: string | null): number | void;
  triggerPendingUploads(name: string, input: HTMLInputElement): void;
  hasTransport(): boolean;
}

/**
 * The event code as the client connects it: a real client, with mocks where it sends and locks.
 * One root has one set of listeners.
 */
export class Delegation extends EventDelegator {
  private readonly client: any = new LiveTemplateClient({ logLevel: "silent" });

  constructor(private readonly mocks: DelegationContext, logger: Logger) {
    super(mocks, logger);
    const { client } = this;
    client.send = (message: any) => mocks.send(message);
    client.sendHTTPMultipart = (...args: Parameters<DelegationContext["sendHTTPMultipart"]>) => mocks.sendHTTPMultipart(...args);
    client.uploadHandler.triggerPendingUploads = (name: string, input: HTMLInputElement) => mocks.triggerPendingUploads(name, input);
    const forms = client.formLifecycleManager;
    const lock = forms.lock.bind(forms);
    forms.lock = (n: number, form: HTMLFormElement | null, button: HTMLButtonElement | null, label: string | null) => {
      mocks.setActiveSubmission(form, button, label);
      return lock(n, form, button, label);
    };
    Object.defineProperty(client, "transportChosen", { get: () => mocks.hasTransport() });
  }

  setupEventDelegation(): void {
    const root = this.mocks.getWrapperElement();
    if (root) this.client.attachActions(root);
  }

  teardownForWrapper(_id: string | null): void {
    this.client.detachActions();
  }
}
