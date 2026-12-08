import {
  NuGetConfigCredentialAction,
  NuGetConfigSource,
  NuGetConfigSourceUpdate,
} from '../../../shared/models/nuget-config';

export interface SourceDraft {
  name: string;
  url: string;
  enabled: boolean;
  username: string;
  hasPassword: boolean;
  credentialAction: NuGetConfigCredentialAction;
  password?: string;
  originalName?: string;
}

export interface SourceFormValue {
  name: string;
  url: string;
  enabled: boolean;
  username: string;
  password: string;
  removeCredentials: boolean;
}

export const DEFAULT_SOURCE_FORM_VALUE: SourceFormValue = {
  name: '',
  url: '',
  enabled: true,
  username: '',
  password: '',
  removeCredentials: false,
};

export type ResolveDraftResult =
  | { ok: true; draft: SourceDraft }
  | { ok: false; field: 'username' | 'password'; error: Record<string, true> };

export function toSourceDraft(source: NuGetConfigSource): SourceDraft {
  return {
    name: source.name,
    url: source.url,
    enabled: source.enabled,
    username: source.username ?? '',
    password: source.password,
    hasPassword: source.hasPassword,
    credentialAction: 'keep',
    originalName: source.name,
  };
}

export function resolveSourceDraft(
  value: SourceFormValue,
  existing: SourceDraft | undefined,
  isNew: boolean
): ResolveDraftResult {
  const credentials = resolveCredentials(value, existing);
  if (!credentials.ok) {
    return credentials;
  }

  return {
    ok: true,
    draft: {
      name: value.name.trim(),
      url: value.url.trim(),
      enabled: value.enabled,
      username: credentials.username,
      hasPassword: credentials.hasPassword,
      credentialAction: credentials.action,
      password: credentials.action === 'remove' ? undefined : credentials.password,
      originalName: existing?.originalName ?? (isNew ? undefined : existing?.name),
    },
  };
}

export function toSourceUpdates(drafts: SourceDraft[]): NuGetConfigSourceUpdate[] {
  return drafts.map((source) => ({
    name: source.name,
    url: source.url,
    enabled: source.enabled,
    originalName: source.originalName,
    credentials: source.credentialAction === 'keep' && !source.username && !source.hasPassword
      ? undefined
      : {
          action: source.credentialAction,
          username: source.credentialAction === 'replace' ? source.username : undefined,
          password: source.credentialAction === 'replace' ? source.password : undefined,
        },
  }));
}

export function computeDraftSignature(drafts: SourceDraft[]): string {
  return JSON.stringify(
    drafts.map((source) => [
      source.name,
      source.url,
      source.enabled,
      source.username,
      source.hasPassword,
      source.credentialAction,
      source.password ?? '',
      source.originalName ?? '',
    ])
  );
}

type CredentialsResult =
  | { ok: true; action: NuGetConfigCredentialAction; username: string; password: string | undefined; hasPassword: boolean }
  | { ok: false; field: 'username' | 'password'; error: Record<string, true> };

function resolveCredentials(value: SourceFormValue, existing: SourceDraft | undefined): CredentialsResult {
  const username = value.username.trim();
  const password = value.password;
  const existingHasCredentials = Boolean(existing?.username) || (existing?.hasPassword ?? false);
  const existingHasPassword = existing?.hasPassword ?? false;
  const existingPassword = existing?.password;

  if (value.removeCredentials) {
    return { ok: true, action: 'remove', username: '', password: undefined, hasPassword: false };
  }

  const unchangedExisting =
    existingHasCredentials &&
    username === (existing?.username ?? '') &&
    (password === (existingPassword ?? '') || (existingPassword === undefined && password.length === 0));
  if (unchangedExisting) {
    return {
      ok: true,
      action: existing?.credentialAction ?? 'keep',
      username: existing?.username ?? '',
      password: existingPassword,
      hasPassword: existingHasPassword,
    };
  }

  if (username.length > 0 || password.length > 0) {
    if (username.length === 0) {
      return { ok: false, field: 'username', error: { credentialsIncomplete: true } };
    }
    const canKeepUnknownPassword = existingHasPassword && existingPassword === undefined;
    if (password.length === 0 && !canKeepUnknownPassword) {
      return { ok: false, field: 'password', error: { passwordRequired: true } };
    }
    return {
      ok: true,
      action: 'replace',
      username,
      password: password.length > 0 ? password : existingPassword,
      hasPassword: existingHasPassword || password.length > 0,
    };
  }

  if (existingHasCredentials) {
    return { ok: false, field: 'username', error: { credentialsIncomplete: true } };
  }

  return { ok: true, action: 'keep', username: '', password: undefined, hasPassword: false };
}
