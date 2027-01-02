# @livetemplate/client

TypeScript/JavaScript client library for LiveTemplate - reactive HTML over the wire.

📚 **Framework documentation:** **<https://livetemplate.fly.dev>** — guides, recipes, patterns catalog. The `/client` section of the docs site covers this package's browser API.

## Overview

The server sends tree-based HTML updates; this client applies them to the DOM. It morphs the existing nodes rather than replacing them, keeps the static parts of the page cached, and carries actions and updates over a WebSocket.

## Features

- **Tree-based Updates**: Efficiently applies minimal JSON updates to the DOM
- **Static Structure Caching**: Client caches static HTML, receives only dynamic changes
- **DOM Morphing**: Uses morphdom for efficient, minimal DOM updates
- **WebSocket Transport**: Real-time bidirectional communication
- **Focus Management**: Preserves focus during updates
- **Form Lifecycle**: Automatic form state management
- **Event Delegation**: Efficient event handling, including HTML5 drag-and-drop with auto-serialized source/target keys (see [Drag-and-drop notes](#drag-and-drop-notes)).
- **Modal Management**: Built-in modal support
- **TypeScript**: Full type safety and IDE support

## Installation

### npm

Node.js 20.19+, 22.13+, or 23.5+ is required.

```bash
npm install @livetemplate/client
```

### CDN

```html
<script src="https://cdn.jsdelivr.net/npm/@livetemplate/client@0.39.10/dist/livetemplate-client.browser.js"></script>
```

## Quick Start

### Browser (via CDN)

```html
<!DOCTYPE html>
<html>
<head>
    <script src="https://cdn.jsdelivr.net/npm/@livetemplate/client@0.39.10/dist/livetemplate-client.browser.js"></script>
</head>
<body>
    <div id="app"></div>
    <script>
        const client = new LiveTemplateClient.LiveTemplateClient({
            targetSelector: "#app",
            wsUrl: "ws://localhost:8080/ws",
            httpUrl: "http://localhost:8080"
        });

        client.connect();
    </script>
</body>
</html>
```

### TypeScript/ES Modules

```typescript
import { LiveTemplateClient } from "@livetemplate/client";

const client = new LiveTemplateClient({
    targetSelector: "#app",
    wsUrl: "ws://localhost:8080/ws",
    httpUrl: "http://localhost:8080"
});

client.connect();
```

## Configuration Options

```typescript
interface LiveTemplateClientOptions {
    wsUrl?: string;                // WebSocket URL
    liveUrl?: string;              // URL for the live connection (default: the page's path and query)
    autoReconnect?: boolean;       // Reconnect after the socket closes (default: false)
    reconnectDelay?: number;       // Delay before a reconnect, in ms (default: 1000)
    onConnect?: () => void;
    onDisconnect?: () => void;
    onError?: (error: Event) => void;
    logLevel?: LogLevel;           // "silent", "error", "warn", "info" or "debug"
    debug?: boolean;               // Same as logLevel "debug"
    logger?: Logger;
    updateDocumentTitle?: boolean; // May the client change document.title (default: true)
}
```

### An app embedded in another page

A page can embed a LiveTemplate app that is not the page itself, for example a widget in a docs page. Create the client with `updateDocumentTitle: false`, so the host page keeps its own title:

```typescript
const client = new LiveTemplateClient({ wsUrl, liveUrl, updateDocumentTitle: false });
```

The client then never changes `document.title`, neither for a live `<title>` in an update nor after a link navigation.

### Debug mode

A page that starts the client automatically turns debug mode on with `data-lvt-debug` on `<body>` or on the LiveTemplate wrapper:

```html
<body {{if .lvt.DevMode}}data-lvt-debug{{end}}>
```

Only the value `"false"` keeps debug mode off. Any other value turns it on, including an empty one.

Debug mode turns on debug logs. It also checks for duplicate keys before each patch, so a page with many keyed elements patches more slowly. It prints a warning like this, and repeats it on each patch while the duplicate stays:

```
[LiveTemplate:Client] Duplicate key "a" on 2 elements (<li>, <li>). Each data-key / data-lvt-key must be unique, or a patch can leave a stale element on the page.
```

## API

### Client Methods

```typescript
// Connect to server
client.connect(): void

// Disconnect from server
client.disconnect(): void
```

### Events

The client emits events you can listen to:

```typescript
// Connection established
window.addEventListener("livetemplate:connected", (e) => {
    console.log("Connected to server");
});

// Connection closed
window.addEventListener("livetemplate:disconnected", (e) => {
    console.log("Disconnected from server");
});

// Update received
window.addEventListener("livetemplate:update", (e) => {
    console.log("Received update:", e.detail);
});
```

### Attribute handlers

Add your own `lvt-*` attribute without forking the client. Push the handler onto
`window.lvtAttributes`, which works in any load order. An inline `<script>`
ignores `defer`, so it runs *before* the deferred client; the client registers
whatever was queued when it loads.

```html
<button lvt-x:copy="{{.ShareURL}}">Copy link</button>
<script src="{{ lvtClientScriptURL }}" defer></script>
<script>
  (window.lvtAttributes ||= []).push({
    attribute: "lvt-x:copy",
    onElementAdded(el, ctx) {
      el.addEventListener("click", () => navigator.clipboard.writeText(ctx.value), {
        signal: ctx.signal,
      });
    },
  });
</script>
```

`ctx.signal` aborts when the element stops being armed: the server removes or
empties the attribute, or the element leaves the page. Pass it to anything
`onElementAdded` wires up, and the wiring is undone for you. Without it the
button keeps copying after the server disarms it, and gets a second listener
when the attribute comes back. `ctx.value` is read at click time, so it is
always the current value.

Code that runs after the client (a deferred bundle, an ES module import) can call
`LiveTemplateClient.registerAttribute(handler)` directly instead. Either way, a
handler registered before the client connects runs over the server-rendered page
at connect, and one registered later runs against the live DOM immediately.

- `needsServerChannel: true` gives the handler `ctx.send({ action, data })`.
- `delegatedEvents: ["my-widget-change"]` makes `lvt-on:my-widget-change="Save"`
  reach the server. Event types must be lowercase, and the event must bubble.
- A low-level handler (`selectors` + `setup()`) declares the names it implements
  in `claims`, so the census below counts them as handled. Its `setup()` runs on
  every render that changes the DOM (and at connect with `runOnConnect: true`),
  so it must be safe to call again over elements it has already wired.
- Once the client has loaded, `window.lvtAttributes` only supports `push`; it is
  no longer an array.

**Attribute census.** The server tells the client every `lvt-*` attribute the
template uses. After the window `load` event, the client warns once for each
name nothing claims. That attribute does nothing, usually because the script
that registers it didn't load, or because of a typo. A handler registered after
`load` (a lazily imported chunk, say) is reported even though it arrives later.

**Stability.** The handler interface (`AttributeHandler` and its context types)
is public API under semver:

- **Minor release:** may add *optional* members.
- **Any release:** the context types the client constructs and hands to your
  callbacks (`ElementContext`, `SetupContext`) may gain members. Only a test stub
  builds one; type those as `Partial<ElementContext>` and cast.
- **Major release:** needed to remove or rename a member, add a required one,
  change a callback's arguments, or change when a callback fires.
- **Deprecation:** a member being removed logs a deprecation warning for at least
  one minor release first.

### Compile attributes for static pages

```html
<button lvt-x:copy="/docs/getting-started">Copy link</button>
<script defer src="/assets/app.js"></script>
```

```js
// client/attributes/copy.js
export default {
  attribute: "lvt-x:copy",
  onElementAdded(element, ctx) {
    element.addEventListener("click", () => {
      void navigator.clipboard.writeText(ctx.value);
    }, { signal: ctx.signal });
  },
};
```

Use compile-time client-only attributes when a static page needs behavior without loading the LiveTemplate browser client. The compiler bundles the used handlers into a plain JavaScript IIFE. It adds no attribute registry, browser client, WebSocket, fetch, or server channel.

The compiler requires Node.js 20.19+, 22.13+, or 23.5+. The browser client and CDN bundle do not have this Node requirement.

Load the generated file with `defer` or at the end of `<body>`. It initializes when evaluated; it does not wait for `DOMContentLoaded`.

The scanner reads actual HTML attributes in full documents and fragment partials. It ignores prose, attribute values, comments, script and style contents, entity-escaped examples, and inert `<template>` contents. Go actions between tags and in quoted values are supported, including comment trim markers. Ordinary expressions in raw text are ignored when they cannot complete a closing-tag fragment. Actions in tag or attribute names, unquoted values, conditional quoted values, HTML comments, and ambiguous positions between attributes are rejected instead of being guessed. Only literal markers are compiled; markup emitted by Go actions is outside this scanner's contract. Conditional branches are scanned as a union, so every possible marker needs a manifest entry; the rendered snapshot decides which handlers initialize. Attribute names follow HTML case folding: `LVT-X:COPY` and `lvt-x:Copy` both address the manifest name `lvt-x:copy`.

```json
{
  "template": "templates/index.tmpl",
  "output": "static/app.js",
  "attributes": [
    {
      "name": "lvt-x:copy",
      "module": "./attributes/copy.js",
      "kind": "element"
    }
  ]
}
```

Install the package and esbuild, then compile the bundle:

```bash
npm install --save-dev @livetemplate/client esbuild
npx lvt-compile-attributes --root .
```

The default manifest path is `client/attributes.json`. Module paths resolve relative to that manifest. Template and output paths resolve relative to `--root`. The manifest is trusted build input; these paths are not sandboxed and may reference files outside the root. Handler dependency graphs must produce only the configured JavaScript file; CSS or other additional esbuild outputs are rejected rather than discarded.

`ctx.value` reads the element's current attribute value. `ctx.signal` covers the static page lifetime, including back/forward-cache restores. Static handlers arm by attribute presence in the rendered document when the bundle evaluates, including an empty value. Page handlers also run only when their marker is present. The bundle snapshots every marker's elements before directly requiring handler modules. Empty snapshots skip that handler's require and initialization, and later handlers use the same snapshot, so one handler cannot arm another. Shared imports should be side-effect-free because an active handler can initialize them. Static handlers do not receive server renders, dynamic disarming, later DOM insertions, or `ctx.send`; use the runtime handlers above when those are needed. Runtime handlers instead require a non-empty value.

A page can use runtime and compile-time handlers for different names. List runtime-owned names in `exclude` so the static compiler leaves them alone:

```json
{
  "exclude": ["lvt-x:runtime-copy"],
  "attributes": [
    {
      "name": "lvt-x:static-copy",
      "module": "./attributes/static-copy.js",
      "kind": "element"
    }
  ]
}
```

Do not register the same name in both systems. The runtime attribute census only sees runtime registrations, so it can report a static-only name as unclaimed when both clients are loaded.

Page handlers run once when their marker is present and can coordinate several elements. Use `after` when one handler must initialize before another. Independent attributes keep their manifest order, and dependency cycles are rejected.

```json
{
  "attributes": [
    {
      "name": "lvt-x:counter",
      "module": "./attributes/counter.js",
      "kind": "page"
    },
    {
      "name": "lvt-x:copy",
      "module": "./attributes/copy.js",
      "kind": "element",
      "after": ["lvt-x:counter"]
    }
  ]
}
```

```js
// client/attributes/counter.js
export default {
  attribute: "lvt-x:counter",
  setup({ root, signal }) {
    root.addEventListener("click", (event) => {
      // Handle clicks for the whole static page.
    }, { signal });
  },
};
```

The compiler rejects unknown or malformed attributes and missing dependencies. An optional `notice` sets the comments above the generated file. It must contain only JavaScript comments, such as `/* Generated by my build. */` or `// Generated by my build`; executable text is rejected before anything is written. A strict-mode directive is always included. The CLI also accepts `--notice`.

A template with no compile-time markers fails by default instead of replacing an existing bundle. Set `allowEmpty: true` in the manifest or pass `allowEmpty: true` to the Node API when an empty IIFE is intentional.

Check that the checked-in bundle matches a fresh compilation in CI. Compilation and `--check` preserve equivalent LF/CRLF files. Other differences are written during compilation and reported as stale by `--check`. Changed files are replaced atomically. Use the same locked esbuild version for generation and checking because its emission can change between releases:

```bash
npx lvt-compile-attributes --root . --check
```

The Node API provides the same operation:

```ts
import { compileAttributes } from "@livetemplate/client/dist/compiler/compile-attributes.js";

export async function build(): Promise<void> {
  await compileAttributes({
    rootDir: ".",
    manifestPath: "client/attributes.json",
    check: true,
  });
}
```

DOM-enabled handler modules can import their contracts separately:

```ts
import type { ClientOnlyElementHandler } from "@livetemplate/client/dist/compiler/handler-types.js";
```

The Node API entry does not require DOM type libraries.

### Drag-and-drop notes

The client supports six native HTML5 drag events as `lvt-on:*` bindings: `dragstart`, `dragover`, `drop`, `dragend`, `dragenter`, `dragleave`. On `drop`, the action message includes `dragSourceKey` (the dragged item's `data-key`) and `dragTargetKey` (the drop target's `data-key`).

- **Trust boundary**: `dragSourceKey` is only emitted when the drag originated in this app (carried via the custom `application/x-lvt-key` MIME). Cross-app drags produce no `dragSourceKey`, and the key is never written to `text/plain` so it cannot leak to external drop targets (URL bar, text editors, other apps).
- **Bubble noise**: `dragenter`/`dragleave` use `relatedTarget` to suppress events when the pointer is just crossing into or out of a descendant of the same element. Handlers fire only on real boundary crossings.
- **Marker pattern**: any drag binding with an empty action (`lvt-on:drop=""`, `lvt-on:dragover=""`, etc.) runs the spec-mandated side-effects without sending a WS message — useful when only `drop` needs server handling.
- **Throttle dragover**: `dragover` fires at ~60 Hz. Add `lvt-mod:throttle="100"` (or higher) to any `dragover` handler bound to a real action, or use the marker pattern.
- **v1 limitation**: `effectAllowed` and `dropEffect` are hardcoded to `"move"`. Copy/link drag semantics are not yet configurable.

## How it works

1. **Initial Render**: Client fetches full HTML from server, caches static structure
2. **Updates**: Server sends only changed dynamic values as tree updates
3. **DOM Morphing**: Client applies updates using morphdom for minimal DOM changes
4. **Caching**: Static HTML structure is cached, never re-transmitted

This results in **~75% reduction** in update payload sizes compared to full HTML updates.

## Development

### Setup

```bash
# Clone repository
git clone https://github.com/livetemplate/client.git
cd client

# Install dependencies
npm install

# Run tests
npm test

# Build
npm run build
```

### Project Structure

```
client/
├── livetemplate-client.ts       # Main browser client
├── compiler/                    # Node-only attribute compiler and CLI
├── dom/                         # DOM utilities
│   ├── directives.ts
│   ├── event-delegation.ts
│   ├── focus-manager.ts
│   ├── form-disabler.ts
│   ├── loading-indicator.ts
│   ├── modal-manager.ts
│   └── observer-manager.ts
├── state/                       # State management
│   ├── form-lifecycle-manager.ts
│   └── tree-renderer.ts
├── transport/                   # Network layer
│   └── websocket.ts
├── utils/                       # Utilities
│   ├── logger.ts
│   ├── rate-limit.ts
│   └── testing.ts
└── tests/                       # Test suite
```

### Running Tests

```bash
# Run all tests
npm test

# Run specific test
npm test -- focus-manager

# Run with coverage
npm test -- --coverage
```

### Building

```bash
# Build TypeScript and browser bundle
npm run build

# Build browser bundle only
npm run build:browser

# Clean build artifacts
npm run clean
```

## Related Projects

- **[LiveTemplate Core](https://github.com/livetemplate/livetemplate)** - Go library for server-side rendering
- **[LVT CLI](https://github.com/livetemplate/lvt)** - Code generator and development server
- **[Examples](https://github.com/livetemplate/examples)** - Example applications

## Version Synchronization

This client library follows the LiveTemplate core library's major.minor version. For example:

- Core: `v0.1.5` → Client: `v0.1.x` (any patch version)
- Core: `v0.2.0` → Client: `v0.2.0` (must match major.minor)

Patch versions are independent and can be incremented for client-specific fixes.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development guidelines.

## License

MIT License - see [LICENSE](LICENSE) for details.

## Support

- **Issues**: [GitHub Issues](https://github.com/livetemplate/client/issues)
- **Discussions**: [GitHub Discussions](https://github.com/livetemplate/client/discussions)
- **Documentation**: [LiveTemplate Docs](https://github.com/livetemplate/livetemplate)
