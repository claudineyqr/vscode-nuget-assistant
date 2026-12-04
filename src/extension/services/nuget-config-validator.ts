import {
  NuGetConfigCredentialAction,
  NuGetConfigSourceCredentialsUpdate,
  NuGetConfigSourceUpdate,
} from '../../shared/models/nuget-config';
import {
  isValidNuGetConfigCredentialValue,
  isValidNuGetConfigSourceName,
  isValidNuGetConfigSourceUrl,
} from '../../shared/utils/nuget-config-validation';
import { localize } from './localization';
import { isRecord } from './security-validation';
import { normalizeSourceName } from './xml-utils';

export interface ExistingConfigContext {
  existingSourceNames: Set<string>;
  existingPasswordSources: Set<string>;
}

export function validateNuGetConfigUpdates(
  updates: unknown,
  context: ExistingConfigContext
): NuGetConfigSourceUpdate[] {
  if (!Array.isArray(updates) || updates.length > 500) {
    throw new Error(localize('error.nugetConfigInvalidData'));
  }

  const seenNames = new Set<string>();
  return updates.map((value) => validateSourceUpdate(value, context, seenNames));
}

function validateSourceUpdate(
  value: unknown,
  context: ExistingConfigContext,
  seenNames: Set<string>
): NuGetConfigSourceUpdate {
  if (!isRecord(value)) {
    throw new Error(localize('error.nugetConfigInvalidData'));
  }

  const name = readTrimmedString(value['name']);
  const url = readTrimmedString(value['url']);
  const enabled = value['enabled'];
  if (!isValidNuGetConfigSourceName(name)) {
    throw new Error(localize('error.nugetConfigSourceName', name));
  }
  if (!isValidNuGetConfigSourceUrl(url)) {
    throw new Error(localize('error.nugetConfigSourceUrl', name));
  }
  if (typeof enabled !== 'boolean') {
    throw new Error(localize('error.nugetConfigInvalidData'));
  }

  const normalizedName = normalizeSourceName(name);
  if (seenNames.has(normalizedName)) {
    throw new Error(localize('error.nugetConfigDuplicateSource', name));
  }
  seenNames.add(normalizedName);

  const originalName = validateOriginalSourceName(value['originalName'], context.existingSourceNames);
  const credentials = validateSourceCredentials(value['credentials'], name, originalName, normalizedName, context.existingPasswordSources);

  return { name, url, enabled, originalName, credentials };
}

function validateOriginalSourceName(value: unknown, existingSourceNames: Set<string>): string | undefined {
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

function validateSourceCredentials(
  credentialsValue: unknown,
  name: string,
  originalName: string | undefined,
  normalizedName: string,
  existingPasswordSources: Set<string>
): NuGetConfigSourceCredentialsUpdate | undefined {
  if (credentialsValue === undefined) {
    return undefined;
  }
  if (!isRecord(credentialsValue)) {
    throw new Error(localize('error.nugetConfigInvalidData'));
  }

  const action = credentialsValue['action'];
  if (!isCredentialAction(action)) {
    throw new Error(localize('error.nugetConfigInvalidData'));
  }

  const usernameValue = credentialsValue['username'];
  const passwordValue = credentialsValue['password'];
  if (
    (usernameValue !== undefined && !isValidNuGetConfigCredentialValue(usernameValue)) ||
    (passwordValue !== undefined && !isValidNuGetConfigCredentialValue(passwordValue))
  ) {
    throw new Error(localize('error.nugetConfigCredentials', name));
  }

  if (action !== 'replace') {
    return { action };
  }

  const username = readTrimmedString(usernameValue);
  if (!username) {
    throw new Error(localize('error.nugetConfigCredentials', name));
  }

  const password = typeof passwordValue === 'string' && passwordValue.length > 0 ? passwordValue : undefined;
  const hasExistingPassword =
    existingPasswordSources.has(normalizeSourceName(originalName ?? name)) ||
    existingPasswordSources.has(normalizedName);
  if (password === undefined && !hasExistingPassword) {
    throw new Error(localize('error.nugetConfigCredentials', name));
  }

  return { action: 'replace', username, password };
}

function isCredentialAction(value: unknown): value is NuGetConfigCredentialAction {
  return value === 'keep' || value === 'replace' || value === 'remove';
}

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
