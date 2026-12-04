import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';

const gunzipAsync = promisify(gunzip);

export async function decodeNuGetResponseBody(body: Buffer, contentEncoding: string | string[] | undefined): Promise<Buffer> {
  const encodings = (Array.isArray(contentEncoding) ? contentEncoding : [contentEncoding ?? ''])
    .flatMap((value) => value.split(','))
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  if (!encodings.length || encodings.every((encoding) => encoding === 'identity')) {
    return body;
  }
  if (encodings.length !== 1 || encodings[0] !== 'gzip') {
    throw new Error(`Unsupported NuGet response content encoding: ${encodings.join(', ')}.`);
  }

  try {
    return await gunzipAsync(body);
  } catch {
    throw new Error('The NuGet source returned an invalid gzip response.');
  }
}
