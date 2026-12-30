import { addressOf, AnswerReader, attempt, type ActionRequest, type RequestHooks } from "../transport/answer";
import type { AnswerHead } from "../transport/page-token";
import type { Logger } from "../utils/logger";

export interface FileRequest extends ActionRequest {
  /** The files in the body. */
  files: File[];
}

export interface FileHooks extends RequestHooks {
  /** The bytes that the browser sent of this request, and all of them. */
  progress(sent: number, all: number): void;
  /** A piece of the answer came. The updates of the WebSocket can wait for it. */
  arrives(): void;
}

interface Job {
  request: FileRequest;
  on: FileHooks;
  /** Not there while the request waits. */
  xhr?: XMLHttpRequest;
}

/** A browser opens six connections to a server, and a click needs one. */
const MOST_AT_ONCE = 2;

/**
 * Sends requests with files, beside the line of actions. It uses XMLHttpRequest,
 * because `fetch` does not tell how much of a body went out.
 */
export class FileRequests {
  /** In their sequence. The first ones run. */
  private readonly jobs = new Set<Job>();

  constructor(private readonly logger: Logger) {}

  /** Sends it now or after others. The function that it returns stops it, and then no hook hears of it. */
  send(request: FileRequest, on: FileHooks): () => void {
    const job: Job = { request, on };
    this.jobs.add(job);
    this.next();
    return () => this.stop(job);
  }

  /** The page goes away. */
  leave(): void {
    const jobs = [...this.jobs];
    this.jobs.clear();
    for (const { xhr } of jobs) xhr?.abort();
  }

  private stop(job: Job): void {
    if (!this.jobs.delete(job)) return;
    job.xhr?.abort();
    this.next();
  }

  private next(): void {
    let place = 0;
    for (const job of this.jobs) {
      if (++place > MOST_AT_ONCE) return;
      if (!job.xhr) this.start(job, (job.xhr = new XMLHttpRequest()));
    }
  }

  private start(job: Job, xhr: XMLHttpRequest): void {
    const { request, on } = job;
    const reader = new AnswerReader(request, on);
    /** The full body went out, or an answer is here. Without it, both are still possible. */
    let isOut = false;
    let seen = 0;
    const take = () => {
      const text = xhr.responseText.slice(seen);
      seen += text.length;
      attempt(this.logger, () => on.arrives());
      attempt(this.logger, () => reader.take(text));
    };
    const over = (work: () => void) => {
      attempt(this.logger, work);
      if (this.jobs.delete(job)) this.next();
    };

    xhr.upload.onprogress = ({ loaded, total }) => attempt(this.logger, () => on.progress(loaded, total));
    xhr.upload.onload = () => (isOut = true);
    xhr.onreadystatechange = () => {
      if (xhr.readyState !== XMLHttpRequest.HEADERS_RECEIVED) return;
      isOut = true;
      attempt(this.logger, () => reader.starts(headOf(xhr, request.url)));
    };
    xhr.onprogress = take;
    xhr.onload = () => {
      take();
      over(() => reader.stops(true));
    };
    xhr.onerror = async () => {
      const unreadable = isOut ? undefined : await firstUnreadable(request.files);
      if (!this.jobs.has(job)) return;
      over(() => (unreadable ? on.ended({ how: "unsent", unreadable }) : reader.stops(false)));
    };

    const content = attempt(this.logger, () => request.content());
    if (!content) return over(() => on.ended({ how: "unsent" }));
    xhr.open("POST", request.url);
    xhr.withCredentials = true;
    const headers = { ...content.headers, Accept: "application/json" };
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.send(content.body);
  }
}

/** A file that changed on the disk fails as a broken network does. One byte shows the difference. */
async function firstUnreadable(files: File[]): Promise<File | undefined> {
  for (const file of files) {
    try {
      await file.slice(0, 1).arrayBuffer();
    } catch {
      return file;
    }
  }
  return undefined;
}

/** Chrome writes an error if a page asks for a header that a different origin hides, so it reads all. */
function headOf(xhr: XMLHttpRequest, asked: string): AnswerHead {
  const lines = xhr.getAllResponseHeaders().split("\r\n").filter(Boolean);
  const headers = new Headers(lines.map((line): [string, string] => [line.split(":", 1)[0], line.slice(line.indexOf(":") + 1)]));
  const { status, responseURL: url } = xhr;
  return { status, headers, url, redirected: addressOf(url) !== addressOf(asked) };
}
