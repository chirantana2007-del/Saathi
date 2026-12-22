// src/shared/withTimeout.js (shared)
// INTERFACES.md section 9: a phone call must never go silent because of slow work.
// Resolves to fallbackValue if `promise` takes longer than `ms` or rejects.
export function withTimeout(promise, ms, fallbackValue) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallbackValue), ms);
  });
  return Promise.race([
    Promise.resolve(promise).catch(() => fallbackValue),
    timeout,
  ]).finally(() => clearTimeout(timer));
}
