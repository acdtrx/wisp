/**
 * Outbound module facade: the one home of outbound HTTP, and nothing else.
 * `ssrfSafeFetch` takes every URL from user input or a public source, and
 * `fetchOperatorEndpoint` the OIDC issuer alone, which may be on the LAN
 * (docs/specs/IMAGE-LIBRARY.md, SSRF protection). What speaks a remote API
 * through them lives with its own subject.
 */
export {
  isPrivateIPv4,
  isPrivateIPv6,
  isAllowedUrl,
  ssrfSafeFetch,
} from './ssrfSafeFetch.js';

export { fetchOperatorEndpoint } from './operatorEndpoint.js';
