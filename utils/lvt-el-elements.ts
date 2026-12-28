let expression: XPathExpression | undefined;

/**
 * An element and those inside it, but only the ones that have an lvt-el: attribute.
 * CSS has no selector for the start of an attribute name. XPath has one, and then
 * the script reads no other element. This matters for a long page: after a script
 * has read a property of each <form> in it, Chrome inserts and moves elements slowly.
 */
export function lvtElElements(root: Document | Element): Element[] {
  // Made one time, because one update can call this for each of 10,000 rows.
  expression ??= document.createExpression(
    'descendant-or-self::*[@*[starts-with(name(), "lvt-el:")]]'
  );
  const found = expression.evaluate(root, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE);
  return Array.from({ length: found.snapshotLength }, (_, i) => found.snapshotItem(i) as Element);
}
