import { z } from 'zod';
import { NuGetConfigSourceCredentialsUpdate, NuGetConfigSourceUpdate } from '../../shared/models/nuget-config';
import {
  isValidNuGetConfigCredentialValue,
  isValidNuGetConfigSourceName,
  isValidNuGetConfigSourceUrl,
} from '../../shared/utils/nuget-config-validation';
import { localize } from './localization';
import { normalizeSourceName } from './xml-utils';

export interface ExistingConfigContext {
  existingSourceNames: Set<string>;
  existingPasswordSources: Set<string>;
}

const rawCredentialsSchema = z.object({
  action: z.enum(['keep', 'replace', 'remove']),
  username: z.unknown().optional(),
  password: z.unknown().optional(),
});

const rawSourceUpdateSchema = z.object({
  name: z.unknown(),
  url: z.unknown(),
  enabled: z.boolean(),
  originalName: z.unknown().optional(),
  credentials: rawCredentialsSchema.optional(),
});

const rawUpdatesArraySchema = z.array(rawSourceUpdateSchema).max(500);

export function validateNuGetConfigUpdates(
  updates: unknown,
  context: ExistingConfigContext
): NuGetConfigSourceUpdate[] {
  const parsed = rawUpdatesArraySchema.safeParse(updates);
  if (!parsed.success) {
    throw new Error(localize('error.nugetConfigInvalidData'));
  }

  const seenNames = new Set<string>();
  return parsed.data.map((item) => {
    const name = readTrimmedString(item.name);
    const url = readTrimmedString(item.url);
    if (!isValidNuGetConfigSourceName(name)) {
      throw new Error(localize('error.nugetConfigSourceName', name));
    }
    if (!isValidNuGetConfigSourceUrl(url)) {
      throw new Error(localize('error.nugetConfigSourceUrl', name));
    }

    const normalizedName = normalizeSourceName(name);
    if (seenNames.has(normalizedName)) {
      throw new Error(localize('error.nugetConfigDuplicateSource', name));
    }
    seenNames.add(normalizedName);

    const originalName = validateOriginalName(item.originalName, context.existingSourceNames);
    const credentials = validateCredentials(item.credentials, name, originalName, normalizedName, context.existingPasswordSources);

    return { name, url, enabled: item.enabled, originalName, credentials };
  });
}

function validateOriginalName(value: unknown, existingSourceNames: Set<string>): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const candidate = readTrimmedString(value);
  if (!isValidNuGetConfigSourceName(candidate)) {
    throw new Error(localize('error.nugetConfigSourceName', candidate));
  }
  if (!existingSourceNames.has(normalizeSourceName(candidate))) {
    throw new Error(localize('error.nugetConfigOriginalSourceNotFound', candidate));
  }
  return candidate;
}

function validateCredentials(
  raw: z.infer<typeof rawCredentialsSchema> | undefined,
  name: string,
  originalName: string | undefined,
  normalizedName: string,
  existingPasswordSources: Set<string>
): NuGetConfigSourceCredentialsUpdate | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (
    (raw.username !== undefined && !isValidNuGetConfigCredentialValue(raw.username)) ||
    (raw.password !== undefined && !isValidNuGetConfigCredentialValue(raw.password))
  ) {
    throw new Error(localize('error.nugetConfigCredentials', name));
  }
  if (raw.action !== 'replace') {
    return { action: raw.action };
  }

  const username = readTrimmedString(raw.username);
  if (!username) {
    throw new Error(localize('error.nugetConfigCredentials', name));
  }
  const password = typeof raw.password === 'string' && raw.password.length > 0 ? raw.password : undefined;
  const hasExistingPassword =
    existingPasswordSources.has(normalizeSourceName(originalName ?? name)) ||
    existingPasswordSources.has(normalizedName);
  if (password === undefined && !hasExistingPassword) {
    throw new Error(localize('error.nugetConfigCredentials', name));
  }

  return { action: 'replace', username, password };
}

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
