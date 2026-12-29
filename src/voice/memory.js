// Production and local integration use SQLite. Tests and demos can opt into fixtures.
export function memory() {
  return process.env.USE_MOCK_MEMORY === 'true'
    ? import('../memory/mock.js')
    : import('../memory/index.js');
}
