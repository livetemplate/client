import morphdom from "morphdom";

/** Rows in a container that stay as they are: from `first` to `last`. */
export interface LiveSegment {
  first: ChildNode;
  last: ChildNode;
}

/**
 * Bring a container's children to the state of `parent`'s, except for the
 * segments of live rows. `parent` has a placeholder where each segment goes.
 *
 * morphdom can't do this: it has no way to leave a run of siblings alone, and
 * when the number of elements before the rows changes, it moves the rows. Here
 * the rows are never moved, so focus inside them stays. Each pair of other
 * children still goes through morphdom, with the caller's callbacks.
 *
 * `fixed` gives children that must pair up whatever their position.
 */
export function morphAround(
  container: Element,
  parent: Element,
  segments: Map<Node, LiveSegment>,
  fixed: Map<Node, ChildNode>,
  options: any
): void {
  const ends = new Map<Node, LiveSegment>();
  segments.forEach((segment) => ends.set(segment.first, segment));
  const gaps: ChildNode[][] = [[]];
  for (let n = container.firstChild; n; n = n.nextSibling) {
    const segment = ends.get(n);
    if (segment) {
      n = segment.last;
      gaps.push([]);
    } else {
      gaps[gaps.length - 1].push(n);
    }
  }

  // Pair each new child with a live one: by key anywhere in the container, or
  // without a key, with the next one of its kind in the same gap.
  const unused = new Set<ChildNode>(gaps.flat());
  const pairs = new Map<Node, ChildNode>();
  const pair = (to: Node, from: ChildNode) => {
    pairs.set(to, from);
    unused.delete(from);
  };
  fixed.forEach((from, to) => {
    if (from.nodeName === to.nodeName && unused.has(from)) pair(to, from);
  });
  const byKey = new Map<string, ChildNode>();
  for (const n of unused) {
    const key = options.getNodeKey(n);
    if (key && !byKey.has(key)) byKey.set(key, n);
  }
  const children = Array.from(parent.childNodes);
  let gap = 0;
  let next = 0;
  for (const to of children) {
    if (segments.has(to)) {
      gap++;
      next = 0;
      continue;
    }
    if (pairs.has(to)) {
      const at = gaps[gap]?.indexOf(pairs.get(to)!) ?? -1;
      if (at >= next) next = at + 1;
      continue;
    }
    const key = options.getNodeKey(to);
    if (key) {
      const from = byKey.get(key);
      if (from && unused.has(from) && from.nodeName === to.nodeName) pair(to, from);
      continue;
    }
    const live = gaps[gap] ?? [];
    for (let i = next; i < live.length; i++) {
      const from = live[i];
      if (from.nodeName === to.nodeName && unused.has(from) && !options.getNodeKey(from)) {
        pair(to, from);
        next = i + 1;
        break;
      }
    }
  }

  for (const n of unused) {
    options.onBeforeNodeDiscarded(n);
    n.remove();
  }

  let cursor: ChildNode | null = null;
  const follow = (first: ChildNode, last: ChildNode) => {
    const after: ChildNode | null = cursor ? cursor.nextSibling : container.firstChild;
    if (first !== after) {
      if (first === last) {
        container.insertBefore(first, after);
      } else {
        const range = document.createRange();
        range.setStartBefore(first);
        range.setEndAfter(last);
        container.insertBefore(range.extractContents(), after);
      }
    }
    cursor = last;
  };
  for (const to of children) {
    const segment = segments.get(to);
    if (segment) {
      follow(segment.first, segment.last);
      continue;
    }
    const from = pairs.get(to);
    if (from) {
      follow(from, from);
      if (from.nodeType === Node.ELEMENT_NODE) {
        morphdom(from, to, { ...options, childrenOnly: false });
      } else if (from.nodeValue !== to.nodeValue) {
        from.nodeValue = to.nodeValue;
      }
    } else {
      follow(to, to);
      options.onNodeAdded(to);
      if (to.nodeType === Node.ELEMENT_NODE) {
        (to as Element).querySelectorAll("*").forEach((el) => options.onNodeAdded(el));
      }
    }
  }
}
