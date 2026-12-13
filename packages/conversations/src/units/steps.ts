/** The writer uses the same recurrence in its existing synchronous scope.
 * A cold Browse reader only advances it between transport work checks. */
export function complete<T>(steps: Generator<void, T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

export function* sortSteps<T>(
  input: T[],
  compare: (a: T, b: T) => number,
  paced: boolean,
): Generator<void, T[]> {
  if (!paced) return input.sort(compare);
  let ordered = input;
  let merged: T[] = [];
  for (let width = 1; width < ordered.length; width *= 2) {
    let out = 0;
    for (let at = 0; at < ordered.length; at += 2 * width) {
      let left = at;
      const mid = Math.min(at + width, ordered.length);
      let right = mid;
      const end = Math.min(mid + width, ordered.length);
      while (left < mid || right < end) {
        merged[out++] =
          right === end ||
          (left < mid && compare(ordered[left]!, ordered[right]!) <= 0)
            ? ordered[left++]!
            : ordered[right++]!;
        if ((out & 127) === 0) yield;
      }
    }
    [ordered, merged] = [merged, ordered];
    yield;
  }
  return ordered;
}
