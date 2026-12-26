/** jsdom has no popovers. For the client, each element in this set is an open one. */
export const openPopovers = new Set<Element>();

const { matches } = Element.prototype;
Element.prototype.matches = function (selector: string): boolean {
  return selector === ":popover-open" ? openPopovers.has(this) : matches.call(this, selector);
};
