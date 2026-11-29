export class State<T> {
  readonly #listeners = new Set<() => void>();

  constructor(private value: T) {}

  get = () => this.value;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  set(value: T) {
    this.value = value;
    for (const listener of this.#listeners) listener();
  }
}
