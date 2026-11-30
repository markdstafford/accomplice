export function checkDimension(dimension: number): number {
  if (!Number.isInteger(dimension) || dimension < 1 || dimension > 4096)
    throw new Error('Invalid embedding dimension');
  return dimension;
}

export function normalized(
  vector: ArrayLike<number>,
  dimension: number,
): Float32Array {
  checkDimension(dimension);
  if (vector.length !== dimension)
    throw new Error('Invalid embedding dimension');
  let scale = 0;
  for (let i = 0; i < dimension; i++)
    scale = Math.max(scale, Math.abs(vector[i]!));
  if (!Number.isFinite(scale) || scale === 0)
    throw new Error('Invalid embedding norm');
  const scaled = Float64Array.from(vector, (value) => value / scale);
  const norm = Math.sqrt(scaled.reduce((sum, value) => sum + value * value, 0));
  return Float32Array.from(scaled, (value) => value / norm);
}

export function requireNormalized(
  vector: Float32Array,
  dimension: number,
): void {
  checkDimension(dimension);
  if (!(vector instanceof Float32Array) || vector.length !== dimension)
    throw new Error('Invalid embedding dimension');
  let squares = 0;
  for (const value of vector) squares += value * value;
  if (!Number.isFinite(squares) || Math.abs(Math.sqrt(squares) - 1) > 1e-5)
    throw new Error('Expected a normalized embedding');
}
