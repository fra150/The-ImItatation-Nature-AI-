'use strict';

async function getGeolocation(address) {
  if (typeof address !== 'string' || !address.trim()) throw new Error('Invalid address');
  const key = process.env.GOOGLE_MAPS_API_KEY?.trim();
  if (!key) throw new Error('Google Maps API key is not defined (set GOOGLE_MAPS_API_KEY)');

  const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
  url.searchParams.set('address', address.trim());
  url.searchParams.set('key', key);
  let data;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: 'error' });
    if (!response.ok) throw new Error();
    data = await response.json();
  } catch (error) {
    // Never propagate request URLs or provider messages containing credentials.
    const code = error?.cause?.code || error?.code;
    if (['ENOTFOUND', 'ECONNREFUSED'].includes(code) || error?.name === 'TimeoutError') {
      throw new Error('Failed to connect to Google Maps API');
    }
    throw new Error('Failed to get geolocation');
  }
  if (data?.status === 'ZERO_RESULTS') throw new Error('No results found');
  const location = data?.results?.[0]?.geometry?.location;
  if (data?.status !== 'OK' || !Number.isFinite(location?.lat) || !Number.isFinite(location?.lng)) {
    throw new Error('Failed to get geolocation');
  }
  return location;
}

module.exports = { getGeolocation };
