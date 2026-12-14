const { getGeolocation } = require('../src/services/googlemapsService');

const originalKey = process.env.GOOGLE_MAPS_API_KEY;
beforeEach(() => {
  process.env.GOOGLE_MAPS_API_KEY = 'test-key';
  jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected request'));
});
afterEach(() => {
  jest.restoreAllMocks();
  if (originalKey === undefined) delete process.env.GOOGLE_MAPS_API_KEY;
  else process.env.GOOGLE_MAPS_API_KEY = originalKey;
});

test('encodes the address and accepts zero coordinates', async () => {
  const location = { lat: 0, lng: 0 };
  fetch.mockResolvedValue({ ok: true, json: async () => ({ status: 'OK', results: [{ geometry: { location } }] }) });
  await expect(getGeolocation(' A & B ')).resolves.toEqual(location);
  const [url] = fetch.mock.calls[0];
  expect(url.searchParams.get('address')).toBe('A & B');
  expect(url.searchParams.get('key')).toBe('test-key');
});

test('missing configuration and blank addresses never trigger requests', async () => {
  delete process.env.GOOGLE_MAPS_API_KEY;
  await expect(getGeolocation(' ')).rejects.toThrow('Invalid address');
  await expect(getGeolocation('Roma')).rejects.toThrow('API key');
  expect(fetch).not.toHaveBeenCalled();
});

test('distinguishes no matches from provider errors without leaking credentials', async () => {
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'ZERO_RESULTS' }) })
    .mockRejectedValueOnce(new Error('request with test-key'));
  await expect(getGeolocation('A')).rejects.toThrow('No results found');
  await expect(getGeolocation('B')).rejects.toThrow(/^Failed to get geolocation$/);
});
