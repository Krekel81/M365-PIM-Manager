/**
 * A value tests can hand to a component as a bindable or changing prop. Reads are tracked like any
 * $state, so the component updates when the test or the component changes it.
 */
export function reactive<T>(initial: T): { value: T } {
  let value = $state(initial);
  return {
    get value() {
      return value;
    },
    set value(next: T) {
      value = next;
    },
  };
}
