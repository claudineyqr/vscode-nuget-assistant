import * as net from 'node:net';
import * as path from 'node:path';
import * as ipaddr from 'ipaddr.js';
import { z } from 'zod';
import { normalizePathForComparison } from './fs-utils';

export interface ResolvedNetworkAddress {
  address: string;
  family: number;
}

const IDENTIFIER_LIST_PATTERN = /^[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*$/;
const PACKAGE_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const PACKAGE_VERSION_CORE_PATTERN = /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*)){0,3}$/;
const SENSITIVE_URL_PARAM_PATTERN = /token|password|secret|api[-_]?key|authorization/i;

export const packageIdSchema = z.string().max(100).regex(PACKAGE_ID_PATTERN);

export const packageVersionSchema = z.string().min(1).max(128).refine((value) => {
  const [withoutBuild, ...buildParts] = value.split('+');
  if (buildParts.length > 1 || (buildParts.length === 1 && !IDENTIFIER_LIST_PATTERN.test(buildParts[0]))) {
    return false;
  }
  const dashIndex = withoutBuild.indexOf('-');
  const core = dashIndex >= 0 ? withoutBuild.slice(0, dashIndex) : withoutBuild;
  const prerelease = dashIndex >= 0 ? withoutBuild.slice(dashIndex + 1) : undefined;
  if (prerelease !== undefined && !IDENTIFIER_LIST_PATTERN.test(prerelease)) {
    return false;
  }
  return PACKAGE_VERSION_CORE_PATTERN.test(core);
});

export const requestHeadersSchema = z
  .record(z.string(), z.string())
  .refine((headers) => Object.keys(headers).length <= 8)
  .refine((headers) =>
    Object.entries(headers).every(
      ([name, value]) => name.toLowerCase() === 'accept' && value.length <= 1024 && !/[\r\n]/.test(value)
    )
  );

export const nugetHttpRequestSchema = z.object({
  requestId: z.string().max(128),
  url: z.string().transform((value) => parseHttpUrl(value)).pipe(z.instanceof(URL)),
  sourceUrl: z.string(),
  headers: requestHeadersSchema,
});

export const installMessageSchema = z.object({
  packageId: packageIdSchema,
  packageVersion: packageVersionSchema,
  packageSourceUrl: z.string().refine((value) => parseHttpUrl(value) !== undefined),
  projectName: z.string().optional(),
  projectPaths: z.array(z.string()).optional(),
  operation: z.enum(['install', 'update']).optional(),
});

export const uninstallMessageSchema = z.object({
  packageId: packageIdSchema,
  projectName: z.string().optional(),
  projectPaths: z.array(z.string()).optional(),
});

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isValidPackageId(value: unknown): value is string {
  return packageIdSchema.safeParse(value).success;
}

export function isValidPackageVersion(value: unknown): value is string {
  return packageVersionSchema.safeParse(value).success;
}

export function parseHttpUrl(value: unknown): URL | undefined {
  if (
    typeof value !== 'string' || value.length === 0 || value.length > 4096 ||
    Array.from(value).some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 0x20 || codePoint === 0x7f;
    })
  ) {
    return undefined;
  }
  try {
    const url = new URL(value);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) {
      return undefined;
    }
    if (Array.from(url.searchParams.keys()).some((name) => SENSITIVE_URL_PARAM_PATTERN.test(name))) {
      return undefined;
    }
    return url;
  } catch {
    return undefined;
  }
}

export function parseRedirectUrl(location: string, baseUrl: URL): URL | undefined {
  try {
    const redirectUrl = new URL(location, baseUrl);
    if ((redirectUrl.protocol !== 'http:' && redirectUrl.protocol !== 'https:') || redirectUrl.username || redirectUrl.password) {
      return undefined;
    }
    return redirectUrl;
  } catch {
    return undefined;
  }
}

export function isValidRequestHeaders(value: unknown): value is Record<string, string> {
  return requestHeadersSchema.safeParse(value).success;
}

export function validateProjectTargets(selectedPaths: unknown, allowedPaths: string[]): string[] {
  const parsed = z.array(z.string().min(1).max(4096)).min(1).max(100).safeParse(selectedPaths);
  if (!parsed.success) {
    return [];
  }
  const allowed = new Set(allowedPaths.map(normalizePathForComparison));
  const resolved = parsed.data.map((candidate) => path.resolve(candidate));
  if (resolved.some((candidate) => !allowed.has(normalizePathForComparison(candidate)))) {
    return [];
  }
  return Array.from(new Set(resolved));
}

export function shouldSendSourceAuthorization(sourceUrl: URL, requestUrl: URL, authorizationAllowed: boolean): boolean {
  return authorizationAllowed && (sourceUrl.protocol === 'http:' || sourceUrl.protocol === 'https:') &&
    requestUrl.origin === sourceUrl.origin;
}

export function assertHttpCredentialsAllowed(
  requestUrl: URL,
  authorizationWillBeSent: boolean,
  allowInsecureHttpCredentials: boolean
): void {
  if (requestUrl.protocol === 'http:' && authorizationWillBeSent && !allowInsecureHttpCredentials) {
    throw new Error('HTTP requests with NuGet source credentials are disabled. Enable nuget-assistant.allowInsecureHttpCredentials to allow them.');
  }
}

export function redactPackageSourceCredentials<T extends { authorizationHeader?: string }>(sources: T[]): T[] {
  return sources.map((source) => ({ ...source, authorizationHeader: undefined }));
}

export function isPrivateNetworkAddress(address: string): boolean {
  if (!net.isIP(address) || !ipaddr.isValid(address)) {
    return true;
  }
  return ipaddr.process(address).range() !== 'unicast';
}

export function selectRequestAddress(addresses: ResolvedNetworkAddress[], sameOriginAsSource: boolean): ResolvedNetworkAddress | undefined {
  const usableAddresses = addresses.filter((item) => net.isIP(item.address) && !isPrivateNetworkAddress(item.address));
  if (!sameOriginAsSource && (usableAddresses.length === 0 || usableAddresses.length !== addresses.length)) {
    throw new Error('The NuGet source URL resolves to a local or private network address.');
  }
  return sameOriginAsSource ? addresses[0] : usableAddresses[0];
}

export function createPinnedAddressLookup(address: ResolvedNetworkAddress): net.LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [address]);
      return;
    }
    callback(null, address.address, address.family);
  };
}
