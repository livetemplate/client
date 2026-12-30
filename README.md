# @livetemplate/client

TypeScript/JavaScript client library for LiveTemplate - reactive HTML over the wire.

📚 **Framework documentation:** **<https://livetemplate.fly.dev>** — guides, recipes, patterns catalog. The `/client` section of the docs site covers this package's browser API.

## Overview

The server sends tree-based HTML updates; this client applies them to the DOM. It changes the existing nodes rather than replacing them, keeps the static parts of the page cached, and carries actions and updates over a WebSocket.

## Features

- **Tree-based Updates**: Efficiently applies minimal JSON updates to the DOM
- **Static Structure Caching**: Client caches static HTML, receives only dynamic changes
- **DOM Morphing**: Changes only the elements that differ, and keeps all others with their text, focus and scroll position
- **WebSocket Transport**: Real-time bidirectional communication
- **Focus Management**: Preserves focus during updates
- **Form Lifecycle**: Automatic form state management
- **Event Delegation**: Efficient event handling, including HTML5 drag-and-drop with auto-serialized source/target keys (see [Drag-and-drop notes](#drag-and-drop-notes)).
- **Modal Management**: Built-in modal support
- **TypeScript**: Full type safety and IDE support

## Installation

### npm

```bash
npm install @livetemplate/client
```

### CDN

```html
<script src="https://cdn.jsdelivr.net/npm/@livetemplate/client@0.39.8/dist/livetemplate-client.browser.js"></script>
```

## Quick Start

### Browser (via CDN)

```html
<!DOCTYPE html>
<html>
<head>
    <script src="https://cdn.jsdelivr.net/npm/@livetemplate/client@0.39.8/dist/livetemplate-client.browser.js"></script>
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

The import starts nothing: your code calls `connect()`. The file for the script tag connects the first app of the page by itself. In a bundle, `import "@livetemplate/client/browser"` does the same.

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
    embedded?: boolean;            // The app is inside a page that is not its own (default: false)
}
```

### An app embedded in another page

A page can have a LiveTemplate app that is not the page itself, for example a widget in a docs page. Create the client with `embedded: true`:

```typescript
const client = new LiveTemplateClient({ wsUrl, liveUrl, embedded: true });
```

The client then changes nothing outside its element:

- The title, the attributes of `<html>` and `<body>`, and the address stay.
- The Back button and the part of the address behind `#` do nothing in the app.
- A link of the app with a new query, for example `?page=2`, shows in the app. The browser opens each other link.

If a user signs out in a different tab with `ctx.EndSession()`, a page of an app loads again. An embedded app only connects again, so the page around it stays.

### Debug mode

A page that starts the client automatically turns debug mode on with `data-lvt-debug` on `<body>` or on the LiveTemplate wrapper:

```html
<body {{if .lvt.DevMode}}data-lvt-debug{{end}}>
```

Only the value `"false"` keeps debug mode off. Any other value turns it on, including an empty one.

Debug mode turns on debug logs. It also checks for duplicate keys before each patch, so a page with many keyed elements patches more slowly. It prints a warning like this, and repeats it on each patch while the duplicate stays:

```
[LiveTemplate:Client] Duplicate key "a" on 2 elements (<li>, <li>). Each data-key, and each id, should be unique, or an element that moves can lose its state.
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
- `lvt-on:my-widget-change="Save"` sends the events of a custom element to the
  server. The client finds the event name in the page, and needs no registration.
- A low-level handler (`selectors` + `setup()`) declares the names it implements
  in `claims`, so the census below counts them as handled. Its `setup()` runs on
  every render that changes the DOM (and at connect with `runOnConnect: true`),
  so it must be safe to call again over elements it has already wired.
- Once the client has loaded, `window.lvtAttributes` only supports `push`; it is
  no longer an array.

**Elements that a script adds.** `lvt-on:*` works on such an element at once. The
other `lvt-*` attributes work after the next update of the page.

**Attributes that a script sets.** Two kinds do not work when your script sets them
on an element that is already in the page:

- `lvt-el:` with an event of the browser, such as `mouseenter`
- an attribute that you registered with `attribute`

Put them in the template, or add the listener in your script.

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
3. **DOM Morphing**: Client compares the page with the new HTML and changes only what differs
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
├── livetemplate-client.ts       # Main client
├── browser.ts                   # The file for the script tag
├── dom/                         # DOM utilities
│   ├── directives.ts
│   ├── event-delegation.ts
│   ├── focus.ts
│   ├── form-disabler.ts
│   ├── loading-indicator.ts
│   ├── observer-manager.ts
│   ├── open-state.ts
│   └── user-state.ts
├── state/                       # State management
│   ├── form-lifecycle-manager.ts
│   ├── tree-renderer.ts
│   └── user-edits.ts
├── transport/                   # Network layer
│   └── websocket.ts
├── utils/                       # Utilities
│   └── logger.ts
└── tests/                       # Test suite
```

### Running Tests

```bash
# Run all tests
npm test

# Run specific test
npm test -- focus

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
