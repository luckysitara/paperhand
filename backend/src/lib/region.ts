import { config } from '../config.js';

/**
 * Jupiter blocks US and South Korean IPs, but it sees our server's IP, not the player's.
 * So the player's country has to be checked here, from a header your edge/CDN sets
 * (e.g. Cloudflare CF-IPCountry). A missing header fails closed for live mode.
 */
export function regionFromHeaders(headers: Record<string, string | string[] | undefined>) {
  const raw = headers[config.countryHeader];
  const country = (Array.isArray(raw) ? raw[0] : raw)?.trim().toUpperCase() || null;
  const known = !!country && country !== 'XX' && country !== 'T1';
  return { country, liveAllowed: known && !config.blockedCountries.includes(country!) };
}

export function countryBlocked(country: string | null | undefined): boolean {
  return !country || config.blockedCountries.includes(country.toUpperCase());
}
