/**
 * Debounce function: delays execution until after a pause in calls
 */
export function debounce<T extends (...args: any[]) => any>(
  func: T,
  wait: number
): (...args: Parameters<T>) => void {
  let timeout: number | null = null;

  return function debounceWrapper(this: unknown, ...args: Parameters<T>) {
    const context = this;

    if (timeout !== null) {
      clearTimeout(timeout);
    }

    timeout = window.setTimeout(() => {
      func.apply(context, args);
    }, wait);
  };
}

/**
 * Throttle function: limits execution to at most once per time period.
 * The first call executes at once, and the calls in the period after it do nothing.
 * It reads the clock, because an open window.confirm() stops the timers of the page.
 */
export function throttle<T extends (...args: any[]) => any>(
  func: T,
  limit: number
): (...args: Parameters<T>) => void {
  let next = -Infinity;

  return function throttleWrapper(this: unknown, ...args: Parameters<T>) {
    if (performance.now() < next) return;
    func.apply(this, args);
    next = performance.now() + limit;
  };
}
