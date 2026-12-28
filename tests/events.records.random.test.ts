import { attachEvents, type Act, type Events } from "../events/attach";
import { click, leave, press, type } from "./helpers/user";

const RUNS = Number(process.env.EVENTS_RUNS ?? 1000);
const FROM = Number(process.env.EVENTS_FROM ?? 0);

const $ = <T extends HTMLElement = HTMLInputElement>(selector: string) => document.querySelector<T>(selector)!;
const field = (name: string) => $<HTMLInputElement>(`[name=${name}]`);
const wait = (ms: number) => jest.advanceTimersByTime(ms);

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

/** A form that saves itself, in the ways that apps use. */
const FORMS = {
  input: `<form lvt-on:input="draft" lvt-mod:debounce="100">`,
  keyup: `<form lvt-on:keyup="draft" lvt-mod:debounce="100">`,
  submit: `<form name="draft" lvt-form:preserve lvt-mod:debounce="100" oninput="this.requestSubmit()">`,
};
const TEXTS = ["title", "body"] as const;
type Name = (typeof TEXTS)[number];

interface Row {
  /** The name of the record in this test. Each text of the user starts with it. */
  key: string;
  id: string;
  ver: number;
  title: string;
  body: string;
}

function random(seed: number): (n: number) => number {
  let state = seed + 1;
  return (n) => {
    state = (state * 48271) % 2147483647;
    return state % n;
  };
}

/**
 * One form, and a server that is slow, gives ids to new records, counts versions, cleans up texts and
 * shows the changes of a different person. The client in the test keeps a text of the user until it
 * is saved, and answers `isOther` as the contract says.
 */
function play(seed: number): string | undefined {
  const pick = random(seed);
  const kind = (["input", "keyup", "submit"] as const)[pick(3)];
  const isClean = pick(2) === 0;
  const hasVersion = pick(2) === 0;
  const delay = [1, 60, 150, 300][pick(4)]; // a timer of 0 ms in a timer is later than one outside
  document.body.innerHTML = `<main>${FORMS[kind]}<input type="hidden" name="id"><input type="hidden" name="ver"><input name="title"><input name="body"></form><button name="open">x</button></main>`;
  const log: string[] = [];
  let wrong: string | undefined;
  const fail = (text: string) => (wrong ??= `${text}\n${kind} clean=${isClean} delay=${delay}\n${log.join("\n")}`);

  const rows: Row[] = [];
  let lastId = 0;
  const add = (): Row => {
    const key = `r${rows.length}`;
    const isNew = pick(2) === 0;
    const text = (name: Name) => (isNew ? "" : `${key} ${name} of server`);
    rows.push({ key, id: isNew ? "" : `${++lastId}`, ver: 0, title: text("title"), body: text("body") });
    return rows[rows.length - 1];
  };
  /** The row that the server shows. */
  let current = add();

  /** What the page has from the server. */
  let page: Row = { key: "", id: "", ver: 0, title: "", body: "" };
  const sent = new Set<string>();
  const answered = new Set<string>();
  const open = new Set<Act>();
  /** The last text of the user in each field of each row. */
  const typed = new Map<string, string>();
  const isBob = (text: string) => / of Bob /.test(text);
  const isMine = (text: string) => /^r\d+ \w+ \d/.test(text);
  /** The id that the page had for each row. */
  const ids = new Map<string, string>();
  const touched = new Set<Name>();
  /** The other person wrote in a field that the user also changed, while an act waited. */
  let isOverwritten = false;
  let changed = new Set<Name>();
  let answer: Act | undefined;
  let events!: Events;

  const show = (next: Row, act?: Act) => {
    changed = new Set(TEXTS.filter((name) => next[name] !== page[name]));
    answer = act;
    if (act) TEXTS.forEach((name) => answered.add(act.data[name] as string));
    if (act) open.delete(act);
    const before = page;
    ids.set(next.key, next.id);
    if (TEXTS.some((name) => touched.has(name) && next.key === before.key && isBob(next[name]) && next[name] !== before[name])) isOverwritten = true;
    events.update(() => {
      page = next;
      field("id").value = next.id;
      if (hasVersion) field("ver").value = `${next.ver}`;
      for (const name of TEXTS) {
        const el = field(name);
        // The text of the user stays until the server has it.
        if (el.value === next[name] || (isMine(el.value) && !answered.has(el.value) && el.value !== before[name])) continue;
        el.value = next[name];
        events.forget(el);
      }
    });
    if (act) events.end(act.id, { success: true, errors: {} });
  };
  const isOther = (el: Element): boolean => {
    const name = el.getAttribute("name") as Name;
    return changed.has(name) && !(answer && name in answer.data) && ![...open].some((act) => act.data[name] === page[name]);
  };
  /** All messages of the server come later, in their sequence. */
  const push = (act?: Act) => {
    const row = { ...current };
    setTimeout(() => {
      log.push(`   <- ${act ? `answer to ${act.id}` : "push"}: ${JSON.stringify(row)}`);
      show(row, act);
    }, delay);
  };

  const send = (act: Act): boolean => {
    const data = act.data as Record<string, string>;
    log.push(`   -> ${act.id} ${act.action} ${JSON.stringify(data)}   (the page shows ${page.key}, ${JSON.stringify(Object.fromEntries(new FormData($<HTMLFormElement>("form")) as any))})`);
    open.add(act);
    if (act.action === "open") {
      current = add();
      push(act);
      return true;
    }
    /** Each text starts with the name of its row. */
    const rowOf = (text: string) => /^r\d+(?= )/.exec(text)?.[0];
    const isNews = (name: Name) => isMine(data[name]) && !sent.has(data[name]);
    const news = TEXTS.filter(isNews);
    const key = TEXTS.filter((name) => !news.length || isNews(name)).map((name) => rowOf(data[name])).find(Boolean) ?? page.key;
    if (news.some((name) => !data[name].startsWith(`${key} `))) fail("one save has the texts of two rows");
    // For the row in the page, it is what the page shows, as with the released client. If the other person wrote in the field
    // that the user also changed, it is what the user saw, so the version tells the server that both wrote.
    for (const name of key === page.key ? ["id", "ver", ...TEXTS] : []) {
      const shown = field(name).value;
      if (data[name] === shown) continue;
      if (!isOverwritten) fail(`the page shows ${name}="${shown}", and the save has "${data[name]}"`);
    }
    if (key !== page.key && data.id !== ids.get(key)) fail(`the save of ${key} has the id "${data.id}" and not "${ids.get(key)}"`);
    if (!news.length || TEXTS.every((name) => data[name] === field(name).value)) isOverwritten = false;
    // Two saves can go before the first answer, so the server finds a new row by its text here.
    const row = data.id ? rows.find(({ id }) => id === data.id)! : rows.find((row) => row.key === key)!;
    if (row.key !== key) fail(`a text of ${key} goes into ${row.key}`);
    TEXTS.forEach((name) => sent.add(data[name]));
    row.id ||= `${++lastId}`;
    row.ver++;
    for (const name of TEXTS) row[name] = isClean ? data[name].trim() : data[name];
    push(act);
    return true;
  };

  const end = new AbortController();
  events = attachEvents($("main"), { send, isOther, signal: end.signal });
  show({ ...current });
  let count = 0;
  /** While the page keeps a text of the row before, the user waits. */
  const settle = () => {
    if (TEXTS.some((name) => isMine(field(name).value) && !field(name).value.startsWith(`${page.key} `))) wait(1000);
  };
  const write = (name: Name) => () => {
    if (document.activeElement !== field(name)) leave(); // a message of the server can come here
    settle();
    const text = `${page.key} ${name} ${++count}${pick(3) ? "" : " "}`;
    log.push(`types "${text}"`);
    typed.set(`${page.key} ${name}`, text);
    touched.add(name);
    type(field(name), text);
    if (kind === "keyup") press(field(name), "a");
  };
  const steps: (() => void)[] = [
    write("title"),
    write("body"),
    write("title"),
    write("body"),
    () => wait([20, 60, 120][pick(3)]),
    () => {
      // The text stays the same, and with `keyup` a new act waits.
      if (!isMine((document.activeElement as HTMLInputElement).value ?? "")) return;
      log.push("an arrow key");
      press(document.activeElement!, "ArrowLeft");
    },
    () => {
      log.push("the server counts up the version");
      current.ver++;
      push();
    },
    () => {
      const name = TEXTS[pick(2)];
      if (!current.id) return; // nobody else can see a row without an id
      log.push(`a different person writes the ${name}`);
      typed.delete(`${current.key} ${name}`);
      current[name] = `${current.key} ${name} of Bob ${++count}`;
      current.ver++;
      push();
    },
    () => {
      log.push("the server shows a different row");
      current = add();
      push();
    },
    () => click($("[name=open]")),
    () => wait(500),
  ];
  for (let i = 0; i < 12 && !wrong; i++) {
    settle();
    steps[pick(steps.length)]();
  }
  wait(2000);
  for (const [key, text] of typed) {
    if (!sent.has(text)) fail(`"${text}" never went out: ${key}`);
  }
  end.abort();
  return wrong;
}

it(`${RUNS} forms: each text goes into its row, with what the page shows`, () => {
  for (let seed = FROM; seed < FROM + RUNS; seed++) {
    const wrong = play(seed);
    if (wrong) throw new Error(`Form ${seed}: ${wrong}`);
  }
});

/**
 * A list with a form in each row. The id and the version are in hidden fields, and a row shows a live number.
 * With a data-key, rows come, go, and move to the other list, and each row has an element of its own. A form
 * without one stays in its row here, and all else in the row can change.
 */
function playList(seed: number): string | undefined {
  const pick = random(seed);
  const kind = (["input", "keyup", "submit"] as const)[pick(3)];
  const hasKey = pick(2) === 0;
  const hasVersion = pick(2) === 0;
  const delay = [1, 60, 150, 300][pick(4)];
  document.body.innerHTML = `<main><ul data-key="todo"></ul><ul data-key="done"></ul></main>`;
  const log: string[] = [];
  let wrong: string | undefined;
  const fail = (text: string) => (wrong ??= `${text}\n${kind} data-key=${hasKey} version=${hasVersion} delay=${delay}\n${log.join("\n")}`);

  type ListRow = Row & { live: number; isDone: boolean };
  let rows: ListRow[] = [];
  let made = 0;
  let lastId = 0;
  const add = (isNew: boolean) => {
    const key = `r${made++}`;
    const text = (name: Name) => (isNew ? "" : `${key} ${name} of server`);
    rows.push({ key, id: isNew ? "" : `${++lastId}`, ver: 0, title: text("title"), body: text("body"), live: 0, isDone: false });
  };
  [false, false, pick(2) === 0].forEach(add);

  /** The element of each row, also after it went, and what it shows of the server. */
  const elements = new Map<string, HTMLElement>();
  const page = new Map<string, ListRow>();
  const keyOf = (el: Element) => [...elements].find(([, li]) => li.contains(el))![0];
  const at = (key: string, name: string) => elements.get(key)!.querySelector<HTMLInputElement>(`[name=${name}]`)!;
  const sent = new Set<string>();
  const answered = new Set<string>();
  const typed = new Map<string, string>();
  const open = new Set<Act>();
  const deleted: string[] = [];
  const clicked: string[] = [];
  const touched = new Set<string>();
  /** The other person wrote in a field that the user changed, so the save can have what the user saw. */
  const overwritten = new Set<string>();
  /** Something else than the pause sent the saves. */
  let isFlushed = false;
  const lastDraft = new Map<string, number>();
  const others = new Set<Element>();
  let events!: Events;
  const isMine = (text: string) => /^r\d+ \w+ \d/.test(text);

  const show = (next: ListRow[], act?: Act) => {
    const from = act && keyOf(act.element);
    if (act) TEXTS.forEach((name) => name in act.data && answered.add(act.data[name] as string));
    if (act) open.delete(act);
    others.clear();
    events.update(() => {
      for (const [key, li] of elements) if (!next.some((row) => row.key === key)) li.remove();
      for (const row of next) {
        const { key } = row;
        const isNew = !elements.has(key);
        if (isNew) {
          const li = document.createElement("li");
          if (hasKey) li.setAttribute("data-key", key);
          li.innerHTML = `<b></b>${FORMS[kind]}<input type="hidden" name="id"><input type="hidden" name="ver"><input name="title"><input name="body"></form><form name="delete" lvt-mod:debounce="100"><input type="hidden" name="id"><button>x</button></form>`;
          elements.set(key, li);
        }
        const li = elements.get(key)!;
        const list = document.querySelectorAll("ul")[row.isDone ? 1 : 0];
        if (li.parentElement !== list) list.append(li);
        if (isNew) events.scan(li);
        const before = page.get(key);
        page.set(key, row);
        li.querySelector("b")!.textContent = `${row.live}`;
        li.querySelectorAll<HTMLInputElement>("[name=id]").forEach((id) => (id.value = row.id));
        if (hasVersion) at(key, "ver").value = `${row.ver}`;
        for (const name of TEXTS) {
          const el = at(key, name);
          const isOwn = from === key && !!act && name in act.data;
          if (before && row[name] !== before[name] && !isOwn && ![...open].some((other) => keyOf(other.element) === key && other.data[name] === before[name])) others.add(el);
          if (others.has(el) && touched.has(`${key} ${name}`)) overwritten.add(key);
          if (el.value === row[name] || (isMine(el.value) && !answered.has(el.value) && el.value !== before?.[name])) continue;
          el.value = row[name];
          events.forget(el);
        }
      }
    });
    if (act) events.end(act.id, { success: true, errors: {} });
  };
  const push = (act?: Act) => {
    const next = rows.map((row) => ({ ...row }));
    setTimeout(() => {
      log.push(`   <- ${act ? `answer to ${act.id}` : "push"}: ${JSON.stringify(next.map((row) => Object.values(row).join("|")))}`);
      show(next, act);
    }, delay);
  };
  const send = (act: Act): boolean => {
    const data = act.data as Record<string, string>;
    const key = keyOf(act.element);
    const isThere = act.element.isConnected;
    log.push(`   -> ${act.id} ${act.action} ${JSON.stringify(data)} of ${key}${isThere ? "" : ", which is gone"}`);
    open.add(act);
    const row = rows.find((other) => other.key === key);
    if (data.id !== page.get(key)!.id) fail(`${act.action} of ${key} has the id "${data.id}" and not "${page.get(key)!.id}"`);
    if (act.action === "delete") {
      deleted.push(key);
      rows = rows.filter((other) => other !== row);
    } else {
      if (isThere && !overwritten.has(key)) {
        for (const name of ["ver", ...TEXTS]) if (data[name] !== at(key, name).value) fail(`${key} shows ${name}="${at(key, name).value}", and the save has "${data[name]}"`);
      }
      for (const name of TEXTS) if (isMine(data[name]) && !data[name].startsWith(`${key} `)) fail(`"${data[name]}" goes into ${key}`);
      if (!isFlushed && !overwritten.has(key) && performance.now() - (lastDraft.get(key) ?? -1000) < 100) fail("two saves in one pause");
      lastDraft.set(key, performance.now());
      isFlushed = false;
      TEXTS.forEach((name) => sent.add(data[name]));
      if (row) {
        row.id ||= `${++lastId}`;
        row.ver++;
        for (const name of TEXTS) row[name] = data[name].trim();
      }
    }
    push(act);
    return true;
  };

  const end = new AbortController();
  events = attachEvents($("main"), { send, isOther: (el) => others.has(el), signal: end.signal });
  show(rows.map((row) => ({ ...row })));
  let count = 0;
  /** A row that the page shows. The server can have it no more. */
  const any = () => {
    const keys = [...elements.keys()].filter((key) => elements.get(key)!.isConnected);
    return keys[pick(keys.length || 1)];
  };
  const write = () => {
    leave();
    const key = any();
    if (!key) return;
    const name = TEXTS[pick(2)];
    const text = `${key} ${name} ${++count}${pick(3) ? "" : " "}`;
    log.push(`types "${text}"`);
    typed.set(`${key} ${name}`, text);
    touched.add(`${key} ${name}`);
    type(at(key, name), text);
    if (kind === "keyup") press(at(key, name), "a");
  };
  const remove = () => {
    const key = any();
    if (!key) return;
    log.push(`clicks on delete of ${key}`);
    clicked.push(key);
    isFlushed = true;
    click(elements.get(key)!.querySelector("button")!);
  };
  /** The server changes one row that has an id. */
  const change = (name: string, by: (row: ListRow) => void) => () => {
    const row = rows[pick(rows.length || 1)];
    if (!row?.id) return;
    log.push(`${name} of ${row.key}`);
    by(row);
    push();
  };
  const steps = [
    write,
    write,
    write,
    write,
    remove,
    () => wait([20, 60, 120, 400][pick(4)]),
    change("a live number", (row) => row.live++),
    change("a new version", (row) => row.ver++),
    change("a different person writes in the title", (row) => {
      row.title = `${row.key} title of Bob ${++count}`;
      row.ver++;
      typed.delete(`${row.key} title`);
    }),
  ];
  if (hasKey) {
    steps.push(
      () => (add(pick(2) === 0), push()),
      change("a move to the other list", (row) => ((row.isDone = !row.isDone), row.ver++)),
      change("a different person deletes", (row) => (rows = rows.filter((other) => other !== row)))
    );
  }
  for (let i = 0; i < 12 && !wrong; i++) steps[pick(steps.length)]();
  leave();
  wait(2000);
  for (const [key, text] of typed) if (!sent.has(text)) fail(`"${text}" never went out: ${key}`);
  if (`${[...new Set(deleted)].sort()}` !== `${[...new Set(clicked)].sort()}`) fail(`the user deletes ${clicked}, and the act ${deleted}`);
  end.abort();
  return wrong;
}

it(`${RUNS} lists with a form in each row: each act has the id of its row`, () => {
  for (let seed = FROM; seed < FROM + RUNS; seed++) {
    const wrong = playList(seed);
    if (wrong) throw new Error(`List ${seed}: ${wrong}`);
  }
});
